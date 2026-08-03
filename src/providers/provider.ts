import type { JSONSchema } from '../core/schema.js'

export interface ModelToolCall {
    id: string
    name: string
    /** Raw JSON-encoded arguments as returned by the model; the runner parses and validates these. */
    arguments: string
}

export type ModelMessage =
    | { role: 'system'; content: string }
    | { role: 'user'; content: string }
    | { role: 'assistant'; content: string | null; toolCalls?: ModelToolCall[] | undefined }
    | { role: 'tool'; toolCallId: string; toolName: string; content: string }

export interface ModelToolSpec {
    name: string
    description: string
    parameters: JSONSchema
}

export interface ModelUsage {
    promptTokens: number
    completionTokens: number
    totalTokens: number
}

export interface GenerateParams {
    messages: ModelMessage[]
    tools?: ModelToolSpec[] | undefined
    /** When set, the provider should constrain/steer the model to return JSON matching this schema. */
    responseSchema?: JSONSchema | undefined
    signal?: AbortSignal | undefined
}

export interface GenerateResult {
    content: string | null
    toolCalls?: ModelToolCall[] | undefined
    usage?: ModelUsage | undefined
}

export type StreamEvent =
    | { type: 'text_delta'; delta: string }
    | { type: 'tool_call'; toolCall: ModelToolCall }
    | { type: 'done'; result: GenerateResult }

export interface ModelProvider {
    /** Identifies the provider in traces and error messages, e.g. "openai:gpt-4o". */
    readonly name: string
    generate(params: GenerateParams): Promise<GenerateResult>
    stream(params: GenerateParams): AsyncIterable<StreamEvent>
}
