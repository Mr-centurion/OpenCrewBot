# OpenCrewBot 2.0 Extension Plan

**Scope:** Planning only. No application code is changed by this document. The plan is based on `docs/FEATURE_AUDIT.md` and the current files and symbols named below. “Replace” means a focused implementation seam, not a rewrite of the application.

## Proposed build order

The order prioritizes safety and persistence before autonomous work. Each numbered item is scoped as one focused implementation session with a testable result. Do not start sessions blocked by the decisions in [Decisions needed](#decisions-needed).

| Order | Module | Why here | Single-session result |
| --- | --- | --- | --- |
| 1 | Approvals/Permissions | Agent actions and integrations need one policy path before adding more capabilities. | Centralize agent-tool authorization and approval dispatch; prove a denied action never invokes its executor. |
| 2 | Multi-Model Router | The agent factory and task workers need a provider-neutral model call. | Add one model adapter interface, preserve Nebius and MOCK behavior, and route current calls through it. |
| 3 | Persistent Memory | Planner and workers need traceable user-editable memory. This can be implemented independently before task orchestration. | Add provenance fields/lines and a safe read/write path that preserves existing Markdown. |
| 4 | Task Execution Engine | This is the persistence foundation for room work, the Chief, and schedules. | Add a minimal durable task record and dependency-aware state transitions; keep existing chat turn serialization. |
| 5 | Integrations | Existing live connectors must pass through the permission path and report actual live/unavailable state. | Register the agreed first three integrations with the gate, status reporting, and denied-action tests. |
| 6 | Skills & Tools | Skills package reusable capabilities over the now-governed tool/integration layer. | Add a registry/manifest for existing built-ins and enforce each skill's declared permission requirements. |
| 7 | Agent Factory | Agents must be created from validated model/tool/skill configurations. | Add a factory service that produces the existing `Bot` configuration shape and persists through current CRUD. |
| 8 | Multi-Agent Rooms | Rooms need durable assignments and stronger loop protection on top of tasks and factory output. | Extend one room message into durable responder tasks with ancestry/visited tracking and bounded handoffs. |
| 9 | Chief of Staff | The planner depends on task execution, agents, rooms, memory and the permission gate. | Turn one user goal into a persisted, reviewable plan; begin execution only after the agreed approval step. |
| 10 | Scheduler | Scheduled work should enqueue normal tasks and reuse the same gate; it must not create a parallel execution path. | Add one persisted schedule type that enqueues a task through the engine and records its last/next run. |

### Dependency sketch

```text
Approvals/Permissions ──┬── Integrations ── Skills & Tools ── Agent Factory ──┐
                        ├── Task Execution Engine ────────────────────────────┤
                        ├── Persistent Memory ────────────────────────────────┤
                        └── Multi-Model Router ───────────────────────────────┤
                                                                              ├── Multi-Agent Rooms ── Chief of Staff
                                                                              └── Scheduler (through Task Execution Engine)
```

The plan deliberately leaves current DM chat and `runTurn` serialization in place. The durable task queue becomes the authority for workforce jobs; the existing queue continues to serialize live chat turns unless an implementation session proves a smaller safe replacement is needed.

## Module map

### 1. Chief of Staff

- **Already exists:** Seeded Atlas has a planning persona/instructions (`src/lib/server/service.ts`, `seed`); room routing can select several configured bots (`src/lib/server/rooms.ts`, `decideResponders`/`runRoom`). There is no planner or durable goal decomposition.
- **Extend:** Add a planner that accepts a user goal, creates a reviewable plan, assigns validated agents, records dependencies in the task engine, and observes task outcomes. Keep Atlas as an ordinary bot unless a separate Chief identity is chosen.
- **Replace:** Replace Atlas's free-form instruction as the only planning mechanism for workforce goals; do not replace general chat or the current room feature.
- **Exact planned files:** New `src/lib/server/planner.ts`; extend `src/lib/server/service.ts`, `src/lib/shared/types.ts`, a new `src/app/api/tasks/route.ts` (or the approved work endpoint), `src/components/ChatView.tsx` for goal submission/plan approval, and `src/components/Message.tsx` for plan/task status. Add focused planner tests under the agreed test convention.
- **Session boundary:** One goal-to-plan flow that persists tasks in `pending-approval` state. Execution and replanning remain the task engine's responsibility.
- **Depends on:** Task Execution Engine, Agent Factory, Multi-Agent Rooms, Persistent Memory and Approvals/Permissions.

### 2. Agent Factory

- **Already exists:** `Bot` configuration in `src/lib/shared/types.ts`; user-driven `createBot`/`updateBot` in `src/lib/server/service.ts`; form UI in `src/components/BotForms.tsx`; runtime construction in `src/lib/server/runtime.ts`, `buildRuntime`.
- **Extend:** Add a server-side factory that takes a constrained role/capability specification, validates model, tools, skills and permissions, then persists through existing bot service methods. Keep the current edit form and CRUD available.
- **Replace:** Replace direct construction of generated agents from unchecked planner output. Do not replace `Bot`, `createBot`, or `buildRuntime` wholesale; have the factory produce the existing `Bot` shape initially.
- **Exact planned files:** New `src/lib/server/agent-factory.ts`; extend `src/lib/shared/types.ts`, `src/lib/server/service.ts`, `src/lib/server/runtime.ts`, `src/components/BotForms.tsx`; add a focused factory test.
- **Session boundary:** Factory accepts one validated specification and creates one bot configuration; no autonomous tool use or task assignment in this session.
- **Depends on:** Multi-Model Router, Skills & Tools, Approvals/Permissions.

### 3. Multi-Agent Rooms

- **Already exists:** `Room`/`RoomResponder` in `src/lib/shared/types.ts`; CRUD in `src/lib/server/service.ts`; routing, catch-up context and sequential execution in `src/lib/server/rooms.ts`; room UI in `src/components/RoomForms.tsx`, `src/components/Inspector.tsx`, and `src/components/ChatView.tsx`.
- **Extend:** Persist responder work as tasks; include task ancestry, visited agents, depth/budget and cancellation state; show task ownership/progress in the room chat and inspector.
- **Replace:** Replace `runRoom`'s process-local `queue` as the authority for multi-agent workforce execution with durable task-engine records. Preserve `decideResponders`, `roomPrompt`, message history and ordinary chat behavior where they remain suitable.
- **Exact planned files:** Extend `src/lib/server/rooms.ts`, `src/lib/server/runtime.ts`, `src/lib/shared/types.ts`, `src/components/ChatView.tsx`, `src/components/Message.tsx`, `src/components/RoomForms.tsx`, and `src/lib/client/store.ts`; add focused room orchestration tests.
- **Session boundary:** One room-message-to-task-graph path with explicit duplicate/cycle prevention and a deterministic maximum depth; no new room redesign.
- **Depends on:** Task Execution Engine, Agent Factory, Approvals/Permissions.

### 4. Task Execution Engine

- **Already exists:** Per-bot/per-conversation in-memory serialization in `src/lib/server/runtime.ts`, `runTurn`; process-local room responder queue in `src/lib/server/rooms.ts`, `runRoom`; SQLite schema and repository functions in `src/lib/server/db.ts`; stop and interrupted-message handling in `runtime.ts` and `src/lib/server/service.ts`, `sweepInterrupted`.
- **Extend:** Add durable task identity, assigned agent, dependencies, status, created/updated/started/finished timestamps, output, error and approval state. Implement legal state transitions, dependency readiness, retry count/backoff policy, cancellation, restart recovery, and a worker that delegates a task to the existing `runTurn`/Mastra session path.
- **Replace:** Replace neither all of `runTurn` nor message persistence. Replace only reliance on in-memory `state.chains`/room queues for durable workforce work; retain the chain as a per-chat concurrency guard.
- **Exact planned files:** Extend `src/lib/shared/types.ts`, `src/lib/server/db.ts` (schema version/migrations and task repository), `src/lib/server/config.ts` only if a separate store is selected, and `src/lib/server/runtime.ts` for worker invocation; add `src/lib/server/tasks.ts`, a task API route under `src/app/api/tasks/`, and focused persistence/transition tests.
- **Session boundary:** One SQLite-backed task store plus a single-process worker loop for queued/dependency-ready tasks, with restart recovery and deterministic retry semantics. Distributed workers and multi-host locking are out of scope for this slice.
- **Depends on:** Approvals/Permissions. It will call existing bot runtime; Agent Factory is a later producer of task-ready agents.

### 5. Persistent Memory

- **Already exists:** Plain Markdown path/read/write/redaction/prompt loading in `src/lib/server/memory-files.ts`; memory tools in `src/lib/server/tools.ts`; memory API in `src/app/api/bots/[id]/memory/route.ts`; editor in `src/components/BotForms.tsx`, `MemoryEditor`; prompt insertion in `src/lib/server/prompt.ts`, `systemPrompt`.
- **Extend:** Define a human-readable provenance format for what, when, why and source/author; preserve manually edited files; validate and redact provenance fields on tool and API writes; add migration-safe parsing and tests.
- **Replace:** Replace `appendMemory`'s date-only line format and unstructured tool input. Keep Markdown as the source of truth and keep the editor/API.
- **Exact planned files:** Extend `src/lib/server/memory-files.ts`, `src/lib/server/tools.ts`, `src/lib/server/prompt.ts`, `src/app/api/bots/[id]/memory/route.ts`, `src/components/BotForms.tsx`, and `src/lib/shared/types.ts` only if a shared provenance type is needed; add focused memory format/migration tests.
- **Session boundary:** Specify and implement one append/edit provenance format with backwards-compatible display of existing lines. Retrieval/ranking is out of scope.
- **Depends on:** No code dependency on other modules; complete before Chief of Staff so plans can use trustworthy notes.

### 6. Skills & Tools

- **Already exists:** Hard-coded built-in tool assembly in `src/lib/server/tools.ts`, `buildTools`; Composio/MCP loading in `src/lib/server/connectors.ts`, `buildConnectorTools`; Code Mode in `buildTools`; runtime registration in `src/lib/server/runtime.ts`, `buildRuntime`.
- **Extend:** Add a typed, versioned skill manifest/registry describing tool bindings, input schema, live/mock state and permission requirements. Load only trusted, locally bundled skills in the first slice; route invocation through the central permission gate.
- **Replace:** Replace ad hoc tool-map assembly in `buildTools`/`buildConnectorTools` with registry-backed registration over time. Do not add arbitrary downloaded executable skill code in the first session.
- **Exact planned files:** New `src/lib/server/skills.ts` and `src/lib/server/skill-types.ts`; extend `src/lib/server/tools.ts`, `src/lib/server/connectors.ts`, `src/lib/server/runtime.ts`, `src/lib/shared/types.ts`; add a focused registry/permission test.
- **Session boundary:** Register the current built-ins as manifests and prove a denied skill invocation cannot reach its executor. User-installable third-party skills are out of scope.
- **Depends on:** Approvals/Permissions and Integrations.

### 7. Approvals/Permissions

- **Already exists:** `toolCategory` in `src/lib/server/tools.ts`; Mastra policies in `src/lib/server/runtime.ts`, `sessionFor`; approval event handling in `TurnFolder.handle`; `respondToApproval`; API route `src/app/api/conversations/[id]/approval/route.ts`; approval UI in `src/components/Message.tsx`.
- **Extend:** Introduce one explicit action request/policy decision/execute boundary for built-in tools, Composio, MCP, browser actions and task execution. Make policy metadata explicit rather than inferred only from tool names. Persist approval owner, task/action ID, decision, timestamp and outcome; test that deny prevents executor invocation.
- **Replace:** Replace heuristic classification in `toolCategory` as the authoritative policy with explicit per-action metadata and the central gate. Keep Mastra approval UX/runtime integration where possible, but make the app's decision service authoritative.
- **Exact planned files:** New `src/lib/server/permissions.ts` and (if persisted decisions are approved) permission repository functions in `src/lib/server/db.ts`; extend `src/lib/server/tools.ts`, `src/lib/server/connectors.ts`, `src/lib/server/runtime.ts`, `src/lib/shared/types.ts`, `src/app/api/conversations/[id]/approval/route.ts`, and `src/components/Message.tsx`; add a deny-does-not-execute test plus category coverage tests.
- **Session boundary:** One central evaluator and executor wrapper for agent-invoked actions; direct user-originated connection-management routes must be included or explicitly defined as already user-authorized. Do not weaken the existing loopback/request guard.
- **Depends on:** No new feature dependency; do this first. Task, skills and integrations depend on it.

### 8. Integrations

- **Already exists:** Live/key-gated Nebius, Tavily, Browserbase, TypeSafe Jev, Composio and user-configured MCP paths in `src/lib/server/{config,models,tools,browserbase,jev,composio,mcp-servers,connectors}.ts`; status model in `src/lib/shared/types.ts`, `AppStatus`; connection UI/routes in `src/components/ConnectionsPanel.tsx` and `src/app/api/connections/`.
- **Extend:** Define a shared integration registry/status contract (`LIVE`, `MOCK`, `UNAVAILABLE`, `ERROR`), route all agent actions through the gate, and add contract tests. Keep the current providers and secret sources; improve error reporting without logging tokens.
- **Replace:** Replace scattered credential checks/status messaging with registry-reported capability state. Do not replace provider SDKs or pretend unavailable services are mocked.
- **Exact planned files:** New `src/lib/server/integrations.ts`; extend `src/lib/server/config.ts`, `src/lib/server/tools.ts`, `src/lib/server/connectors.ts`, `src/lib/server/models.ts`, `src/lib/server/browserbase.ts`, `src/lib/server/jev.ts`, `src/lib/server/composio.ts`, `src/lib/server/mcp-servers.ts`, `src/lib/shared/types.ts`, `src/components/ConnectionsPanel.tsx`, `src/components/SettingsPanel.tsx`, `.env.example`, and `docs/LIVE_VS_MOCK.md`; add provider contract tests.
- **Session boundary:** The initial session should standardize the three integrations you select as the first live-validation targets. Leave the other existing adapters wired but label them accurately until their own validation session.
- **Depends on:** Approvals/Permissions. Skills & Tools consumes the registry.

### 9. Scheduler

- **Already exists:** No scheduling implementation found. `src/lib/server/service.ts` has boot/seed work; `src/lib/server/runtime.ts` exposes turn execution, but neither is a recurring job system.
- **Extend:** Add persisted schedule records, due-time evaluation, job history and task enqueueing. Scheduled work must create ordinary tasks and reuse the same task worker and permission gate.
- **Replace:** No existing scheduler to replace. Do not use an unpersisted `setInterval` as the durable schedule source.
- **Exact planned files:** New `src/lib/server/scheduler.ts`; extend `src/lib/server/db.ts`, `src/lib/shared/types.ts`, `src/lib/server/service.ts` for startup lifecycle, add routes under `src/app/api/schedules/`, and add a schedule settings surface in `src/components/SettingsPanel.tsx`; add tests for due-time and duplicate-run behavior.
- **Session boundary:** One persisted interval schedule that enqueues a task exactly once per due window in a single-process deployment. Timezone/cron support is not included until decided.
- **Depends on:** Task Execution Engine, Approvals/Permissions.

### 10. Multi-Model Router

- **Already exists:** Model metadata/catalog and static fallback in `src/lib/server/models.ts`, `listModels`, `fetchLive`; `ModelOption` in `src/lib/shared/types.ts`; model picker UI in `src/components/ModelPicker.tsx`; scripted fallback in `src/lib/server/mock-model.ts`; actual provider prefix in `src/lib/server/runtime.ts`, `buildRuntime`.
- **Extend:** Add a provider-neutral model configuration/adapter contract that preserves streaming, tool calls, usage/cost, capability metadata and the MOCK model. Add provider capability validation and explicit fallback/error behavior.
- **Replace:** Replace the hard-coded `nebius/${holder.bot.model}` construction and Nebius-only live catalog coupling as the runtime selection mechanism. Keep Nebius as the first adapter and retain the existing picker where possible.
- **Exact planned files:** New `src/lib/server/model-provider.ts` (adapter contract); extend `src/lib/server/runtime.ts`, `src/lib/server/models.ts`, `src/lib/server/config.ts`, `src/lib/server/mock-model.ts`, `src/lib/shared/types.ts`, `src/components/ModelPicker.tsx`, `.env.example`, and `docs/LIVE_VS_MOCK.md`; add adapter contract/mock tests.
- **Session boundary:** Route current Nebius live calls and MOCK through one interface without adding a second provider until the contract is tested. A follow-up provider must be selected explicitly.
- **Depends on:** None technically; do before Agent Factory and task-worker model selection.

## Decisions needed

Resolve these before the corresponding session; no implementation choice is assumed in this plan.

1. **Permission boundary:** Should the central gate cover user-initiated Composio OAuth, MCP add/remove/test, and model/integration setup as well as agent-invoked actions? Recommended: yes for outbound actions; distinguish explicit user actions from agent actions in policy context.
2. **Test runner:** Which test runner should be introduced? The audit found no test script or test files. The first gate session needs a deterministic way to assert that denied executors are never called.
3. **Task scheduling/retries:** What is the retry limit/backoff and which failures are retryable? Should approval-waiting tasks block dependents or fail them? Recommended initial policy: configurable small retry cap; dependents stay blocked while a prerequisite is waiting/failed.
4. **Chief identity:** Should the Chief of Staff be a reserved system role, a seeded bot like Atlas, or a user-created agent using a planner capability? Recommended: keep Atlas as a normal bot and add a distinct orchestrator role so existing user configuration is preserved.
5. **Agent Factory authority:** May the factory choose tools/connections, or may it only select from an allowlisted catalog that a person approves? Recommended: factory can propose capabilities but cannot grant connections or Full access without explicit approval.
6. **Room loop policy:** What should the hard limits be for handoff depth, total responders, total tool calls and total model cost? Current depth limit is two; do not raise it by default.
7. **Memory provenance format:** What counts as source and reason for manually edited notes and agent-written notes? Recommended: retain free-editable Markdown with a stable provenance footer/line and accept legacy lines without rewriting them.
8. **Skills trust model:** Should skills be bundled-only initially, or can users install local manifests? Recommended: bundled-only first; no downloaded executable code.
9. **Scheduler process model:** Is a single always-running local app process sufficient, and which timezone/recurrence syntax is required? Recommended: persist interval schedules first; add cron/timezone semantics after agreement.
10. **Providers and first live integrations:** Which second model provider should validate the router, and which three live integrations are the initial acceptance targets? Candidate integrations already have live code paths for Tavily, Browserbase, Composio, Jev and MCP, but the audit could not verify credentials or end-to-end behavior.
11. **Task approvals vs tool approvals:** Should a person approve the whole task plan, each external action, or both? Recommended: approve the plan before execution and retain per-action gate decisions for consequential external actions.

## Session discipline

- **Proposed test files:** `src/lib/server/permissions.test.ts`, `model-provider.test.ts`, `memory-files.test.ts`, `tasks.test.ts`, `integrations.test.ts`, `skills.test.ts`, `agent-factory.test.ts`, `rooms.test.ts`, `planner.test.ts`, and `scheduler.test.ts` (all under `src/lib/server/`). These are new files; confirm the test-runner decision before creating them.
- Keep each session within the files listed for that module; update `docs/DECISIONS.md` before changing architecture and `docs/CHANGELOG.md` after the session.
- Add tests with each feature using the runner selected in the test-runner decision. Do not mark an integration LIVE based only on a configured key; record the exact end-to-end validation.
- Preserve the MIT `LICENSE`, Studio1 attribution, existing Next.js generated guidance in `AGENTS.md`, and the app's local-only security boundary.
