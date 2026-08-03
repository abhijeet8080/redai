import Anthropic from '@anthropic-ai/sdk'
import { ModelProviderError } from '../core/errors.js'
import type { GenerateParams, GenerateResult, ModelMessage, ModelProvider, ModelToolCall, StreamEvent } from './provider.js'

export interface AnthropicProviderOptions {
    model: string
    apiKey?: string
    baseURL?: string
    /** Number of retries on transient failures (network errors, 429s, 5xx). Defaults to 2. */
    maxRetries?: number
    temperature?: number
    /** Anthropic requires an explicit cap on generated tokens; defaults to 4096. */
    maxTokens?: number
}

// Anthropic has no native "respond as JSON matching this schema" mode like OpenAI's
// response_format. The standard workaround is a synthetic tool the model is forced to call -
// its `input` becomes the structured answer instead of a real tool invocation.
const STRUCTURED_OUTPUT_TOOL_NAME = 'emit_structured_output'

function toAnthropicMessages(messages: ModelMessage[]): { system: string | undefined; messages: Anthropic.MessageParam[] } {
    let system: string | undefined
    const result: Anthropic.MessageParam[] = []
    let pendingToolResults: Anthropic.ToolResultBlockParam[] = []

    const flushToolResults = () => {
        if (pendingToolResults.length) {
            result.push({ role: 'user', content: pendingToolResults })
            pendingToolResults = []
        }
    }

    for (const m of messages) {
        switch (m.role) {
            case 'system':
                system = system ? `${system}\n\n${m.content}` : m.content
                break
            case 'user':
                flushToolResults()
                result.push({ role: 'user', content: m.content })
                break
            case 'assistant': {
                flushToolResults()
                const content: Anthropic.ContentBlockParam[] = []
                if (m.content) content.push({ type: 'text', text: m.content })
                for (const tc of m.toolCalls ?? []) {
                    content.push({ type: 'tool_use', id: tc.id, name: tc.name, input: tc.arguments ? JSON.parse(tc.arguments) : {} })
                }
                result.push({ role: 'assistant', content: content.length ? content : [{ type: 'text', text: '' }] })
                break
            }
            case 'tool':
                pendingToolResults.push({ type: 'tool_result', tool_use_id: m.toolCallId, content: m.content })
                break
        }
    }
    flushToolResults()
    return { system, messages: result }
}

function toGenerateResult(message: Anthropic.Message): GenerateResult {
    let content: string | null = null
    const toolCalls: ModelToolCall[] = []

    for (const block of message.content) {
        if (block.type === 'text') {
            content = (content ?? '') + block.text
        } else if (block.type === 'tool_use') {
            if (block.name === STRUCTURED_OUTPUT_TOOL_NAME) {
                content = JSON.stringify(block.input ?? {})
            } else {
                toolCalls.push({ id: block.id, name: block.name, arguments: JSON.stringify(block.input ?? {}) })
            }
        }
    }

    const inputTokens = message.usage.input_tokens ?? 0
    const outputTokens = message.usage.output_tokens
    return {
        content,
        toolCalls: toolCalls.length ? toolCalls : undefined,
        usage: { promptTokens: inputTokens, completionTokens: outputTokens, totalTokens: inputTokens + outputTokens },
    }
}

/** Adapts Anthropic's Messages API to the SDK's provider-agnostic ModelProvider interface. */
export class AnthropicProvider implements ModelProvider {
    readonly name: string
    private readonly client: Anthropic
    private readonly model: string
    private readonly temperature: number | undefined
    private readonly maxTokens: number

    constructor(options: AnthropicProviderOptions) {
        this.model = options.model
        this.name = `anthropic:${options.model}`
        this.temperature = options.temperature
        this.maxTokens = options.maxTokens ?? 4096
        this.client = new Anthropic({
            apiKey: options.apiKey ?? process.env['ANTHROPIC_API_KEY'],
            baseURL: options.baseURL,
            maxRetries: options.maxRetries ?? 2,
        })
    }

    private buildTools(params: GenerateParams): Anthropic.Tool[] {
        const tools: Anthropic.Tool[] = (params.tools ?? []).map((t) => ({
            name: t.name,
            description: t.description,
            input_schema: t.parameters as Anthropic.Tool.InputSchema,
        }))
        if (params.responseSchema) {
            tools.push({
                name: STRUCTURED_OUTPUT_TOOL_NAME,
                description: "Call this with your final answer, matching the required schema exactly. Don't call any other tool after this.",
                input_schema: params.responseSchema as Anthropic.Tool.InputSchema,
            })
        }
        return tools
    }

    async generate(params: GenerateParams): Promise<GenerateResult> {
        try {
            const { system, messages } = toAnthropicMessages(params.messages)
            const tools = this.buildTools(params)
            const message = await this.client.messages.create(
                {
                    model: this.model,
                    max_tokens: this.maxTokens,
                    messages,
                    ...(system !== undefined ? { system } : {}),
                    ...(this.temperature !== undefined ? { temperature: this.temperature } : {}),
                    ...(tools.length ? { tools } : {}),
                    ...(params.responseSchema
                        ? { tool_choice: { type: 'tool' as const, name: STRUCTURED_OUTPUT_TOOL_NAME } }
                        : {}),
                },
                params.signal ? { signal: params.signal } : {},
            )
            return toGenerateResult(message)
        } catch (err) {
            throw new ModelProviderError(this.name, err)
        }
    }

    async *stream(params: GenerateParams): AsyncIterable<StreamEvent> {
        try {
            const { system, messages } = toAnthropicMessages(params.messages)
            const tools = this.buildTools(params)
            const events = await this.client.messages.create(
                {
                    model: this.model,
                    max_tokens: this.maxTokens,
                    messages,
                    ...(system !== undefined ? { system } : {}),
                    ...(this.temperature !== undefined ? { temperature: this.temperature } : {}),
                    ...(tools.length ? { tools } : {}),
                    ...(params.responseSchema
                        ? { tool_choice: { type: 'tool' as const, name: STRUCTURED_OUTPUT_TOOL_NAME } }
                        : {}),
                    stream: true,
                },
                params.signal ? { signal: params.signal } : {},
            )

            let content = ''
            const blocksByIndex = new Map<number, { id: string; name: string; input: string }>()
            let inputTokens = 0
            let outputTokens = 0

            for await (const event of events) {
                if (event.type === 'message_start') {
                    inputTokens = event.message.usage.input_tokens ?? 0
                    outputTokens = event.message.usage.output_tokens
                } else if (event.type === 'content_block_start' && event.content_block.type === 'tool_use') {
                    blocksByIndex.set(event.index, { id: event.content_block.id, name: event.content_block.name, input: '' })
                } else if (event.type === 'content_block_delta') {
                    if (event.delta.type === 'text_delta') {
                        content += event.delta.text
                        yield { type: 'text_delta', delta: event.delta.text }
                    } else if (event.delta.type === 'input_json_delta') {
                        const block = blocksByIndex.get(event.index)
                        if (block) block.input += event.delta.partial_json
                    }
                } else if (event.type === 'message_delta') {
                    outputTokens = event.usage.output_tokens
                }
            }

            const toolCalls: ModelToolCall[] = []
            let structuredContent: string | null = null
            for (const block of blocksByIndex.values()) {
                const input = block.input ? JSON.parse(block.input) : {}
                if (block.name === STRUCTURED_OUTPUT_TOOL_NAME) {
                    structuredContent = JSON.stringify(input)
                } else {
                    const toolCall = { id: block.id, name: block.name, arguments: JSON.stringify(input) }
                    toolCalls.push(toolCall)
                    yield { type: 'tool_call', toolCall }
                }
            }

            yield {
                type: 'done',
                result: {
                    content: structuredContent ?? (content || null),
                    toolCalls: toolCalls.length ? toolCalls : undefined,
                    usage: { promptTokens: inputTokens, completionTokens: outputTokens, totalTokens: inputTokens + outputTokens },
                },
            }
        } catch (err) {
            throw new ModelProviderError(this.name, err)
        }
    }
}

export function anthropic(options: AnthropicProviderOptions): ModelProvider {
    return new AnthropicProvider(options)
}
