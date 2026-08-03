import { z } from 'zod'
import { Agent, mockProvider, run, tool } from '../src/index.js'

const addNumbers = tool({
    name: 'addNumbers',
    description: 'Adds two numbers',
    inputSchema: z.object({ a: z.number(), b: z.number() }),
    execute({ a, b }) {
        return { sum: a + b }
    },
})

const agent = new Agent({
    name: 'MathAgent',
    instructions: 'You are a helpful math assistant. Use the addNumbers tool for arithmetic.',
    model: mockProvider([
        {
            content: null,
            toolCalls: [{ id: 'c1', name: 'addNumbers', arguments: JSON.stringify({ a: 21, b: 21 }) }],
            usage: { promptTokens: 120, completionTokens: 18, totalTokens: 138 },
        },
        { content: '21 + 21 = 42.', usage: { promptTokens: 160, completionTokens: 9, totalTokens: 169 } },
    ]),
    tools: [addNumbers],
})

const result = await run(agent, 'What is 21 + 21?')
console.log('output:', result.ok ? result.output : result.error.message)
console.log('\nfull trace:')
console.log(JSON.stringify(result.trace, null, 2))

// --- A failing tool call, to show an error captured inside a span ---
const brokenTool = tool({
    name: 'brokenTool',
    description: 'Always throws',
    inputSchema: z.object({}),
    execute() {
        throw new Error('simulated failure')
    },
})

const brokenAgent = new Agent({
    name: 'BrokenAgent',
    instructions: 'You call brokenTool no matter what.',
    model: mockProvider([
        { content: null, toolCalls: [{ id: 'c1', name: 'brokenTool', arguments: '{}' }] },
        { content: 'Sorry, that tool failed.' },
    ]),
    tools: [brokenTool],
})

const failResult = await run(brokenAgent, 'go')
console.log('\n--- broken tool call ---')
console.log('output:', failResult.ok ? failResult.output : failResult.error.message)
console.log(
    'tool_call span with error:',
    failResult.trace.spans.find((s) => s.type === 'tool_call' && s.error),
)
