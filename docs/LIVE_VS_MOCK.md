# LIVE vs MOCK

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

## Reporting requirements

- Use **LIVE** only when an actual configured provider or local subsystem performed the action.
- Use **MOCK** for scripted model output or simulated integration behavior.
- Report unavailable capabilities as unavailable; do not relabel them as mock success.
- Update this table when code, UI labels, or verified integration behavior changes.
