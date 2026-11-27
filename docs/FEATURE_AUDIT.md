# OpenCrewBot Feature Audit

**Audit date:** 2026-11-26  
**Scope:** Existing repository before OpenCrewBot 2.0 changes. This is a source audit; it does not claim that integrations work against live credentials unless the source has a live path. No application source was changed for this audit.

## Architecture overview

### Stack and entry points

- **Languages:** TypeScript and TSX are used for application/server code; CSS is used for styles; Markdown for documentation; SVG and raster images for assets. The application code is under `src/`.
- **Frameworks/runtime:** Next.js 16 App Router, React 19, Mastra `Agent` and `AgentController`, `@libsql/client`/Mastra LibSQL storage, Tailwind CSS 4, and pnpm 11.21.0. See `package.json`, `next.config.ts`, and `src/app/layout.tsx`.
- **Page entry:** `src/app/page.tsx` renders `OpenCrewBotApp` from `src/components/OpenCrewBotApp.tsx`.
- **API entry points:** Next route handlers under `src/app/api/`. Important routes include `/api/bootstrap`, `/api/events`, `/api/conversations/[id]/messages`, `/api/conversations/[id]/approval`, `/api/conversations/[id]/answer`, bot/room CRUD, model catalog, memory, and connection management.
- **Request guard:** `src/proxy.ts` exports `proxy` and `config`; API requests are restricted to allowed local hostnames and same-origin/browser-origin checks. The source comments explicitly state that loopback binding is the real boundary and that this is not a substitute for sign-in.

### Folder map

| Path | Responsibility |
| --- | --- |
| `src/app/` | Next.js page, layout, icons, styles, and API route handlers. |
| `src/components/` | Client UI: app shell, sidebar, chat, bot/room forms, inspector, model picker, settings and connections. |
| `src/lib/client/` | Browser-side API wrapper, event/state reducer, formatting and connection hooks. |
| `src/lib/server/` | Bot/room/conversation services, Mastra runtime, storage, model catalog, prompt, tools, memory, room routing and integrations. |
| `src/lib/shared/` | JSON-friendly types and message preview helpers shared by browser and server. |
| `docs/` | README-supporting documentation, screenshots and project docs. |
| `public/` | Static assets, including the architecture image at `public/image.png`. |
| Repository root | Next.js, TypeScript, ESLint and pnpm configuration; `.env.example`; `README.md`; `LICENSE`. |

### Agents, routing, rooms and turns

There is no separate agent-definition language or agent-factory service. A bot is a persisted `Bot` record (`src/lib/shared/types.ts`, interface `Bot`) with a name, handle, role/title, description, instructions, model id, enabled tools, enabled connections, approval mode and UI fields. `src/lib/server/service.ts` provides `createBot`, `updateBot`, and `deleteBot`; its `seed` function creates Scout, Quill and Atlas plus the Studio room on first boot. The bot is converted to a Mastra `Agent` by `buildRuntime` in `src/lib/server/runtime.ts`; `systemPrompt` in `src/lib/server/prompt.ts` supplies its role, user instructions, capabilities and memory.

Direct-message routing is selected by the person in the UI. Room routing is implemented in `src/lib/server/rooms.ts`: `decideResponders` honors `@everyone`, explicit bot mentions, the room's `everyone` or `lead` mode, or calls `pickResponders` in `src/lib/server/jev.ts` for Auto mode. Jev is a live TypeSafe API call when `TYPESAFE_API_KEY` is set; `pickResponders` returns `null` on missing key, timeout, HTTP/shape failure or confidence below 0.55, and the room then uses its configured lead. `runRoom` executes selected responders sequentially, gives each bot recent messages since it last spoke, and enqueues bot-to-bot @mention handoffs with a maximum depth of two.

`runTurn` in `src/lib/server/runtime.ts` serializes work with an in-memory promise chain keyed by conversation and bot. `runRoom` has an additional in-memory responder queue. These are conversation-turn queues, not persisted tasks: there is no task entity with dependencies, retries, task status, per-task approvals, or a durable task scheduler. Runtime sessions, chains, active folders and stop epochs are in a `globalThis` state object; they do not survive process restart.

### Persistence and memory

`src/lib/server/config.ts` sets the data directory from `OPENCREWBOT_DATA_DIR` (default `./data`), `APP_DB_URL` (`opencrewbot.db`), and `MASTRA_DB_URL` (`mastra.db`). `src/lib/server/db.ts` creates SQLite tables for bots, rooms, messages, settings and conversation read/generation metadata. Bot and room records and messages are serialized JSON. Mastra stores model-facing thread history separately through `LibSQLStore` and `Memory` in `runtime.ts`.

`src/lib/server/memory-files.ts` stores each bot's editable Markdown at `<data-dir>/workspaces/<botId>/MEMORY.md`; the default therefore is `data/workspaces/<botId>/MEMORY.md`. `appendMemory` adds a date, `writeMemory` applies secret-pattern redaction, and `memoryForPrompt` loads up to 200 lines/16 KiB. The memory API is `src/app/api/bots/[id]/memory/route.ts`; `MemoryEditor` is in `src/components/BotForms.tsx`. Current notes are plain Markdown, but the built-in append format records only a date, not a complete what/when/why provenance record.

On boot, `boot` in `src/lib/server/service.ts` calls `sweepInterrupted`: persisted messages left streaming are marked stopped, and running or approval-waiting tool parts are marked denied. This preserves a visible interruption record; it does not resume the turn or restore the in-memory session/approval state.

### Tools, integrations and approvals

`buildTools` in `src/lib/server/tools.ts` constructs enabled built-in tools: Tavily search/read/crawl, Markdown memory read/edit, Mastra Code Mode over a QuickJS sandbox, and (through Mastra's browser integration) Browserbase browser tools. `buildConnectorTools` in `src/lib/server/connectors.ts` loads a bot's selected Composio toolkits and user-configured MCP servers. `buildRuntime` combines these tool maps and passes them to a Mastra `AgentController`.

`toolCategory` in `tools.ts` maps tool names to Mastra categories using exact names and naming heuristics. `sessionFor` in `runtime.ts` sets `read`, `edit`, and `other` to allow; it sets `mcp` and `execute` to ask unless the bot is configured for Full access. Controller events `tool_approval_required` and `tool_end` are converted by `TurnFolder` into UI state. `/api/conversations/[id]/approval` calls `respondToApproval`, which resumes/declines a pending Mastra tool approval. Thus an approval mechanism exists in Mastra; the code does not show a separate application-owned central policy gate covering every external action path, and there is no test suite proving rejected actions cannot execute.

Live paths are key-gated:

- **Nebius Token Factory (model inference and live model catalog):** `config.ts:isMock`, `runtime.ts:buildRuntime`, and `models.ts:fetchLive`. With `NEBIUS_API_KEY`, model calls use `nebius/<bot.model>` and the catalog is fetched from Token Factory. Without it, the scripted `createMockModel` from `mock-model.ts` runs. This is the only integration with a scripted mock implementation; the code labels mock replies/mode in the model and UI.
- **Tavily (search, page extract, crawl):** `tools.ts:webTools` and `buildTools`. Live only when `TAVILY_API_KEY` exists; missing key makes the capability unavailable. No Tavily mock is present.
- **Browserbase (cloud browser):** `browserbase.ts:createSession` and `tools.ts:buildTools`. Live only when `BROWSERBASE_API_KEY` is configured; otherwise browser tools are unavailable and the UI asks for the key. No simulated browser integration is present.
- **TypeSafe Jev (room Auto routing):** `jev.ts:pickResponders`. Live HTTP request when `TYPESAFE_API_KEY` is set. Missing key or failed/low-confidence response falls back to the room lead; this is fallback routing, not a mock Jev integration.
- **Composio connected apps:** `composio.ts:listApps`, `connectApp`, `disconnectApp`, and `composioTools`, plus `connectors.ts:buildConnectorTools`. Live OAuth/tool calls when `COMPOSIO_API_KEY` is set. Featured app slugs are Slack, GitHub, Gmail, Google Calendar, Notion, Linear, Google Drive and Jira; catalog search can find additional toolkits. No fake/mock app actions are present.
- **User-supplied MCP servers:** `mcp-servers.ts:addServer`, `testServer`, and `mcpTools`. Connects to the configured remote MCP endpoint over HTTP(S) and loads its real tool definitions; no mock server is included. MCP token/header values are stored server-side in the app settings database and are not returned by `toPublic`.
- **Local memory and code mode:** Memory files are real local filesystem state. QuickJS Code Mode is a local WebAssembly sandbox; it can call only tools passed into `createCodeMode`. Neither is a simulated external integration.

### UI and browser/backend communication

`OpenCrewBotApp` in `src/components/OpenCrewBotApp.tsx` loads bootstrap data through `src/lib/client/api.ts`, retains view preferences in localStorage, and opens one `EventSource` to `/api/events`. The SSE handler subscribes to the in-process bus (`src/lib/server/bus.ts`); `ServerEvent` types live in `src/lib/shared/types.ts`, and `reducer`/`applyEvent` in `src/lib/client/store.ts` fold events into client state. On stream reconnect, the app refreshes bootstrap data and the active transcript. `api.ts` uses browser `fetch` calls to JSON API routes for CRUD, messages, model changes, memory, approvals, answers, stop/clear, and connections.

Screens/components present in source:

- Main shell and conversation sidebar: `OpenCrewBotApp.tsx`, `Sidebar.tsx`.
- Direct and room chat, message composer, streaming messages, tool status, approval/answer cards and Stop: `ChatView.tsx`, `Message.tsx`.
- Bot details/edit, bot memory editor, browser view, and room members/settings inspector: `Inspector.tsx`, `BotForms.tsx`, `RoomForms.tsx`.
- New bot and new room drawers: `NewBotDrawer` in `BotForms.tsx`, `NewRoomDrawer` in `RoomForms.tsx`.
- Model search/picker: `ModelPicker.tsx`.
- Connections and Composio/MCP setup: `ConnectionsPanel.tsx`.
- General app settings: `SettingsPanel.tsx`.

## Feature audit

Status values below use exactly the requested vocabulary. “IMPLEMENTED” means source code for the described behavior exists; it does not mean every credentialed live integration was exercised in this audit.

| Feature | Status | Evidence | Notes |
| --- | --- | --- | --- |
| Bot/agent record and configuration CRUD | IMPLEMENTED | `src/lib/shared/types.ts` `Bot`; `src/lib/server/service.ts` `createBot`, `updateBot`, `deleteBot`; `src/lib/server/runtime.ts` `buildRuntime` | User-configured agents with role/instructions, model, tools, connections and approval mode. Three first-run bots are created by `seed`; no generated agent factory is evidenced. |
| Direct-message routing | IMPLEMENTED | `src/lib/server/service.ts` `sendMessage`, `parseConversation`; `src/components/Sidebar.tsx` | A person chooses a bot DM. No autonomous global planner selects a DM recipient. |
| Room routing (mention, lead, everyone, Auto/Jev) | IMPLEMENTED | `src/lib/server/rooms.ts` `decideResponders`, `runRoom`; `src/lib/server/jev.ts` `pickResponders` | Jev is live when keyed; missing/failing/uncertain Jev falls back to room lead. Explicit mentions and Everyone mode are local routing. |
| Rooms and multi-agent conversation | IMPLEMENTED | `src/lib/server/service.ts` `createRoom`, `updateRoom`; `src/lib/server/rooms.ts` `runRoom`, `roomPrompt`, `catchUp` | Multi-agent work happens inside a configured room. Each selected responder runs in sequence. |
| Bot-to-bot handoff and loop limit | PARTIAL | `src/lib/server/rooms.ts` `mentionsIn`, `runRoom`, `MAX_HANDOFF_DEPTH` | @mention handoffs are queued, self/duplicate queued targets are skipped, and depth is capped at two. There is no general dependency graph or persisted cycle/visited-task model. |
| Per-bot/per-conversation turn queue | IMPLEMENTED | `src/lib/server/runtime.ts` `runTurn`, `executeTurn`, `state.chains` | A promise chain serializes turns for the same bot and conversation. This is in-memory queueing only. |
| Durable task execution with dependencies, retries and approvals | ABSENT | Repository scan; `src/lib/server/runtime.ts` `buildRuntime` disables Mastra built-ins `task_write`, `task_update`, `task_complete`, and `task_check` | No app task schema, dependency graph, retry policy or persisted task state was found. `runTurn` queues chat turns, not durable work items. |
| Bot/room/message/settings persistence | IMPLEMENTED | `src/lib/server/db.ts` `open`, `saveBot`, `saveRoom`, `saveMessage`, `setSetting`; `src/lib/server/config.ts` | SQLite/libSQL files under the configured data directory; Mastra thread history is stored separately in `mastra.db`. |
| Restart handling | PARTIAL | `src/lib/server/service.ts` `boot`, `sweepInterrupted`; `src/lib/server/runtime.ts` `state`, `sessionFor` | Persisted streaming turns are marked stopped on boot; pending tool statuses are changed to denied. Active sessions, approvals, turn queues and tasks do not resume after restart. |
| Markdown bot memory | IMPLEMENTED | `src/lib/server/memory-files.ts` `memoryPath`, `readMemory`, `writeMemory`, `appendMemory`, `memoryForPrompt`; `src/app/api/bots/[id]/memory/route.ts`; `src/components/BotForms.tsx` `MemoryEditor` | User-editable local Markdown; prompt cap is 200 lines/16 KiB; secret-pattern redaction is applied on writes. |
| Memory provenance (what/when/why) | PARTIAL | `src/lib/server/memory-files.ts` `appendMemory`; `src/lib/server/prompt.ts` `systemPrompt` | Built-in append writes the note and date only; it does not require a reason/source provenance line. Manual editing remains possible. |
| Built-in web search/extract/crawl | PARTIAL | `src/lib/server/tools.ts` `webTools`, `buildTools` | Live Tavily calls when configured; otherwise unavailable, not mocked. |
| Browser tool | PARTIAL | `src/lib/server/browserbase.ts` `createSession`, `announceLiveView`; `src/lib/server/tools.ts` `buildTools`; `src/components/Inspector.tsx` `BrowserView` | Live cloud browser only with Browserbase credentials. Missing credentials disable the capability; no browser simulation is evidenced. |
| QuickJS code mode | IMPLEMENTED | `src/lib/server/tools.ts` `buildTools`, `createCodeMode` | Local sandbox with timeout and memory limit; only exposes tools passed to the code mode. |
| MCP server support | PARTIAL | `src/lib/server/mcp-servers.ts` `addServer`, `testServer`, `mcpTools`; `src/lib/server/connectors.ts` `buildConnectorTools` | Live calls to user-configured MCP endpoints. No mock endpoint or built-in retry/task orchestration is shown. |
| Composio integration | PARTIAL | `src/lib/server/composio.ts` `listApps`, `connectApp`, `disconnectApp`, `composioTools`; `src/lib/server/connectors.ts` `buildConnectorTools` | Live OAuth and tool execution when configured. No mock actions; README identifies live service behavior as not verified against credentials. |
| TypeSafe Jev integration | PARTIAL | `src/lib/server/jev.ts` `pickResponders` | Live HTTP classifier when configured, otherwise deterministic lead fallback; not a mock model. No live credential run was possible in this audit. |
| Nebius model inference and catalog | PARTIAL | `src/lib/server/runtime.ts` `buildRuntime`; `src/lib/server/models.ts` `fetchLive`, `listModels`; `src/lib/server/config.ts` `isMock` | Live inference/catalog through Nebius with a key; a scripted local model is used without one. The runtime prefixes all model IDs with `nebius/`. |
| Multi-provider model routing | ABSENT | `src/lib/server/runtime.ts` `buildRuntime`; `src/lib/server/models.ts` `fetchLive` | No provider adapter/router selection was found: all configured model calls are routed through `nebius/`. Model IDs/catalog entries do not establish live inference through those models' original providers. |
| Approval prompts for agent tool actions | IMPLEMENTED | `src/lib/server/tools.ts` `toolCategory`; `src/lib/server/runtime.ts` `sessionFor`, `TurnFolder.handle`, `respondToApproval`; `src/app/api/conversations/[id]/approval/route.ts`; `src/components/Message.tsx` | Mastra category permissions ask for `mcp` and `execute` unless Full access; read/edit/other are auto-allowed. Approval events render and can be answered through the API. |
| One app-owned central permission gate for all external actions | ABSENT | `src/lib/server/runtime.ts` `sessionFor`; `src/lib/server/tools.ts` `toolCategory`; `src/app/api/connections/mcp/[id]/test/route.ts` | Agent tool approvals are delegated to Mastra category policies, while connection setup/test routes perform service calls through route handlers. No single application-owned gate or rejected-action test suite was found. |
| Scheduling / recurring agent work | ABSENT | Repository scan; `package.json` scripts/dependencies; `src/lib/server/runtime.ts` | No scheduler, schedule persistence or recurring-job route/module was found. |
| Chief of Staff planner/orchestrator | ABSENT | `src/lib/server/service.ts` `seed`; `src/lib/server/rooms.ts` `runRoom` | Seeded Atlas has a planning role and instruction text; that is a configured bot, not a dedicated planner that decomposes goals into durable tasks and supervises execution. |
| Agent factory from task/role specifications | ABSENT | `src/lib/server/service.ts` `createBot`; `src/components/BotForms.tsx` `BotForm` | Bot creation is form-driven CRUD; no factory/planning pipeline that generates and validates an agent from a work specification was found. |
| Skills/plugin system for reusable agent capabilities | ABSENT | Repository scan; `src/lib/server/tools.ts` `buildTools` | Tools are assembled from code and configured integrations; no user-installable skill manifest/loader/lifecycle was found. |
| UI screens | IMPLEMENTED | `src/components/OpenCrewBotApp.tsx` `OpenCrewBotApp`; `Sidebar.tsx`, `ChatView.tsx`, `Inspector.tsx`, `BotForms.tsx`, `RoomForms.tsx`, `ModelPicker.tsx`, `ConnectionsPanel.tsx`, `SettingsPanel.tsx` | Sidebar, DM/room chat, inspector tabs, bot/room forms, memory editor, browser view, model picker, connections and settings are in source. Runtime rendering could not be exercised in this environment. |

## Existing architectural limitations

1. **Provider coupling:** `buildRuntime` selects `nebius/${holder.bot.model}`. Static catalog entries with other vendor-style IDs do not add provider adapters.
2. **No task graph:** The only queue is a process-local promise chain for bot/conversation turns, plus a short-lived room responder queue. There is no durable task id, dependency, retry or task-level approval model.
3. **Restart is interruption handling, not recovery:** Chat data and model history persist, but live sessions/approval continuations do not. `sweepInterrupted` marks unfinished messages stopped rather than resuming them.
4. **No central application-owned permission gate:** Agent actions use Mastra's category-based permission API and a name-based resolver. Some categories are unconditionally allowed. The resolver's correctness and complete coverage are not demonstrated by tests; no tests are present/configured.
5. **Approvals are category/bot-mode based:** There is no task-level approval flag/workflow, durable approval record, or universal gate for direct user-triggered integration setup/test calls.
6. **Memory lacks required provenance:** Built-in notes have a date but no mandatory source/reason and no structured provenance schema.
7. **Room loop prevention is bounded, not general:** Handoff depth is capped at two, but there is no persisted task graph or general cycle detection across arbitrary work.
8. **No Chief of Staff or agent factory:** Atlas's role prompt says it plans; orchestration and agent creation remain ordinary room/bot functionality.
9. **No skills or scheduler subsystems:** No reusable skills registry/loader or scheduled-job model/worker is present.
10. **No test infrastructure found:** `package.json` has no `test` script and the repository scan found no test files. Runtime and permission claims lack executable repository tests in this checkout.
11. **Single-process live events and runtime coordination:** `bus.ts` fans out SSE events in process; runtime queues/sessions use global memory. This design does not establish multi-process coordination or durable work ownership.
12. **Single local owner:** `src/proxy.ts` and the README describe a local single-owner application without sign-in; loopback binding is an important security boundary.

## Install, run and test

### Documented commands

The README specifies Node.js **22.13 or newer** and pnpm. The repository pins `pnpm@11.21.0` in `package.json`.

```sh
pnpm install
cp .env.example .env
pnpm dev
```

The app is configured to listen on `127.0.0.1`; the README says to open `http://localhost:3000`. All example keys in `.env.example` are empty and optional; without `NEBIUS_API_KEY`, the model uses MOCK mode. The README contributing section suggests `pnpm exec tsc --noEmit` and `pnpm lint`. `package.json` defines `dev`, `build`, `start`, and `lint`; it defines no `test` script.

### Attempts in this audit

Environment observed before attempts: `node --version` returned `v23.10.0`; `pnpm --version` returned `zsh:2: command not found: pnpm`; `node_modules/` and `.next/` were absent.

| Command attempted | Exact result |
| --- | --- |
| `pnpm install` | Exit 127 — `zsh:1: command not found: pnpm` |
| `pnpm dev` | Exit 127 — `zsh:1: command not found: pnpm`; Next.js did not start. |
| `pnpm test` | Exit 127 — `zsh:1: command not found: pnpm`. |
| `npm test` (to check whether a test script exists) | Exit 1 — `npm error Missing script: "test"`; npm also reported it could not write a log under `/Users/anandvardhanchauhan/.npm/_logs`. |

**Outcome:** Installation and app execution could not be completed because pnpm is unavailable; dependencies were not installed. No test command is configured, and no tests were run. No source fixes were made.

## Ten riskiest gaps for the proposed build

1. **Durable task engine:** No task schema, dependency graph, persisted status, retries, idempotency or restart recovery.
2. **Central permission gate:** Existing category-based Mastra approvals are not a verified single gate across all agent and direct integration action paths.
3. **Chief of Staff planner:** No planner that turns goals into tasks, assigns agents, observes outcomes and replans.
4. **Agent factory:** No controlled creation/configuration pipeline that builds agents from work specifications and validates their capabilities/permissions.
5. **Rooms with loop prevention:** Current mention handoffs have a depth limit but no durable execution graph or general cycle/re-entry policy.
6. **Provenance memory:** Current Markdown notes record date but do not require what/source/why provenance or support provenance-aware retrieval.
7. **Skills system:** No versioned, permission-scoped reusable capability manifest, loader or lifecycle.
8. **Scheduler:** No durable schedules, triggers, worker, missed-run policy or job-level approval flow.
9. **Multi-provider model routing:** Live inference is hard-wired to Nebius; there is no provider adapter or routing/fallback policy.
10. **Three verified live integrations:** Tavily, Browserbase, Composio, Jev and MCP have live code paths, but credentials were not available here and README lists several live paths as unverified. No three integrations could be validated end-to-end during this audit.
