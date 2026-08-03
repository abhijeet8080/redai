import { z } from 'zod'
import { Agent, mockProvider, run } from '../src/index.js'

const answerSchema = z.object({
    answer: z.string(),
    confidence: z.number().min(0).max(1),
})

// --- Case 1: model fumbles twice, then gets it right within maxOutputRepairAttempts (default 2) ---
const flakyModel = mockProvider([
    { content: 'not even json' }, // attempt 0: invalid JSON entirely
    { content: JSON.stringify({ answer: 'Paris' }) }, // attempt 1: valid JSON, missing `confidence`
    { content: JSON.stringify({ answer: 'Paris', confidence: 0.95 }) }, // attempt 2: valid
])

const flakyAgent = new Agent({
    name: 'FlakyStructuredAgent',
    instructions: 'Answer with { answer, confidence }.',
    model: flakyModel,
    outputSchema: answerSchema,
})

const recovered = await run(flakyAgent, 'What is the capital of France?')
console.log('Case 1 (should recover):', recovered.ok ? recovered.output : recovered.error.message)
console.log('  turns taken:', recovered.turns)
console.log(
    '  repair messages sent:',
    recovered.messages.filter((m) => m.role === 'user').length - 1, // minus the original user turn
)

// --- Case 2: model never produces valid output, repair budget runs out ---
const stubbornModel = mockProvider([{ content: 'nope' }, { content: 'still nope' }, { content: 'nope again' }])

const stubbornAgent = new Agent({
    name: 'StubbornStructuredAgent',
    instructions: 'Answer with { answer, confidence }.',
    model: stubbornModel,
    outputSchema: answerSchema,
    maxOutputRepairAttempts: 2,
})

const failed = await run(stubbornAgent, 'What is the capital of France?')
console.log('\nCase 2 (should fail cleanly):', failed.ok ? failed.output : failed.error.message)
console.log('  error type:', failed.ok ? '-' : failed.error.constructor.name)
