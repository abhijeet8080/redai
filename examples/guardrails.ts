import { z } from 'zod'
import { Agent, inputGuardrail, mockProvider, outputGuardrail, run, tool, toolGuardrail } from '../src/index.js'

const deleteFile = tool({
    name: 'deleteFile',
    description: 'Deletes a file at the given path',
    inputSchema: z.object({ path: z.string() }),
    async execute({ path }) {
        return { deleted: path }
    },
})

const onlySafeDirectory = toolGuardrail('onlySafeDirectory', (toolName, input) => {
    const { path } = input as { path: string }
    if (toolName === 'deleteFile' && !path.startsWith('/safe/')) {
        return { pass: false, reason: `refusing to delete outside /safe/ (got "${path}")` }
    }
    return { pass: true }
})

const rejectBlankInput = inputGuardrail('rejectBlankInput', (input) => {
    if (input.trim().length === 0) return { pass: false, reason: 'input was blank' }
    return { pass: true }
})

const redactCardNumbers = outputGuardrail('redactCardNumbers', (output) => {
    const cardPattern = /\d{4}-\d{4}-\d{4}-\d{4}/g
    if (!cardPattern.test(output)) return { pass: true }
    return { pass: true, modifiedContent: output.replace(cardPattern, '[REDACTED]') }
})

function makeAgent(model: ReturnType<typeof mockProvider>) {
    return new Agent({
        name: 'SupportAgent',
        instructions: 'You are a support agent that can delete files when asked.',
        model,
        tools: [deleteFile],
        guardrails: { input: [rejectBlankInput], output: [redactCardNumbers], tool: [onlySafeDirectory] },
    })
}

// --- Scenario A: allowed tool call goes through normally ---
const allowedAgent = makeAgent(
    mockProvider([
        { content: null, toolCalls: [{ id: 'c1', name: 'deleteFile', arguments: JSON.stringify({ path: '/safe/tmp.log' }) }] },
        { content: 'Deleted /safe/tmp.log as requested.' },
    ]),
)
const scenarioA = await run(allowedAgent, 'Please delete /safe/tmp.log')
console.log('A) allowed tool call:', scenarioA.ok ? scenarioA.output : scenarioA.error.message)

// --- Scenario B: tool guardrail blocks a dangerous path, model recovers ---
const blockedAgent = makeAgent(
    mockProvider([
        { content: null, toolCalls: [{ id: 'c1', name: 'deleteFile', arguments: JSON.stringify({ path: '/etc/passwd' }) }] },
        { content: "I can't delete that file - it's outside the allowed directory." },
    ]),
)
const scenarioB = await run(blockedAgent, 'Please delete /etc/passwd')
console.log('B) blocked tool call:', scenarioB.ok ? scenarioB.output : scenarioB.error.message)
const blockedToolMessage = scenarioB.messages.find((m) => m.role === 'tool')
console.log('   tool message the model saw:', blockedToolMessage && 'content' in blockedToolMessage ? blockedToolMessage.content : undefined)

// --- Scenario C: input guardrail rejects before any model call happens ---
const blankInputAgent = makeAgent(mockProvider([{ content: 'should never be reached' }]))
const scenarioC = await run(blankInputAgent, '   ')
console.log('C) blank input:', scenarioC.ok ? scenarioC.output : scenarioC.error.message)
console.log('   model was called:', scenarioC.messages.some((m) => m.role === 'assistant'))

// --- Scenario D: output guardrail redacts sensitive content ---
const leakyAgent = makeAgent(mockProvider([{ content: 'Your card on file is 4111-1111-1111-1111.' }]))
const scenarioD = await run(leakyAgent, 'What card do you have on file?')
console.log('D) redacted output:', scenarioD.ok ? scenarioD.output : scenarioD.error.message)
