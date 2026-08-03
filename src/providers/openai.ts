import OpenAI from 'openai'
import { ModelProviderError } from '../core/errors.js'
import type { GenerateParams, GenerateResult, ModelMessage, ModelProvider, StreamEvent } from './provider.js'

export interface OpenAIProviderOptions {
    model: string
    apiKey?: string
    baseURL?: string
    /** Number of retries on transient failures (network errors, 429s, 5xx). Defaults to 2. */
    maxRetries?: number
    temperature?: number
}

type OpenAIChatMessage = OpenAI.Chat.Completions.ChatCompletionMessageParam

function toOpenAIMessages(messages: ModelMessage[]): OpenAIChatMessage[] {
    return messages.map((m): OpenAIChatMessage => {
        switch (m.role) {
            case 'system':
                return { role: 'system', content: m.content }
            case 'user':
                return { role: 'user', content: m.content }
            case 'assistant':
                return {
                    role: 'assistant',
                    content: m.content,
                    ...(m.toolCalls?.length
                        ? {
                              tool_calls: m.toolCalls.map((tc) => ({
                                  id: tc.id,
                                  type: 'function' as const,
                                  function: { name: tc.name, arguments: tc.arguments },
                              })),
                          }
                        : {}),
                }
            case 'tool':
                return { role: 'tool', tool_call_id: m.toolCallId, content: m.content }
        }
    })
}

function toGenerateResult(message: OpenAI.Chat.Completions.ChatCompletion): GenerateResult {
    const choice = message.choices[0]?.message
    return {
        content: choice?.content ?? null,
        toolCalls: choice?.tool_calls
            ?.filter((tc): tc is OpenAI.Chat.Completions.ChatCompletionMessageFunctionToolCall => tc.type === 'function')
            .map((tc) => ({ id: tc.id, name: tc.function.name, arguments: tc.function.arguments })),
        usage: message.usage
            ? {
                  promptTokens: message.usage.prompt_tokens,
                  completionTokens: message.usage.completion_tokens,
                  totalTokens: message.usage.total_tokens,
              }
            : undefined,
    }
}

/** Adapts OpenAI's Chat Completions API to the SDK's provider-agnostic ModelProvider interface. */
export class OpenAIProvider implements ModelProvider {
    readonly name: string
    private readonly client: OpenAI
    private readonly model: string
    private readonly temperature: number | undefined

    constructor(options: OpenAIProviderOptions) {
        this.model = options.model
        this.name = `openai:${options.model}`
        this.temperature = options.temperature
        this.client = new OpenAI({
            apiKey: options.apiKey ?? process.env['OPENAI_API_KEY'],
            baseURL: options.baseURL,
            maxRetries: options.maxRetries ?? 2,
        })
    }

    async generate(params: GenerateParams): Promise<GenerateResult> {
        try {
            const completion = await this.client.chat.completions.create(
                {
                    model: this.model,
                    messages: toOpenAIMessages(params.messages),
                    ...(this.temperature !== undefined ? { temperature: this.temperature } : {}),
                    ...(params.tools?.length
                        ? {
                              tools: params.tools.map((t) => ({
                                  type: 'function' as const,
                                  function: { name: t.name, description: t.description, parameters: t.parameters },
                              })),
                          }
                        : {}),
                    ...(params.responseSchema
                        ? {
                              response_format: {
                                  type: 'json_schema' as const,
                                  json_schema: { name: 'agent_output', schema: params.responseSchema, strict: false },
                              },
                          }
                        : {}),
                },
                params.signal ? { signal: params.signal } : {},
            )
            return toGenerateResult(completion)
        } catch (err) {
            throw new ModelProviderError(this.name, err)
        }
    }

    async *stream(params: GenerateParams): AsyncIterable<StreamEvent> {
        try {
            const stream = await this.client.chat.completions.create(
                {
                    model: this.model,
                    messages: toOpenAIMessages(params.messages),
                    ...(this.temperature !== undefined ? { temperature: this.temperature } : {}),
                    ...(params.tools?.length
                        ? {
                              tools: params.tools.map((t) => ({
                                  type: 'function' as const,
                                  function: { name: t.name, description: t.description, parameters: t.parameters },
                              })),
                          }
                        : {}),
                    stream: true,
                    stream_options: { include_usage: true },
                },
                params.signal ? { signal: params.signal } : {},
            )

            let content = ''
            const toolCallsById = new Map<string, { id: string; name: string; arguments: string }>()
            const toolCallOrder: string[] = []
            let usage: GenerateResult['usage']

            for await (const chunk of stream) {
                const delta = chunk.choices[0]?.delta
                if (delta?.content) {
                    content += delta.content
                    yield { type: 'text_delta', delta: delta.content }
                }
                for (const tc of delta?.tool_calls ?? []) {
                    const id = tc.id ?? toolCallOrder[tc.index]
                    if (!id) continue
                    let entry = toolCallsById.get(id)
                    if (!entry) {
                        entry = { id, name: tc.function?.name ?? '', arguments: '' }
                        toolCallsById.set(id, entry)
                        toolCallOrder[tc.index] = id
                    }
                    if (tc.function?.name) entry.name = tc.function.name
                    if (tc.function?.arguments) entry.arguments += tc.function.arguments
                }
                if (chunk.usage) {
                    usage = {
                        promptTokens: chunk.usage.prompt_tokens,
                        completionTokens: chunk.usage.completion_tokens,
                        totalTokens: chunk.usage.total_tokens,
                    }
                }
            }

            const toolCalls = [...toolCallsById.values()]
            for (const toolCall of toolCalls) {
                yield { type: 'tool_call', toolCall }
            }
            yield { type: 'done', result: { content: content || null, toolCalls: toolCalls.length ? toolCalls : undefined, usage } }
        } catch (err) {
            throw new ModelProviderError(this.name, err)
        }
    }
}

export function openai(options: OpenAIProviderOptions): ModelProvider {
    return new OpenAIProvider(options)
}
