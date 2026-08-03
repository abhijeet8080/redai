// This does NOT make any network calls - there's no API key in this environment to test the
// real Anthropic/Gemini APIs against. What it does verify:
//   1. Each provider constructs without throwing (env var lookups, client init).
//   2. Each satisfies the ModelProvider interface (name/generate/stream) at both the type level
//      (this file typechecks against the *actual* installed @anthropic-ai/sdk and @google/genai
//      type definitions - not guessed shapes) and at runtime (typeof checks below).
// Message/tool-schema conversion correctness (internal to anthropic.ts / gemini.ts) is exercised
// against real SDK types by `tsc`, the same rigor the OpenAI adapter got - but none of the three
// real providers have been called against a live API in this repo. Treat these two as
// implemented-and-typechecked, not live-verified, until you run them with real keys.
import { anthropic, gemini, openai } from '../src/index.js'
import type { ModelProvider } from '../src/index.js'

const providers: ModelProvider[] = [
    openai({ model: 'gpt-4o', apiKey: 'sk-placeholder' }),
    anthropic({ model: 'claude-opus-4-6', apiKey: 'sk-ant-placeholder' }),
    gemini({ model: 'gemini-2.0-flash', apiKey: 'placeholder' }),
]

for (const provider of providers) {
    const shapeOk = typeof provider.name === 'string' && typeof provider.generate === 'function' && typeof provider.stream === 'function'
    console.log(`${provider.name}: constructs ok, satisfies ModelProvider interface = ${shapeOk}`)
}
