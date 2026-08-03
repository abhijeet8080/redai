export class AgentError extends Error {
    constructor(message: string, options?: { cause?: unknown }) {
        super(message, options)
        this.name = new.target.name
    }
}

export class ToolNotFoundError extends AgentError {
    constructor(public readonly toolName: string) {
        super(`Tool "${toolName}" was requested by the model but is not registered on this agent`)
    }
}

export class ToolInputValidationError extends AgentError {
    constructor(public readonly toolName: string, public readonly issues: string) {
        super(`Invalid input for tool "${toolName}": ${issues}`)
    }
}

export class ToolExecutionError extends AgentError {
    constructor(public readonly toolName: string, cause: unknown) {
        super(`Tool "${toolName}" threw during execution: ${describeCause(cause)}`, { cause })
    }
}

export class OutputValidationError extends AgentError {
    constructor(public readonly issues: string) {
        super(`Final output did not match the agent's output schema: ${issues}`)
    }
}

export class GuardrailViolationError extends AgentError {
    constructor(
        public readonly guardrailName: string,
        public readonly stage: 'input' | 'output' | 'tool',
        public readonly reason: string,
    ) {
        super(`Guardrail "${guardrailName}" (${stage}) rejected the run: ${reason}`)
    }
}

export class HandoffLoopError extends AgentError {
    constructor(public readonly agentName: string, reason: string) {
        super(`Handoff loop detected involving agent "${agentName}": ${reason}`)
    }
}

export class ModelProviderError extends AgentError {
    constructor(public readonly providerName: string, cause: unknown) {
        super(`Model provider "${providerName}" failed: ${describeCause(cause)}`, { cause })
    }
}

export class MaxTurnsExceededError extends AgentError {
    constructor(public readonly maxTurns: number) {
        super(`Run did not produce a final answer within ${maxTurns} turns`)
    }
}

function describeCause(cause: unknown): string {
    if (cause instanceof Error) return cause.message
    return String(cause)
}
