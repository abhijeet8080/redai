import type { z } from 'zod'
import type { ModelProvider } from '../providers/provider.js'
import type { ToolDefinition } from './tool.js'
import type { InputGuardrail, OutputGuardrail, ToolGuardrail } from './guardrails.js'

export interface AgentGuardrails {
    input?: InputGuardrail[]
    output?: OutputGuardrail[]
    tool?: ToolGuardrail[]
}

export interface AgentConfig<TOutput = string> {
    name: string
    instructions: string | ((ctx: { runId: string }) => string)
    model: ModelProvider
    tools?: ToolDefinition[]
    /** When set, the run's final answer is parsed and validated against this schema instead of returned as raw text. */
    outputSchema?: z.ZodType<TOutput>
    guardrails?: AgentGuardrails
    /** Other agents this agent is allowed to delegate to mid-run. */
    handoffs?: Agent<unknown>[]
    /** Safety valve for the loop; defaults to 30. */
    maxTurns?: number
    /** How many times to re-prompt the model after an output-schema validation failure; defaults to 2. */
    maxOutputRepairAttempts?: number
    /** Safety valve for handoff chains; defaults to 10. Guards against agents endlessly handing off to each other. */
    maxHandoffs?: number
}

/**
 * Static, immutable configuration for an agent. Holds no run state — see RunState/Session
 * for what changes per run and what persists across runs.
 */
export class Agent<TOutput = string> {
    readonly name: string
    readonly model: ModelProvider
    readonly tools: Map<string, ToolDefinition>
    readonly outputSchema?: z.ZodType<TOutput> | undefined
    readonly guardrails: Required<AgentGuardrails>
    readonly handoffs: Agent<unknown>[]
    readonly maxTurns: number
    readonly maxOutputRepairAttempts: number
    readonly maxHandoffs: number

    private readonly instructionsSource: string | ((ctx: { runId: string }) => string)

    constructor(config: AgentConfig<TOutput>) {
        this.name = config.name
        this.instructionsSource = config.instructions
        this.model = config.model
        this.tools = new Map((config.tools ?? []).map((t) => [t.name, t]))
        this.outputSchema = config.outputSchema
        this.guardrails = {
            input: config.guardrails?.input ?? [],
            output: config.guardrails?.output ?? [],
            tool: config.guardrails?.tool ?? [],
        }
        this.handoffs = config.handoffs ?? []
        this.maxTurns = config.maxTurns ?? 30
        this.maxOutputRepairAttempts = config.maxOutputRepairAttempts ?? 2
        this.maxHandoffs = config.maxHandoffs ?? 10
    }

    resolveInstructions(ctx: { runId: string }): string {
        return typeof this.instructionsSource === 'function' ? this.instructionsSource(ctx) : this.instructionsSource
    }
}
