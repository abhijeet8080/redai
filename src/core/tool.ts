import type { z } from 'zod'

export interface ToolContext {
    runId: string
    agentName: string
    signal?: AbortSignal
}

export interface ToolDefinition<TInput = any, TOutput = any> {
    name: string
    description: string
    inputSchema: z.ZodType<TInput>
    execute: (input: TInput, ctx: ToolContext) => TOutput | Promise<TOutput>
}

/**
 * Identity helper that gives tool authors inference for `execute`'s input/output
 * from `inputSchema` without having to annotate generics by hand.
 */
export function tool<TInput, TOutput>(definition: ToolDefinition<TInput, TOutput>): ToolDefinition<TInput, TOutput> {
    return definition
}
