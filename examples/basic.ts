import { z } from 'zod'
import { Agent, mockProvider, run, tool } from '../src/index.js'

const getWeather = tool({
    name: 'getWeather',
    description: 'Fetches current weather conditions for a city',
    inputSchema: z.object({ city: z.string().describe('City name, e.g. "Goa"') }),
    async execute({ city }) {
        const res = await fetch(`https://wttr.in/${encodeURIComponent(city)}?format=%C+%t`)
        const text = await res.text()
        return { city, conditions: text.trim() }
    },
})

// MockProvider stands in for a real model here: call 0 asks for the tool, call 1 gives the final
// answer. Swap `model: mockProvider([...])` for `model: openai({ model: 'gpt-4o' })` to go live.
const agent = new Agent({
    name: 'WeatherAgent',
    instructions: 'You are a helpful weather assistant. Use the getWeather tool when asked about weather.',
    model: mockProvider([
        { content: null, toolCalls: [{ id: 'call_1', name: 'getWeather', arguments: JSON.stringify({ city: 'Goa' }) }] },
        { content: 'The weather in Goa is currently sunny and warm - perfect beach weather!' },
    ]),
    tools: [getWeather],
})

const result = await run(agent, 'What is the weather like in Goa right now?')

if (result.ok) {
    console.log('Final answer:', result.output)
    console.log(`(completed in ${result.turns} turn(s))`)
} else {
    console.error('Run failed:', result.error.message)
}

console.log('\nFull message trace:')
for (const m of result.messages) {
    console.log(`- ${m.role}: ${JSON.stringify(m).slice(0, 200)}`)
}
