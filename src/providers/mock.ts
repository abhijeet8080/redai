import type { GenerateParams, GenerateResult, ModelProvider, StreamEvent } from './provider.js'

export type MockScript = (call: { index: number; params: GenerateParams }) => GenerateResult | Promise<GenerateResult>

/**
 * A deterministic, no-network ModelProvider driven by a scripted sequence of responses.
 * Useful for examples, tests, and CI where hitting a real model provider isn't desirable.
 */
export class MockProvider implements ModelProvider {
    readonly name = 'mock'
    private callIndex = 0

    constructor(private readonly script: MockScript | GenerateResult[]) {}

    private async next(params: GenerateParams): Promise<GenerateResult> {
        const index = this.callIndex++
        if (Array.isArray(this.script)) {
            const result = this.script[Math.min(index, this.script.length - 1)]
            if (!result) throw new Error('MockProvider: empty script')
            return result
        }
        return this.script({ index, params })
    }

    async generate(params: GenerateParams): Promise<GenerateResult> {
        return this.next(params)
    }

    async *stream(params: GenerateParams): AsyncIterable<StreamEvent> {
        const result = await this.next(params)
        if (result.content) yield { type: 'text_delta', delta: result.content }
        for (const toolCall of result.toolCalls ?? []) yield { type: 'tool_call', toolCall }
        yield { type: 'done', result }
    }
}

export function mockProvider(script: MockScript | GenerateResult[]): ModelProvider {
    return new MockProvider(script)
}
