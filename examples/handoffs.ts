import { Agent, mockProvider, run } from '../src/index.js'

// --- Scenario A: a normal, successful handoff ---
const billingAgent = new Agent({
    name: 'BillingAgent',
    instructions: 'You handle billing questions.',
    model: mockProvider([{ content: 'Your last invoice was $42, paid in full.' }]),
})

const triageAgent = new Agent({
    name: 'TriageAgent',
    instructions: 'Route billing questions to BillingAgent; otherwise answer directly.',
    model: mockProvider([
        {
            content: null,
            toolCalls: [{ id: 'h1', name: 'transfer_to_BillingAgent', arguments: JSON.stringify({ reason: 'billing question' }) }],
        },
    ]),
    handoffs: [billingAgent],
})

const scenarioA = await run(triageAgent, 'What did I pay on my last invoice?')
console.log('A) handoff result:', scenarioA.ok ? scenarioA.output : scenarioA.error.message)
console.log('   handoff log:', scenarioA.handoffs)

// --- Scenario B: an agent tries to hand off to itself - blocked immediately, no infinite spin ---
const loopyAgent = new Agent({
    name: 'Loopy',
    instructions: 'Deliberately misbehaving agent for the demo.',
    model: mockProvider([
        { content: null, toolCalls: [{ id: 'h2', name: 'transfer_to_Loopy', arguments: JSON.stringify({ reason: 'oops' }) }] },
    ]),
    handoffs: [],
})
loopyAgent.handoffs.push(loopyAgent) // self-reference, only possible to build after construction

const scenarioB = await run(loopyAgent, 'trigger the self-handoff')
console.log('\nB) self-handoff:', scenarioB.ok ? scenarioB.output : scenarioB.error.message)

// --- Scenario C: two agents endlessly hand off to each other - maxHandoffs stops it ---
const agentA = new Agent({
    name: 'A',
    instructions: 'Always hands off to B.',
    model: mockProvider(() => ({
        content: null,
        toolCalls: [{ id: 'ping', name: 'transfer_to_B', arguments: JSON.stringify({ reason: 'ping' }) }],
    })),
    handoffs: [],
    maxHandoffs: 3,
})
const agentB = new Agent({
    name: 'B',
    instructions: 'Always hands off to A.',
    model: mockProvider(() => ({
        content: null,
        toolCalls: [{ id: 'pong', name: 'transfer_to_A', arguments: JSON.stringify({ reason: 'pong' }) }],
    })),
    handoffs: [],
})
agentA.handoffs.push(agentB)
agentB.handoffs.push(agentA)

const scenarioC = await run(agentA, 'start the ping-pong')
console.log('\nC) ping-pong loop:', scenarioC.ok ? scenarioC.output : scenarioC.error.message)
console.log('   handoffs before it was stopped:', scenarioC.handoffs.length)
