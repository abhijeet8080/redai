import { FunctionCallingConfigMode, GoogleGenAI } from '@google/genai'
import type { Content, FunctionDeclaration, GenerateContentResponse, Part } from '@google/genai'
import { ModelProviderError } from '../core/errors.js'
import type { GenerateParams, GenerateResult, ModelMessage, ModelProvider, ModelToolCall, StreamEvent } from './provider.js'

export interface GeminiProviderOptions {
    model: string
    apiKey?: string
    temperature?: number
}

// Gemini's native JSON response mode and its function-calling tools don't reliably combine in
// one call, so - same trick as the Anthropic adapter - structured output is requested via a
// synthetic function the model is forced to call, rather than responseMimeType/responseSchema.
const STRUCTURED_OUTPUT_TOOL_NAME = 'emit_structured_output'

function toFunctionResponseRecord(content: string): Record<string, unknown> {
    try {
        const parsed: unknown = JSON.parse(content)
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>
        return { result: parsed }
    } catch {
        return { result: content }
    }
}

function toGeminiContents(messages: ModelMessage[]): { systemInstruction: string | undefined; contents: Content[] } {
    let systemInstruction: string | undefined
    const contents: Content[] = []

    for (const m of messages) {
        switch (m.role) {
            case 'system':
                systemInstruction = systemInstruction ? `${systemInstruction}\n\n${m.content}` : m.content
                break
            case 'user':
                contents.push({ role: 'user', parts: [{ text: m.content }] })
                break
            case 'assistant': {
                const parts: Part[] = []
                if (m.content) parts.push({ text: m.content })
                for (const tc of m.toolCalls ?? []) {
                    parts.push({ functionCall: { id: tc.id, name: tc.name, args: tc.arguments ? JSON.parse(tc.arguments) : {} } })
                }
                contents.push({ role: 'model', parts: parts.length ? parts : [{ text: '' }] })
                break
            }
            case 'tool':
                contents.push({
                    role: 'user',
                    parts: [{ functionResponse: { id: m.toolCallId, name: m.toolName, response: toFunctionResponseRecord(m.content) } }],
                })
                break
        }
    }
    return { systemInstruction, contents }
}

function extractResult(response: GenerateContentResponse): GenerateResult {
    const toolCalls: ModelToolCall[] = []
    let structuredContent: string | null = null

    for (const call of response.functionCalls ?? []) {
        if (!call.name) continue
        if (call.name === STRUCTURED_OUTPUT_TOOL_NAME) {
            structuredContent = JSON.stringify(call.args ?? {})
        } else {
            toolCalls.push({ id: call.id ?? call.name, name: call.name, arguments: JSON.stringify(call.args ?? {}) })
        }
    }

    const usage = response.usageMetadata
    return {
        content: structuredContent ?? response.text ?? null,
        toolCalls: toolCalls.length ? toolCalls : undefined,
        usage: usage
            ? {
                  promptTokens: usage.promptTokenCount ?? 0,
                  completionTokens: usage.candidatesTokenCount ?? 0,
                  totalTokens: usage.totalTokenCount ?? 0,
              }
            : undefined,
    }
}

/** Adapts Google's Gemini API to the SDK's provider-agnostic ModelProvider interface. */
export class GeminiProvider implements ModelProvider {
    readonly name: string
    private readonly client: GoogleGenAI
    private readonly model: string
    private readonly temperature: number | undefined

    constructor(options: GeminiProviderOptions) {
        this.model = options.model
        this.name = `gemini:${options.model}`
        this.temperature = options.temperature
        const apiKey = options.apiKey ?? process.env['GEMINI_API_KEY']
        this.client = new GoogleGenAI(apiKey !== undefined ? { apiKey } : {})
    }

    private buildTools(params: GenerateParams): FunctionDeclaration[] {
        const tools: FunctionDeclaration[] = (params.tools ?? []).map((t) => ({
            name: t.name,
            description: t.description,
            parametersJsonSchema: t.parameters,
        }))
        if (params.responseSchema) {
            tools.push({
                name: STRUCTURED_OUTPUT_TOOL_NAME,
                description: "Call this with your final answer, matching the required schema exactly. Don't call any other function after this.",
                parametersJsonSchema: params.responseSchema,
            })
        }
        return tools
    }

    private buildConfig(params: GenerateParams, systemInstruction: string | undefined, tools: FunctionDeclaration[]) {
        return {
            ...(systemInstruction !== undefined ? { systemInstruction } : {}),
            ...(this.temperature !== undefined ? { temperature: this.temperature } : {}),
            ...(tools.length ? { tools: [{ functionDeclarations: tools }] } : {}),
            ...(params.responseSchema
                ? {
                      toolConfig: {
                          functionCallingConfig: {
                              mode: FunctionCallingConfigMode.ANY,
                              allowedFunctionNames: [STRUCTURED_OUTPUT_TOOL_NAME],
                          },
                      },
                  }
                : {}),
        }
    }

    async generate(params: GenerateParams): Promise<GenerateResult> {
        try {
            const { systemInstruction, contents } = toGeminiContents(params.messages)
            const tools = this.buildTools(params)
            const response = await this.client.models.generateContent({
                model: this.model,
                contents,
                config: this.buildConfig(params, systemInstruction, tools),
            })
            return extractResult(response)
        } catch (err) {
            throw new ModelProviderError(this.name, err)
        }
    }

    async *stream(params: GenerateParams): AsyncIterable<StreamEvent> {
        try {
            const { systemInstruction, contents } = toGeminiContents(params.messages)
            const tools = this.buildTools(params)
            const chunks = await this.client.models.generateContentStream({
                model: this.model,
                contents,
                config: this.buildConfig(params, systemInstruction, tools),
            })

            let content = ''
            let structuredContent: string | null = null
            const toolCalls: ModelToolCall[] = []
            let usage: GenerateResult['usage']

            for await (const chunk of chunks) {
                const text = chunk.text
                if (text) {
                    content += text
                    yield { type: 'text_delta', delta: text }
                }
                for (const call of chunk.functionCalls ?? []) {
                    if (!call.name) continue
                    if (call.name === STRUCTURED_OUTPUT_TOOL_NAME) {
                        structuredContent = JSON.stringify(call.args ?? {})
                    } else {
                        const toolCall = { id: call.id ?? call.name, name: call.name, arguments: JSON.stringify(call.args ?? {}) }
                        toolCalls.push(toolCall)
                        yield { type: 'tool_call', toolCall }
                    }
                }
                if (chunk.usageMetadata) {
                    usage = {
                        promptTokens: chunk.usageMetadata.promptTokenCount ?? 0,
                        completionTokens: chunk.usageMetadata.candidatesTokenCount ?? 0,
                        totalTokens: chunk.usageMetadata.totalTokenCount ?? 0,
                    }
                }
            }

            yield {
                type: 'done',
                result: { content: structuredContent ?? (content || null), toolCalls: toolCalls.length ? toolCalls : undefined, usage },
            }
        } catch (err) {
            throw new ModelProviderError(this.name, err)
        }
    }
}

export function gemini(options: GeminiProviderOptions): ModelProvider {
    return new GeminiProvider(options)
}
