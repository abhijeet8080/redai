import type { RunResult } from './runner.js'

interface BaseEvent {
    runId: string
}

export type RunEvent<TOutput = unknown> =
    | (BaseEvent & { type: 'text_delta'; agentName: string; delta: string })
    | (BaseEvent & { type: 'tool_start'; agentName: string; toolName: string; input: unknown })
    | (BaseEvent & { type: 'tool_end'; agentName: string; toolName: string; output?: unknown; error?: string })
    | (BaseEvent & { type: 'handoff'; from: string; to: string; reason: string })
    | (BaseEvent & { type: 'guardrail_triggered'; guardrailName: string; stage: 'input' | 'output' | 'tool'; reason: string })
    | (BaseEvent & { type: 'run_completed'; result: Extract<RunResult<TOutput>, { ok: true }> })
    | (BaseEvent & { type: 'run_failed'; result: Extract<RunResult<TOutput>, { ok: false }> })
