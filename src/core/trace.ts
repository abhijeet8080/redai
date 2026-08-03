export type SpanType = 'model_call' | 'tool_call' | 'handoff' | 'guardrail' | 'output_repair'

export interface Span {
    id: string
    type: SpanType
    name: string
    startedAt: number
    endedAt?: number | undefined
    durationMs?: number | undefined
    metadata?: Record<string, unknown> | undefined
    error?: string | undefined
}

export interface TokenUsage {
    promptTokens: number
    completionTokens: number
    totalTokens: number
}

/** A per-run record of everything that happened: model calls, tool calls, handoffs, guardrail hits, retries, timing, and token usage. */
export class Trace {
    readonly runId: string
    readonly agentName: string
    readonly startedAt: number
    endedAt?: number | undefined
    readonly spans: Span[] = []
    readonly tokenUsage: TokenUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 }
    finalOutput?: unknown
    error?: string | undefined

    constructor(runId: string, agentName: string) {
        this.runId = runId
        this.agentName = agentName
        this.startedAt = Date.now()
    }

    startSpan(type: SpanType, name: string, metadata?: Record<string, unknown>): Span {
        const span: Span = { id: crypto.randomUUID(), type, name, startedAt: Date.now(), metadata }
        this.spans.push(span)
        return span
    }

    endSpan(span: Span, patch?: { metadata?: Record<string, unknown>; error?: string }): void {
        span.endedAt = Date.now()
        span.durationMs = span.endedAt - span.startedAt
        if (patch?.metadata) span.metadata = { ...span.metadata, ...patch.metadata }
        if (patch?.error) span.error = patch.error
    }

    /** Convenience for events that don't span time (handoffs, guardrail hits, repairs) - records them as a zero-duration span. */
    recordInstant(type: SpanType, name: string, metadata?: Record<string, unknown>, error?: string): Span {
        const span = this.startSpan(type, name, metadata)
        this.endSpan(span, error ? { error } : undefined)
        return span
    }

    addTokenUsage(usage: TokenUsage | undefined): void {
        if (!usage) return
        this.tokenUsage.promptTokens += usage.promptTokens
        this.tokenUsage.completionTokens += usage.completionTokens
        this.tokenUsage.totalTokens += usage.totalTokens
    }

    finish(outcome: { output?: unknown; error?: string }): void {
        this.endedAt = Date.now()
        this.finalOutput = outcome.output
        this.error = outcome.error
    }

    toJSON() {
        return {
            runId: this.runId,
            agentName: this.agentName,
            startedAt: this.startedAt,
            endedAt: this.endedAt,
            durationMs: this.endedAt !== undefined ? this.endedAt - this.startedAt : undefined,
            tokenUsage: this.tokenUsage,
            spans: this.spans,
            finalOutput: this.finalOutput,
            error: this.error,
        }
    }
}
