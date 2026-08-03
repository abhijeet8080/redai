import { Agent, InMemorySessionStore, mockProvider, run, Session } from '../src/index.js'

// A script-driven MockProvider that just echoes back how many prior user turns it can see in the
// message history - this proves history is actually carried across separate run() calls, since
// a provider with no memory of its own could only know this from what's in `messages`.
const model = mockProvider(({ params }) => {
    const priorUserTurns = params.messages.filter((m) => m.role === 'user').length
    return { content: `This is user turn number ${priorUserTurns}.` }
})

const agent = new Agent({
    name: 'CountingAgent',
    instructions: 'Reply with which numbered user turn this is.',
    model,
})

const store = new InMemorySessionStore()
const session = new Session('conversation-1', store)

const first = await run(agent, 'Hello', { session })
const second = await run(agent, 'Hello again', { session })
const third = await run(agent, 'One more time', { session })

for (const [i, result] of [first, second, third].entries()) {
    console.log(`Run ${i + 1}:`, result.ok ? result.output : result.error.message)
}

console.log('\nPersisted session history length:', (await session.load()).length, 'messages')

console.log('\nStarting a fresh, unrelated session to confirm isolation...')
const otherSession = new Session('conversation-2', store)
const isolated = await run(agent, 'Hello', { session: otherSession })
console.log('Isolated run:', isolated.ok ? isolated.output : isolated.error.message)
