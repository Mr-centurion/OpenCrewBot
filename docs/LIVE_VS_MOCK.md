# LIVE vs MOCK

## Gemini native tool-call routing (2026-12-01)

When `OPENAI_COMPATIBLE_BASE_URL` is Google's `generativelanguage.googleapis.com/.../openai/` endpoint, the configured model ID is routed through Mastra's native Google adapter so Gemini 3 thought signatures survive tool-call follow-up requests. This route requires `GOOGLE_GENERATIVE_AI_API_KEY`; `OPENAI_COMPATIBLE_API_KEY` is not used as a replacement. The key's presence enables the LIVE route, but no live Google call was verified here. Injected strict fake-provider tests are MOCK transport tests. Non-Google OpenAI-compatible endpoints continue through the existing adapter.

## OpenAI-compatible model defaults (2026-11-28)

`OPENAI_COMPATIBLE_MODEL` and `OPENAI_COMPATIBLE_FALLBACK_MODEL` select the endpoint's primary and fallback model IDs. The `.env.example` values were selected for the configured Gemini-compatible endpoint; replace them for local Ollama or another service. Configured IDs are listed in the picker even if the endpoint's model catalog omits them. Provider errors surface their HTTP status and sanitized message; API keys are redacted. Automated tests exercise retry and fallback with a stubbed `fetch` (MOCK transport); they do not establish that any live provider works from this checkout.

This file records what the current checkout does. Availability of a provider key enables a live integration; missing keys may disable that capability or select mock behavior. A key alone does not mean an end-to-end integration has been verified.

## Current behavior (source audit, 2026-11-26)

| Area | LIVE behavior | MOCK or unavailable behavior | Evidence |
| --- | --- | --- | --- |
| Language model | The provider router supports Nebius Token Factory and a configured OpenAI-compatible endpoint (`OPENAI_COMPATIBLE_BASE_URL`, optional `OPENAI_COMPATIBLE_API_KEY`). Native ordered fallbacks retain streaming/tool calls. Live calls were not verified in this session. | With neither live provider configured, `createMockModel` supplies scripted MOCK output and responses identify themselves as MOCK. | `src/lib/server/model-provider.ts`, `src/lib/server/config.ts`, `src/lib/server/runtime.ts`, `src/lib/server/mock-model.ts` |
| Model usage | Token counts and the answering model are recorded per usage event. Cost uses known catalog prices and is labeled an estimate. | Unknown prices and unavailable fallback model identity are stored as unknown (`NULL` cost); no price is invented. | `src/lib/server/db.ts`, `src/lib/server/runtime.ts`, `src/components/Message.tsx` |
| Web search | Tavily tools are built when web search is enabled and `TAVILY_API_KEY` is present. | Without the key, web search is unavailable and the bot is told to say so. | `src/lib/server/tools.ts` |
| Cloud browser | Browserbase sessions are created for bots with browser access when configured. | Without the Browserbase key, browser capability is unavailable; do not describe a local simulation as live browsing. | `src/lib/server/tools.ts`, `src/lib/server/browserbase.ts` |
| Connected apps | Composio tools can connect to configured apps when `COMPOSIO_API_KEY` is present. | Without the key, connected-app actions are unavailable. Live app actions have not been verified in this audit. | `src/lib/server/composio.ts`, `src/lib/server/connectors.ts` |
| Room routing | Jev routing is available when `TYPESAFE_API_KEY` is configured. | Without the key, Auto rooms fall back to the room's lead bot. | `src/lib/server/jev.ts`, `README.md` |
| Memory | Markdown files are read and changed on the local filesystem. | This is not a mocked integration; memory writes are real local writes even when the language model is mocked. | `src/lib/server/memory-files.ts` |
| Chief of Staff planner | Goal planning and final consolidation use the selected Chief bot's configured provider through a tools-free Mastra agent. A live plan was not verified in this session. | The scripted chat MOCK model is not a planner; if it does not return valid plan JSON, goal creation fails clearly after one retry. Deterministic MOCK plan output exists only in `src/lib/server/planner.test.ts`. | `src/lib/server/planner.ts`, `src/lib/server/planner.test.ts` |
| Skills and seeded agents | Skills and agent profiles are loaded from local Markdown/JSON files and affect system instructions/configuration. They do not themselves execute actions. | `scripts/smoke-goal.ts` labels output from `/api/bootstrap` as MOCK when no live provider is configured. The deterministic planner fake is test-only. | `skills/*.md`, `agents/*.json`, `src/lib/server/skills.ts`, `src/lib/server/agent-profiles.ts`, `scripts/smoke-goal.ts` |

## Reporting requirements

- Use **LIVE** only when an actual configured provider or local subsystem performed the action.
- Use **MOCK** for scripted model output or simulated integration behavior.
- Report unavailable capabilities as unavailable; do not relabel them as mock success.
- Update this table when code, UI labels, or verified integration behavior changes.
