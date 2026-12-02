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
- **LIVE — Write Summary timeouts (goal `ddd99372-884a-4d21-aff4-77d77ab704a6`):** Task `b56b5413-eb6e-494d-a878-b5a918b9d241` (“Write Summary”, Quill) timed out on all 3 attempts at 120 seconds each (2 retries). Stored turns show zero input/output tokens, no tool calls, no text, and no approval events. No provider error was recorded; the task has the generic `Task timed out.` error. The goal ended partial and its partial deliverable listed this task as missing. Each turn ended stopped, the timeout/retry/cancellation logic ran as designed, and the task ended timed out.
- **LIVE — control rerun:** On a later rerun with the same goal and dependency output, Quill completed in about 49 seconds with 1,029 input and 81 output tokens and zero retries. The recorded model attribution is unknown, so this is not a strict same-model comparison. The hang was not reproduced. **Cause remains unidentified.** Leading hypothesis, unconfirmed: a stalled or rate-limited provider call.
- **LIVE — control rerun output weakness:** The rerun returned two sentences instead of the requested three and gave only the major version (Next.js 16), not an exact minor version.
- **LIVE — seeded model route:** The saved Nebius/MiniMax model setting on the seeded agents was a stale default for this run. The failed attempts recorded the `openai-compatible` / `gemini-3.5-flash` route.
- **UNVERIFIED — live Google tool execution:** The latest Google-native route and Tavily schema fix have fake-provider tests, but have not been verified live. Earlier user-observed testing found plain chat working through Google's OpenAI-compatible endpoint while tool follow-up failed; that does not verify the current native-Google tool route.
- **UNVERIFIED — current provider prices and quotas:** The repository does not establish Gemini free-tier terms or current Tavily prices/limits. Check current provider pricing.

## Verified locally

- **MOCKED — automated checks:** The latest recorded run passed 73 Vitest tests and `tsc --noEmit --incremental false --pretty false`. These checks do not prove live integrations work.
- **MOCKED — provider and approval tests:** Model fallback, Google schema behavior, and rejected approval behavior are exercised with fakes/stubs.
- **LIVE — local persistence implementation:** SQLite stores tasks, task events, permission audit rows, model usage rows, bots, rooms, and chat messages; Markdown memory is stored on the local filesystem. This describes local code behavior, not a live third-party integration.
