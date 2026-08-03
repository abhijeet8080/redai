import type { SessionStore } from '../core/session.js'
import type { ModelMessage } from '../providers/provider.js'

/** Keeps session history in a process-local Map. Lost on restart - fine for scripts, tests, and examples. */
export class InMemorySessionStore implements SessionStore {
    private readonly sessions = new Map<string, ModelMessage[]>()

    async load(sessionId: string): Promise<ModelMessage[]> {
        return this.sessions.get(sessionId) ?? []
    }

    async save(sessionId: string, messages: ModelMessage[]): Promise<void> {
        this.sessions.set(sessionId, messages)
    }

    async clear(sessionId: string): Promise<void> {
        this.sessions.delete(sessionId)
    }
}
