# LIVE vs MOCK

## Gemini native tool-call routing (2026-12-01)

When `OPENAI_COMPATIBLE_BASE_URL` is Google's `generativelanguage.googleapis.com/.../openai/` endpoint, the configured model ID is routed through Mastra's native Google adapter so Gemini 3 thought signatures survive tool-call follow-up requests. This route requires `GOOGLE_GENERATIVE_AI_API_KEY`; `OPENAI_COMPATIBLE_API_KEY` is not used as a replacement. The latest native route and schema fix have not been verified live. Earlier user-observed testing found plain chat working through Google's OpenAI-compatible endpoint but tool follow-up failed; that does not verify this native route. Injected strict fake-provider tests are MOCK transport tests. Non-Google OpenAI-compatible endpoints continue through the existing adapter.

## OpenAI-compatible model defaults (2026-11-28)

`OPENAI_COMPATIBLE_MODEL` and `OPENAI_COMPATIBLE_FALLBACK_MODEL` select the endpoint's primary and fallback model IDs. The `.env.example` values were selected for the configured Gemini-compatible endpoint; replace them for local Ollama or another service. Configured IDs are listed in the picker even if the endpoint's model catalog omits them. Provider errors surface their HTTP status and sanitized message; API keys are redacted. Automated tests exercise retry and fallback with a stubbed `fetch` (MOCK transport); they do not establish that any live provider works from this checkout.

This file records what the current checkout does. Availability of a provider key enables a live integration; missing keys may disable that capability or select mock behavior. A key alone does not mean an end-to-end integration has been verified.

## Current behavior (source audit, 2026-12-02)

| Area | LIVE behavior | MOCK or unavailable behavior | Evidence |
| --- | --- | --- | --- |
| Language model | The provider router supports Nebius, generic OpenAI-compatible endpoints, and Google's native adapter for Google Generative Language URLs. Native ordered fallbacks retain streaming/tool calls. Live Google tool calls remain unverified in this checkout. | With neither live provider configured, `createMockModel` supplies scripted MOCK output and responses identify themselves as MOCK. | `src/lib/server/model-provider.ts`, `src/lib/server/config.ts`, `src/lib/server/runtime.ts`, `src/lib/server/mock-model.ts` |
| Model usage | Token counts and the answering model are recorded per usage event. Cost uses known catalog prices and is labeled an estimate. | Unknown prices and unavailable fallback model identity are stored as unknown (`NULL` cost); no price is invented. | `src/lib/server/db.ts`, `src/lib/server/runtime.ts`, `src/components/Message.tsx` |
| Web search | Tavily tools are built when web search is enabled and `TAVILY_API_KEY` is present. | Without the key, web search is unavailable and the bot is told to say so. | `src/lib/server/tools.ts` |
| Cloud browser | Browserbase sessions are created for bots with browser access when configured. Browser permission enforcement has not been confirmed against a live session. | Without the Browserbase key, browser capability is unavailable; do not describe a local simulation as live browsing. | `src/lib/server/tools.ts`, `src/lib/server/browserbase.ts`, `src/lib/server/runtime.ts` |
| Connected apps | Composio and MCP connector code is present. The requested live GitHub/Slack via Composio and MCP integrations are not accepted as complete or verified end to end. | Without the relevant service/key, these actions are unavailable. README's DeepWiki MCP test refers to a historical run, not a current verification. | `src/lib/server/composio.ts`, `src/lib/server/connectors.ts`, `src/lib/server/mcp-servers.ts` |
| Room routing | Jev routing is available when `TYPESAFE_API_KEY` is configured. | Without the key, Auto rooms fall back to the room's lead bot. | `src/lib/server/jev.ts`, `README.md` |
| Memory | Markdown files are read and changed on the local filesystem. | This is not a mocked integration; memory writes are real local writes even when the language model is mocked. | `src/lib/server/memory-files.ts` |
| Chief of Staff planner | Goal planning and final consolidation use the selected Chief bot's configured provider through a tools-free Mastra agent. A supplied live goal run produced a partial deliverable after “Write Summary” timed out on every attempt at 120 seconds each, including two retries; cause unknown. The reported answer gave Next.js 16 and October 21, 2025, but no exact minor version. | The scripted chat MOCK model is not a planner; if it does not return valid plan JSON, goal creation fails clearly after one retry. Deterministic MOCK plan output exists only in `src/lib/server/planner.test.ts`. | `src/lib/server/planner.ts`, `src/lib/server/planner.test.ts`, user-supplied live run observation |
| Skills and seeded agents | Skills and agent profiles are loaded from local Markdown/JSON files and affect system instructions/configuration. They do not themselves execute actions. | `scripts/smoke-goal.ts` labels output from `/api/bootstrap` as MOCK when no live provider is configured. The deterministic planner fake is test-only. | `skills/*.md`, `agents/*.json`, `src/lib/server/skills.ts`, `src/lib/server/agent-profiles.ts`, `scripts/smoke-goal.ts` |

## Reporting requirements

- Use **LIVE** only when an actual configured provider or local subsystem performed the action.
- Use **MOCK** for scripted model output or simulated integration behavior.
- Report unavailable capabilities as unavailable; do not relabel them as mock success.
- Update this table when code, UI labels, or verified integration behavior changes.
- **UNVERIFIED:** The latest Google-specific schema fix has fake-provider tests; it has not been verified against live Google.
- **UNVERIFIED:** Mastra's internal logger may still print raw provider error bodies. User-facing redaction does not prove internal logs are safe to share.
- **NOT BUILT:** Durable scheduler, natural-language agent factory, three requested live integrations, most proposed UI screens, and five of seven proposed demos. Existing Composio/MCP code is connector plumbing, not proof that those live integrations are complete.
