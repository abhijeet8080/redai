export interface GuardrailContext {
    runId: string
    agentName: string
}

export interface GuardrailResult {
    pass: boolean
    /** Required when pass is false; explains why the content was rejected. */
    reason?: string
    /** Optionally replace the content going forward (e.g. redaction) instead of rejecting outright. */
    modifiedContent?: string
}

export interface NamedGuardrail<Fn> {
    name: string
    run: Fn
}

export type InputGuardrailFn = (input: string, ctx: GuardrailContext) => GuardrailResult | Promise<GuardrailResult>
export type OutputGuardrailFn = (output: string, ctx: GuardrailContext) => GuardrailResult | Promise<GuardrailResult>
export type ToolGuardrailFn = (
    toolName: string,
    input: unknown,
    ctx: GuardrailContext,
) => GuardrailResult | Promise<GuardrailResult>

export type InputGuardrail = NamedGuardrail<InputGuardrailFn>
export type OutputGuardrail = NamedGuardrail<OutputGuardrailFn>
export type ToolGuardrail = NamedGuardrail<ToolGuardrailFn>

export function inputGuardrail(name: string, run: InputGuardrailFn): InputGuardrail {
    return { name, run }
}

export function outputGuardrail(name: string, run: OutputGuardrailFn): OutputGuardrail {
    return { name, run }
}

export function toolGuardrail(name: string, run: ToolGuardrailFn): ToolGuardrail {
    return { name, run }
}
