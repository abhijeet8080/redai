# redai

A from-scratch TypeScript agent SDK. No agent framework underneath — the loop, tool dispatch,
guardrails, handoffs, streaming, and tracing are all hand-written here. The only runtime
dependencies are `openai` (a plain API client), `zod`, and `zod-to-json-schema`.

## Install

```bash
npm install redai
```

## Quick start

```ts
import { z } from 'zod'
import { Agent, openai, run, tool } from 'redai'

const getWeather = tool({
    name: 'getWeather',
    description: 'Fetches current weather conditions for a city',
    inputSchema: z.object({ city: z.string() }),
    async execute({ city }) {
        const res = await fetch(`https://wttr.in/${encodeURIComponent(city)}?format=%C+%t`)
        return { city, conditions: (await res.text()).trim() }
    },
})

const agent = new Agent({
    name: 'WeatherAgent',
    instructions: 'You are a helpful weather assistant.',
    model: openai({ model: 'gpt-4o' }), // reads OPENAI_API_KEY from the environment
    tools: [getWeather],
})

const result = await run(agent, 'What is the weather like in Goa right now?')
console.log(result.ok ? result.output : result.error.message)
```

Every capability below has a runnable, verified example in [`examples/`](examples) - each one
uses `mockProvider` so it runs with no API key and no network dependency (except `basic.ts`,
which calls a real weather API to prove a real async tool works end to end).

## Core concepts

**Agent** - static, immutable config: name, instructions, model, tools, optional output schema,
guardrails, handoffs. Holds no run state.

```ts
const agent = new Agent({
    name: 'MyAgent',
    instructions: 'You are a helpful assistant.',
    model: openai({ model: 'gpt-4o' }),
    tools: [myTool],
})
```

**Tool** - a Zod-validated input schema plus an `execute` function. Bad JSON, failed validation,
or a thrown error all become a message back to the model instead of crashing the run.

```ts
const myTool = tool({
    name: 'myTool',
    description: '...',
    inputSchema: z.object({ x: z.number() }),
    async execute({ x }) {
        return { doubled: x * 2 }
    },
})
```

**Runner** (`run` / `stream`) - the agent loop: send context to the model, detect tool calls,
execute them, feed results back, repeat until a final answer or `agent.maxTurns` is hit
(returned as a clean failure, never a throw).

```ts
const result = await run(agent, 'do something')
// result.ok ? result.output : result.error
```

**Sessions** - multi-turn conversations, persisted separately from the agent's config. Bring your
own `SessionStore`, or use the built-in ones:

```ts
import { InMemorySessionStore, Session, FileSessionStore } from 'redai'

const session = new Session('user-123', new InMemorySessionStore())
// or: new Session('user-123', new FileSessionStore({ directory: './sessions' }))

await run(agent, 'hi', { session })
await run(agent, 'what did I just say?', { session }) // sees the prior turn
```

**Structured output** - give the agent a Zod `outputSchema` and get back a typed, validated
result. On a validation failure the model is re-prompted with the specific errors up to
`maxOutputRepairAttempts` (default 2) before the run fails cleanly.

```ts
const agent = new Agent({
    ...,
    outputSchema: z.object({ answer: z.string(), confidence: z.number() }),
})
const result = await run(agent, '...')
if (result.ok) result.output.confidence // fully typed
```

**Guardrails** - input/output/tool hooks that can reject or modify content.

```ts
import { inputGuardrail, outputGuardrail, toolGuardrail } from 'redai'

const agent = new Agent({
    ...,
    guardrails: {
        input: [inputGuardrail('noBlank', (text) => (text.trim() ? { pass: true } : { pass: false, reason: 'blank input' }))],
        output: [outputGuardrail('redactCards', (text) => ({ pass: true, modifiedContent: text.replace(/\d{16}/, '[REDACTED]') }))],
        tool: [
            toolGuardrail('safePaths', (toolName, input) => {
                const { path } = input as { path: string }
                return path.startsWith('/safe/') ? { pass: true } : { pass: false, reason: 'path not allowed' }
            }),
        ],
    },
})
```

**Handoffs** - one agent can delegate to another mid-run. The full transcript carries over; only
the system prompt swaps to the new agent's instructions. Loop-safe by construction: an agent
handing off to itself is blocked instantly, and a configurable `maxHandoffs` (default 10) caps
longer chains.

```ts
const billingAgent = new Agent({ name: 'BillingAgent', ... })
const triageAgent = new Agent({ name: 'TriageAgent', ..., handoffs: [billingAgent] })

const result = await run(triageAgent, 'What did I pay on my last invoice?')
result.handoffs // [{ from: 'TriageAgent', to: 'BillingAgent', reason: '...', turn: 0 }]
```

**Streaming & events** - `stream()` is an async generator yielding events as they happen; `run()`
is implemented on top of it, so both share one code path.

```ts
for await (const event of stream(agent, 'hi')) {
    switch (event.type) {
        case 'text_delta': /* ... */ break
        case 'tool_start':
        case 'tool_end': /* ... */ break
        case 'handoff': /* ... */ break
        case 'guardrail_triggered': /* ... */ break
        case 'run_completed':
        case 'run_failed': /* ... */ break
    }
}
```

**Tracing** - every `RunResult` carries a `trace`: run ID, a span per model call/tool call/handoff/
guardrail hit/output-repair retry, timing, and aggregated token usage.

```ts
const result = await run(agent, '...')
console.log(result.trace.tokenUsage) // { promptTokens, completionTokens, totalTokens }
console.log(result.trace.spans) // full span list with timing and errors
```

**Model providers** - the runner talks to a provider-agnostic `ModelProvider` interface, not
directly to any SDK's types. `openai(...)` is the shipped adapter; `mockProvider(...)` is a
network-free one for tests and examples. Adding another real provider (Anthropic, Gemini) means
implementing the same interface - no changes to the runner.

## Examples

| File | Demonstrates |
|---|---|
| [`examples/basic.ts`](examples/basic.ts) | Core loop, a real async tool call |
| [`examples/sessions.ts`](examples/sessions.ts) | Multi-turn history via `Session` |
| [`examples/structured-output.ts`](examples/structured-output.ts) | Schema validation + repair retry |
| [`examples/guardrails.ts`](examples/guardrails.ts) | Input/output/tool guardrails |
| [`examples/handoffs.ts`](examples/handoffs.ts) | Delegation, self-handoff block, loop cap |
| [`examples/streaming.ts`](examples/streaming.ts) | Live event stream |
| [`examples/tracing.ts`](examples/tracing.ts) | Full trace inspection, token usage, error spans |

Run any of them with `npm run example:<name>` (e.g. `npm run example:handoffs`).

## Development

```bash
npm run typecheck   # tsc --noEmit
npm run build       # tsup -> dist/ (ESM + CJS + .d.ts)
```

## License

MIT
