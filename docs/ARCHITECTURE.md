# Architecture

OpenCrewBot extends a Next.js/React application with Mastra agents. Application state is stored in SQLite through `@libsql/client`; Mastra keeps model-facing conversation state separately. This is a local, single-owner application.

## Agent actions and permissions

**LIVE-capable / locally implemented:** Built-in tools are created in `src/lib/server/tools.ts`; Composio and MCP tools are assembled in `src/lib/server/connectors.ts`. Both paths wrap agent tool executors with `wrapTool`, which calls the central `executeGated` function in `src/lib/server/permissions.ts`. The gate checks tool registration, deny lists, permission level, allowlists, action limits, task cancellation, and approval state, and writes redacted audit events to SQLite. Supported permission levels are `ask-first`, `controlled`, and `full`.

**UNVERIFIED:** Browserbase's Mastra browser tool set is wrapped in `runtime.ts`, but live browser permission behavior has not been confirmed against a live session. See [Known limitations](KNOWN_LIMITATIONS.md).

## Model router

**LIVE-capable / provider paths implemented:** `src/lib/server/model-provider.ts` defines provider selection and ordered fallbacks. Nebius uses its provider adapter. Non-Google OpenAI-compatible endpoints use the endpoint base URL and optional key. A Google Generative Language OpenAI-compatible URL is routed to Mastra's native Google model adapter so tool-call signatures are preserved; that route uses `GOOGLE_GENERATIVE_AI_API_KEY`. Without a configured live provider, the app selects the scripted MOCK model.

The selected model can fall back through the configured order. Runtime usage events record the answering model when identifiable, input/output token counts, and an estimated cost when catalog pricing is known. Unknown price or ambiguous model attribution remains unknown rather than being guessed. **MOCKED:** fallback and Google schema behavior have automated fake-provider tests. **UNVERIFIED:** no live Google call is confirmed for this checkout.

## Persistent memory

**LIVE local subsystem:** `src/lib/server/memory-files.ts` reads and writes user-editable Markdown files. Per-agent memory remains at `data/workspaces/<botId>/MEMORY.md`; additional scopes include room, project, user preferences, and decisions. New provenance entries include date, author, fact, reason, and task ID. Secrets are redacted, legacy lines remain readable, and prompt construction reads current file content rather than a cached copy.

## SQLite task engine and Chief of Staff

**LIVE local subsystem:** `src/lib/server/tasks.ts` and `src/lib/server/db.ts` persist tasks and append-only task status events. The engine validates dependency graphs and legal state changes, runs eligible independent tasks with bounded worker concurrency, and supports cancellation, timeouts, retries, and restart recovery. Task execution uses the existing `runTurn` path in `runtime.ts`, retaining the per-chat chain and permission gate. A task may pause in `awaiting-approval`; a pending approval does not survive process restart as a resumable approval.

**LIVE-capable / implemented:** `src/lib/server/planner.ts` implements the Chief of Staff planner. It asks the configured model for structured tasks, validates agent IDs and dependencies, persists goal plans, waits for user approval, accepts mid-run instructions, and creates a final deliverable that marks missing task outputs. **MOCKED:** deterministic plan generation is injected in tests. A user-reported live goal run completed partially after repeated summary-task timeouts; see [Known limitations](KNOWN_LIMITATIONS.md).

## Skills and agent profiles

**LIVE local configuration:** Skills are loaded from Markdown files in `skills/` by `src/lib/server/skills.ts`; task keywords and a bot's declared skills select prompt instructions. A skill can only be selected when its required tools are already available to the bot, so it cannot expand permissions. Seed profiles are JSON files under `agents/`, loaded by `src/lib/server/agent-profiles.ts` and applied by `service.ts`. They define persona, model, skills, permissions, tools, and expected output format.

This is profile-based seeding, not a natural-language agent factory. The scheduler and extended room orchestration are not built.
