import { z } from 'zod'
import type { Agent } from './agent.js'
import { toJsonSchema } from './schema.js'
import type { ModelToolSpec } from '../providers/provider.js'

export interface HandoffRecord {
    from: string
    to: string
    reason: string
    turn: number
}

const handoffInputSchema = z.object({
    reason: z.string().describe('Why this task is being handed off to this agent'),
})

const HANDOFF_TOOL_PREFIX = 'transfer_to_'

export function handoffToolName(agentName: string): string {
    return `${HANDOFF_TOOL_PREFIX}${agentName.replace(/[^a-zA-Z0-9_-]/g, '_')}`
}

export function isHandoffToolName(name: string): boolean {
    return name.startsWith(HANDOFF_TOOL_PREFIX)
}

/** Builds one auto-generated transfer tool per agent listed in `agent.handoffs`. */
export function buildHandoffToolSpecs(agent: Agent<unknown>): ModelToolSpec[] {
    return agent.handoffs.map((target) => {
        const name = handoffToolName(target.name)
        return {
            name,
            description: `Transfer this conversation to the "${target.name}" agent when it is better suited to help.`,
            parameters: toJsonSchema(handoffInputSchema, name),
        }
    })
}

export function buildHandoffMap(agent: Agent<unknown>): Map<string, Agent<unknown>> {
    return new Map(agent.handoffs.map((target) => [handoffToolName(target.name), target]))
}

export function parseHandoffReason(argumentsJson: string): string {
    try {
        const parsed = handoffInputSchema.safeParse(JSON.parse(argumentsJson || '{}'))
        return parsed.success ? parsed.data.reason : 'no reason given'
    } catch {
        return 'no reason given'
    }
}
