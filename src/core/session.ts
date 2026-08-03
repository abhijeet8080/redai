import type { ModelMessage } from '../providers/provider.js'

/**
 * Persistent conversation storage, keyed by session id. Stores only conversation turns
 * (user/assistant/tool messages) - never the system/instructions message, which is
 * regenerated fresh by the Agent on every run.
 */
export interface SessionStore {
    load(sessionId: string): Promise<ModelMessage[]>
    save(sessionId: string, messages: ModelMessage[]): Promise<void>
    clear(sessionId: string): Promise<void>
}

/**
 * A handle to one conversation's history in a SessionStore. Passing the same Session to
 * multiple run() calls carries the message history forward between them.
 */
export class Session {
    constructor(
        public readonly id: string,
        private readonly store: SessionStore,
    ) {}

    load(): Promise<ModelMessage[]> {
        return this.store.load(this.id)
    }

    save(messages: ModelMessage[]): Promise<void> {
        return this.store.save(this.id, messages)
    }

    clear(): Promise<void> {
        return this.store.clear(this.id)
    }
}
