import type { z } from 'zod'
import type { Agent } from './agent.js'
import type { RunEvent } from './events.js'
import {
    AgentError,
    GuardrailViolationError,
    HandoffLoopError,
    MaxTurnsExceededError,
    ModelProviderError,
    OutputValidationError,
    ToolExecutionError,
    ToolInputValidationError,
    ToolNotFoundError,
} from './errors.js'
import type { GuardrailContext } from './guardrails.js'
import { buildHandoffMap, buildHandoffToolSpecs, type HandoffRecord, parseHandoffReason } from './handoff.js'
import { toJsonSchema } from './schema.js'
import type { Session } from './session.js'
import { Trace } from './trace.js'
import type { ModelMessage, ModelToolCall, ModelToolSpec, ModelUsage } from '../providers/provider.js'

export interface RunOptions {
    /** Carries conversation history from previous run() calls forward, and persists this run's history back. */
    session?: Session
}

export type RunResult<TOutput> =
    | { ok: true; output: TOutput; messages: ModelMessage[]; turns: number; runId: string; handoffs: HandoffRecord[]; trace: Trace }
    | { ok: false; error: AgentError; messages: ModelMessage[]; turns: number; runId: string; handoffs: HandoffRecord[]; trace: Trace }

function formatZodIssues(error: z.ZodError): string {
    return error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ')
}

function validateStructuredOutput(
    raw: string,
    schema: z.ZodType<unknown>,
): { ok: true; data: unknown } | { ok: false; issues: string } {
    let parsedJson: unknown
    try {
        parsedJson = JSON.parse(raw)
    } catch (err) {
        return { ok: false, issues: `response was not valid JSON (${err instanceof Error ? err.message : String(err)})` }
    }
    const result = schema.safeParse(parsedJson)
    if (result.success) return { ok: true, data: result.data }
    return { ok: false, issues: formatZodIssues(result.error) }
}

/** Runs an agent to completion and returns only the final result. Implemented on top of stream() so both share one code path. */
export async function run<TOutput = string>(agent: Agent<TOutput>, input: string, options: RunOptions = {}): Promise<RunResult<TOutput>> {
    let finalResult: RunResult<TOutput> | undefined
    for await (const event of stream(agent, input, options)) {
        if (event.type === 'run_completed' || event.type === 'run_failed') finalResult = event.result
    }
    // stream() always yields exactly one terminal event (run_completed or run_failed) before returning.
    return finalResult as RunResult<TOutput>
}

/**
 * Runs an agent, yielding RunEvents as they happen (text deltas, tool lifecycle, handoffs,
 * guardrail triggers) and returning the final RunResult. Consume fully via `for await` to
 * guarantee session persistence runs - breaking out early skips the save, per normal
 * async-generator cleanup semantics.
 */
export async function* stream<TOutput = string>(
    agent: Agent<TOutput>,
    input: string,
    options: RunOptions = {},
): AsyncGenerator<RunEvent<TOutput>, RunResult<TOutput>> {
    const runId = crypto.randomUUID()
    const trace = new Trace(runId, agent.name)
    const guardrailCtx: GuardrailContext = { runId, agentName: agent.name }
    const history = options.session ? await options.session.load() : []

    let effectiveInput = input
    for (const guardrail of agent.guardrails.input) {
        const guardrailResult = await guardrail.run(effectiveInput, guardrailCtx)
        if (!guardrailResult.pass) {
            const reason = guardrailResult.reason ?? 'input rejected'
            trace.recordInstant('guardrail', guardrail.name, { stage: 'input' }, reason)
            yield { type: 'guardrail_triggered', runId, guardrailName: guardrail.name, stage: 'input', reason }
            const messages: ModelMessage[] = [{ role: 'system', content: agent.resolveInstructions({ runId }) }, ...history]
            const error = new GuardrailViolationError(guardrail.name, 'input', reason)
            trace.finish({ error: error.message })
            const result: RunResult<TOutput> = { ok: false, error, messages, turns: 0, runId, handoffs: [], trace }
            yield { type: 'run_failed', runId, result: result as Extract<RunResult<TOutput>, { ok: false }> }
            return result
        }
        if (guardrailResult.modifiedContent !== undefined) effectiveInput = guardrailResult.modifiedContent
    }

    const messages: ModelMessage[] = [
        { role: 'system', content: agent.resolveInstructions({ runId }) },
        ...history,
        { role: 'user', content: effectiveInput },
    ]

    const result = yield* executeRunStream(agent, runId, messages, trace)

    // Persist everything except the leading system message - instructions are regenerated
    // fresh from the Agent on every run, so they're never part of the stored session state.
    if (options.session) {
        await options.session.save(result.messages.slice(1))
    }

    return result
}

async function* executeRunStream<TOutput>(
    entryAgent: Agent<TOutput>,
    runId: string,
    messages: ModelMessage[],
    trace: Trace,
): AsyncGenerator<RunEvent<TOutput>, RunResult<TOutput>> {
    let activeAgent: Agent<unknown> = entryAgent
    const handoffs: HandoffRecord[] = []
    let repairAttempts = 0

    for (let turn = 0; turn < entryAgent.maxTurns; turn++) {
        const toolSpecs: ModelToolSpec[] = [
            ...[...activeAgent.tools.values()].map((t) => ({
                name: t.name,
                description: t.description,
                parameters: toJsonSchema(t.inputSchema, t.name),
            })),
            ...buildHandoffToolSpecs(activeAgent),
        ]
        const outputJsonSchema = activeAgent.outputSchema
            ? toJsonSchema(activeAgent.outputSchema, `${activeAgent.name}_output`)
            : undefined

        let content = ''
        let toolCalls: ModelToolCall[] | undefined
        let usage: ModelUsage | undefined
        const modelSpan = trace.startSpan('model_call', activeAgent.model.name, { agentName: activeAgent.name, turn })
        try {
            for await (const streamEvent of activeAgent.model.stream({
                messages,
                tools: toolSpecs.length ? toolSpecs : undefined,
                responseSchema: outputJsonSchema,
            })) {
                if (streamEvent.type === 'text_delta') {
                    content += streamEvent.delta
                    yield { type: 'text_delta', runId, agentName: activeAgent.name, delta: streamEvent.delta }
                } else if (streamEvent.type === 'done') {
                    content = streamEvent.result.content ?? content
                    toolCalls = streamEvent.result.toolCalls
                    usage = streamEvent.result.usage
                }
            }
        } catch (err) {
            const error = err instanceof AgentError ? err : new ModelProviderError(activeAgent.model.name, err)
            trace.endSpan(modelSpan, { error: error.message })
            trace.finish({ error: error.message })
            const result: RunResult<TOutput> = { ok: false, error, messages, turns: turn, runId, handoffs, trace }
            yield { type: 'run_failed', runId, result: result as Extract<RunResult<TOutput>, { ok: false }> }
            return result
        }
        trace.addTokenUsage(usage)
        trace.endSpan(modelSpan, { metadata: { toolCallCount: toolCalls?.length ?? 0, contentLength: content.length } })

        messages.push({ role: 'assistant', content: content || null, toolCalls })

        if (toolCalls?.length) {
            const handoffMap = buildHandoffMap(activeAgent)
            const agentForThisTurn = activeAgent

            for (const toolCall of toolCalls) {
                const handoffTarget = handoffMap.get(toolCall.name)
                if (!handoffTarget) {
                    const toolMessage = yield* executeToolCallStream<TOutput>(agentForThisTurn, toolCall, runId, trace)
                    messages.push(toolMessage)
                    continue
                }

                const reason = parseHandoffReason(toolCall.arguments)
                const toolMsg = (content_: string): ModelMessage => ({
                    role: 'tool',
                    toolCallId: toolCall.id,
                    toolName: toolCall.name,
                    content: content_,
                })

                if (handoffTarget === agentForThisTurn) {
                    const error = new HandoffLoopError(agentForThisTurn.name, 'agent attempted to hand off to itself')
                    trace.recordInstant('handoff', `${agentForThisTurn.name}->${handoffTarget.name}`, { reason }, error.message)
                    trace.finish({ error: error.message })
                    const result: RunResult<TOutput> = { ok: false, error, messages, turns: turn + 1, runId, handoffs, trace }
                    yield { type: 'run_failed', runId, result: result as Extract<RunResult<TOutput>, { ok: false }> }
                    return result
                }
                if (handoffs.length >= entryAgent.maxHandoffs) {
                    const error = new HandoffLoopError(
                        handoffTarget.name,
                        `exceeded maxHandoffs (${entryAgent.maxHandoffs}) - likely a handoff loop`,
                    )
                    trace.recordInstant('handoff', `${agentForThisTurn.name}->${handoffTarget.name}`, { reason }, error.message)
                    trace.finish({ error: error.message })
                    const result: RunResult<TOutput> = { ok: false, error, messages, turns: turn + 1, runId, handoffs, trace }
                    yield { type: 'run_failed', runId, result: result as Extract<RunResult<TOutput>, { ok: false }> }
                    return result
                }

                handoffs.push({ from: agentForThisTurn.name, to: handoffTarget.name, reason, turn })
                trace.recordInstant('handoff', `${agentForThisTurn.name}->${handoffTarget.name}`, { reason })
                messages.push(toolMsg(JSON.stringify({ handoff: true, to: handoffTarget.name, reason })))
                yield { type: 'handoff', runId, from: agentForThisTurn.name, to: handoffTarget.name, reason }
                activeAgent = handoffTarget
                messages[0] = { role: 'system', content: activeAgent.resolveInstructions({ runId }) }
            }
            continue
        }

        // Output guardrails run on the raw text first (redaction, policy checks) - before the
        // schema is parsed, so they apply uniformly whether or not outputSchema is set.
        let finalRaw = content
        const guardrailCtx: GuardrailContext = { runId, agentName: activeAgent.name }
        let rejected: RunResult<TOutput> | undefined
        for (const guardrail of activeAgent.guardrails.output) {
            const guardrailResult = await guardrail.run(finalRaw, guardrailCtx)
            if (!guardrailResult.pass) {
                const reason = guardrailResult.reason ?? 'output rejected'
                trace.recordInstant('guardrail', guardrail.name, { stage: 'output' }, reason)
                yield { type: 'guardrail_triggered', runId, guardrailName: guardrail.name, stage: 'output', reason }
                rejected = {
                    ok: false,
                    error: new GuardrailViolationError(guardrail.name, 'output', reason),
                    messages,
                    turns: turn + 1,
                    runId,
                    handoffs,
                    trace,
                }
                break
            }
            if (guardrailResult.modifiedContent !== undefined) finalRaw = guardrailResult.modifiedContent
        }
        if (rejected && !rejected.ok) {
            trace.finish({ error: rejected.error.message })
            yield { type: 'run_failed', runId, result: rejected }
            return rejected
        }

        if (!activeAgent.outputSchema) {
            trace.finish({ output: finalRaw })
            const result: RunResult<TOutput> = { ok: true, output: finalRaw as TOutput, messages, turns: turn + 1, runId, handoffs, trace }
            yield { type: 'run_completed', runId, result: result as Extract<RunResult<TOutput>, { ok: true }> }
            return result
        }

        const validated = validateStructuredOutput(finalRaw, activeAgent.outputSchema)
        if (validated.ok) {
            trace.finish({ output: validated.data })
            const result: RunResult<TOutput> = {
                ok: true,
                output: validated.data as TOutput,
                messages,
                turns: turn + 1,
                runId,
                handoffs,
                trace,
            }
            yield { type: 'run_completed', runId, result: result as Extract<RunResult<TOutput>, { ok: true }> }
            return result
        }
        if (repairAttempts >= activeAgent.maxOutputRepairAttempts) {
            const error = new OutputValidationError(validated.issues)
            trace.finish({ error: error.message })
            const result: RunResult<TOutput> = {
                ok: false,
                error,
                messages,
                turns: turn + 1,
                runId,
                handoffs,
                trace,
            }
            yield { type: 'run_failed', runId, result: result as Extract<RunResult<TOutput>, { ok: false }> }
            return result
        }
        trace.recordInstant('output_repair', activeAgent.name, { attempt: repairAttempts + 1 }, validated.issues)
        repairAttempts++
        messages.push({
            role: 'user',
            content: `Your last response didn't match the required output schema: ${validated.issues}. Respond again with ONLY valid JSON matching the schema.`,
        })
    }

    const error = new MaxTurnsExceededError(entryAgent.maxTurns)
    trace.finish({ error: error.message })
    const result: RunResult<TOutput> = {
        ok: false,
        error,
        messages,
        turns: entryAgent.maxTurns,
        runId,
        handoffs,
        trace,
    }
    yield { type: 'run_failed', runId, result: result as Extract<RunResult<TOutput>, { ok: false }> }
    return result
}

async function* executeToolCallStream<TOutput>(
    agent: Agent<unknown>,
    toolCall: { id: string; name: string; arguments: string },
    runId: string,
    trace: Trace,
): AsyncGenerator<RunEvent<TOutput>, ModelMessage> {
    const toolResult = (content: string): ModelMessage => ({
        role: 'tool',
        toolCallId: toolCall.id,
        toolName: toolCall.name,
        content,
    })

    const tool = agent.tools.get(toolCall.name)
    if (!tool) {
        const message = new ToolNotFoundError(toolCall.name).message
        trace.recordInstant('tool_call', toolCall.name, undefined, message)
        return toolResult(JSON.stringify({ error: message }))
    }

    let parsedInput: unknown
    try {
        parsedInput = toolCall.arguments ? JSON.parse(toolCall.arguments) : {}
    } catch (err) {
        const message = `Arguments were not valid JSON: ${err instanceof Error ? err.message : String(err)}`
        trace.recordInstant('tool_call', tool.name, undefined, message)
        return toolResult(JSON.stringify({ error: message }))
    }

    const validated = tool.inputSchema.safeParse(parsedInput)
    if (!validated.success) {
        const issues = formatZodIssues(validated.error)
        const message = new ToolInputValidationError(tool.name, issues).message
        trace.recordInstant('tool_call', tool.name, { input: parsedInput }, message)
        return toolResult(JSON.stringify({ error: message }))
    }

    const guardrailCtx: GuardrailContext = { runId, agentName: agent.name }
    for (const guardrail of agent.guardrails.tool) {
        const guardrailResult = await guardrail.run(tool.name, validated.data, guardrailCtx)
        if (!guardrailResult.pass) {
            const reason = guardrailResult.reason ?? `tool "${tool.name}" was blocked`
            trace.recordInstant('guardrail', guardrail.name, { stage: 'tool', toolName: tool.name }, reason)
            yield { type: 'guardrail_triggered', runId, guardrailName: guardrail.name, stage: 'tool', reason }
            return toolResult(JSON.stringify({ error: new GuardrailViolationError(guardrail.name, 'tool', reason).message }))
        }
    }

    const toolSpan = trace.startSpan('tool_call', tool.name, { input: validated.data })
    yield { type: 'tool_start', runId, agentName: agent.name, toolName: tool.name, input: validated.data }
    try {
        const output = await tool.execute(validated.data, { runId, agentName: agent.name })
        trace.endSpan(toolSpan, { metadata: { output } })
        yield { type: 'tool_end', runId, agentName: agent.name, toolName: tool.name, output }
        return toolResult(typeof output === 'string' ? output : JSON.stringify(output))
    } catch (err) {
        const message = new ToolExecutionError(tool.name, err).message
        trace.endSpan(toolSpan, { error: message })
        yield { type: 'tool_end', runId, agentName: agent.name, toolName: tool.name, error: message }
        return toolResult(JSON.stringify({ error: message }))
    }
}
