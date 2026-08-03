import type { ModelMessage } from '../providers/provider.js'

/**
 * Ephemeral state for a single run() call - exists only for the duration of that run and is
 * discarded afterward. Distinct from Agent (static config, reused across runs) and Session
 * (persisted history, carried between runs).
 */
export interface RunState {
    runId: string
    turn: number
    messages: ModelMessage[]
}
