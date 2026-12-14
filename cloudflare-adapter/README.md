# Cloudflare J.A.R.V.I.S. integration lab

This branch is an isolated prototype for adapting selected FreeLLMAPI routing ideas to Cloudflare Workers.

## Scope

- Free-only provider filtering with explicit verification and no payment-method/card requirement.
- Exact HTTPS host allowlist; arbitrary provider URLs are rejected.
- OpenAI-compatible non-streaming chat request adapter.
- Ordered failover on rate limits, quota exhaustion, upstream outages and transport failures.
- Bounded Retry-After parsing and secret-free attempt diagnostics.
- No paid-provider fallback and no implicit billing action.

## Deliberate limitations

- This prototype is not connected to the production J.A.R.V.I.S. Worker.
- It does not configure any provider, add secrets, or make live provider calls by itself.
- A provider is eligible only after its free tier, no-card requirement, model access and current terms are independently verified and explicitly configured.
- Cooldowns and usage counters are returned as attempt metadata but are not yet persisted. The later Cloudflare integration should store these in the existing Durable Object/KV design only after a migration review.
- This module currently supports OpenAI-compatible chat completions only; provider-specific APIs and attachments require separate adapters.
- It does not replace J.A.R.V.I.S.'s current Ollama/OpenAI/Gemini/Claude adapters or its approval controls.

## Tests

Run with Node.js 20+:

\`node --test router.test.js\`

The tests use mocked responses and make no network calls.
