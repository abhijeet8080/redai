import { z } from 'zod'
import { Agent, mockProvider, stream, tool } from '../src/index.js'

const addNumbers = tool({
    name: 'addNumbers',
    description: 'Adds two numbers',
    inputSchema: z.object({ a: z.number(), b: z.number() }),
    execute({ a, b }) {
        return { sum: a + b }
    },
})

const rejectBlank = (input: string) => (input.trim().length === 0 ? { pass: false, reason: 'input was blank' } : { pass: true })

const agent = new Agent({
    name: 'MathAgent',
    instructions: 'You are a helpful math assistant. Use the addNumbers tool for arithmetic.',
    model: mockProvider([
        { content: null, toolCalls: [{ id: 'c1', name: 'addNumbers', arguments: JSON.stringify({ a: 21, b: 21 }) }] },
        { content: '21 + 21 = 42.' },
    ]),
    tools: [addNumbers],
    guardrails: { input: [{ name: 'rejectBlank', run: rejectBlank }] },
})

console.log('--- Live event stream ---')
for await (const event of stream(agent, 'What is 21 + 21?')) {
    switch (event.type) {
        case 'text_delta':
            process.stdout.write(`[text_delta:${event.agentName}] ${JSON.stringify(event.delta)}\n`)
            break
        case 'tool_start':
            console.log(`[tool_start] ${event.toolName}(${JSON.stringify(event.input)})`)
            break
        case 'tool_end':
            console.log(`[tool_end] ${event.toolName} ->`, event.error ?? event.output)
            break
        case 'guardrail_triggered':
            console.log(`[guardrail_triggered] ${event.guardrailName} (${event.stage}): ${event.reason}`)
            break
        case 'handoff':
            console.log(`[handoff] ${event.from} -> ${event.to} (${event.reason})`)
            break
        case 'run_completed':
            console.log('[run_completed]', event.result.output)
            break
        case 'run_failed':
            console.log('[run_failed]', event.result.error.message)
            break
    }
}

console.log('\n--- Same agent, blank input, watch the guardrail event fire ---')
for await (const event of stream(agent, '   ')) {
    if (event.type === 'guardrail_triggered' || event.type === 'run_failed') {
        console.log(`[${event.type}]`, event.type === 'guardrail_triggered' ? event.reason : event.result.error.message)
    }
}
