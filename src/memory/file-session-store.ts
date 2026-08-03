import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { SessionStore } from '../core/session.js'
import type { ModelMessage } from '../providers/provider.js'

export interface FileSessionStoreOptions {
    /** Directory where one JSON file per session id is stored. Created if it doesn't exist. */
    directory: string
}

/** Persists each session's history as a JSON file on disk - survives process restarts. */
export class FileSessionStore implements SessionStore {
    constructor(private readonly options: FileSessionStoreOptions) {}

    private pathFor(sessionId: string): string {
        return join(this.options.directory, `${encodeURIComponent(sessionId)}.json`)
    }

    async load(sessionId: string): Promise<ModelMessage[]> {
        try {
            const raw = await readFile(this.pathFor(sessionId), 'utf-8')
            return JSON.parse(raw) as ModelMessage[]
        } catch (err) {
            if ((err as NodeJS.ErrnoException).code === 'ENOENT') return []
            throw err
        }
    }

    async save(sessionId: string, messages: ModelMessage[]): Promise<void> {
        await mkdir(this.options.directory, { recursive: true })
        await writeFile(this.pathFor(sessionId), JSON.stringify(messages, null, 2), 'utf-8')
    }

    async clear(sessionId: string): Promise<void> {
        await rm(this.pathFor(sessionId), { force: true })
    }
}
