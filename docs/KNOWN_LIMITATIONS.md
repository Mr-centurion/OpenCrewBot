# Known limitations

This document separates implementation from verification. **LIVE** means an actual configured service or local subsystem performed the action; **MOCKED** means deterministic or injected test behavior; **NOT BUILT** means the capability is absent or incomplete. Unverified behavior is labeled explicitly.

## Not built or incomplete

- **NOT BUILT — three live integrations:** The requested end-to-end GitHub and Slack integrations through Composio, plus an MCP server integration, are not accepted as complete. Composio and MCP connector code exists (`src/lib/server/composio.ts`, `mcp-servers.ts`, `connectors.ts`), but live sign-in, tool execution, and the three requested live integrations have not been verified. The old README records a prior DeepWiki MCP test; it is historical and was not reverified for this audit. Tavily web search is separate and does not count toward these three.
- **NOT BUILT — scheduler:** There is no durable scheduler or schedules API.
- **NOT BUILT — natural-language agent factory:** Bots can be created and seeded from profile files, but a natural-language request that creates a validated agent is not implemented.
- **NOT BUILT — extended rooms:** Existing room routing and handoffs are present, with a handoff depth limit of 2 in `src/lib/server/rooms.ts`. Durable room task graphs and broader loop prevention are not built.
- **NOT BUILT — most of the 12 proposed UI screens:** The app currently has chat and goals views, settings/connections panels, and bot/room inspector forms. Most of the proposed 12-screen product surface is not implemented.
- **NOT BUILT — five of seven proposed demos:** Only two of the seven planned demos are implemented. The demo inventory has not been independently re-audited in this session.

## Known issues and unverified behavior

- **UNVERIFIED — browser permission gating:** Browser tools are wrapped at the browser tool boundary in `src/lib/server/runtime.ts`, but end-to-end permission enforcement for browser actions has not been confirmed against a live Browserbase session.
- **UNVERIFIED — provider error logging:** User-facing model errors are redacted by `src/lib/server/model-provider.ts`. Mastra's internal logger may still print raw provider errors; inspect logs before sharing them.
- **KNOWN — pending approval during restart:** Restart recovery in `src/lib/server/tasks.ts` fails a task left awaiting approval rather than resuming that approval. The pending approval cannot currently be continued across restart.
- **UNVERIFIED — research-agent search allowlist migration:** Seed profile files configure controlled-mode research search. It is unconfirmed whether the pre-approved search policy applies to every already-existing research bot or only newly seeded agents. Do not assume it is effective for old bots.
- **KNOWN — Next.js security upgrade:** `package.json` currently pins Next.js `16.4.0`. The reported security-upgrade notice has not been applied. The notice itself and the appropriate upgrade version were not independently checked for this document.
- **LIVE — report task timeout observed:** In the supplied live goal run, “Write Summary” timed out on all attempts at 120 seconds each, including two retries. The cause is unidentified. The goal finished as partial, and the partial deliverable listed that section as missing. This is an observation from that run, not a claim that all summary tasks will time out.
- **LIVE — limited version answer observed:** The live research answer reported only the major version, Next.js 16, and the supplied release date October 21, 2025; it did not establish the exact minor version. The date and major version are reported from that run and were not independently reverified here.
- **UNVERIFIED — live Google tool execution:** The latest Google-native route and Tavily schema fix have fake-provider tests, but have not been verified live. Earlier user-observed testing found plain chat working through Google's OpenAI-compatible endpoint while tool follow-up failed; that does not verify the current native-Google tool route.
- **UNVERIFIED — current provider prices and quotas:** The repository does not establish Gemini free-tier terms or current Tavily prices/limits. Check current provider pricing.

## Verified locally

- **MOCKED — automated checks:** The latest recorded run passed 73 Vitest tests and `tsc --noEmit --incremental false --pretty false`. These checks do not prove live integrations work.
- **MOCKED — provider and approval tests:** Model fallback, Google schema behavior, and rejected approval behavior are exercised with fakes/stubs.
- **LIVE — local persistence implementation:** SQLite stores tasks, task events, permission audit rows, model usage rows, bots, rooms, and chat messages; Markdown memory is stored on the local filesystem. This describes local code behavior, not a live third-party integration.
