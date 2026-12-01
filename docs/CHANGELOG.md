# Changelog

## 2026-12-01

- Google Generative Language OpenAI-compatible URLs now route through Mastra's native Google model adapter, which round-trips Gemini 3 thought signatures for tool calls. Other OpenAI-compatible endpoints retain the existing adapter.
- Added `GOOGLE_GENERATIVE_AI_API_KEY` as the required key for native Google routing, exposed its configured state in Settings, and sanitized Google HTTP error bodies before the SDK logger can emit them. Error formatting redacts both Google and OpenAI-compatible keys.
- Added strict fake-provider coverage for signed tool-call follow-ups, generic endpoint compatibility, missing-signature errors, and key redaction. No live Google request was made.

## 2026-11-30

- Improved Chief Planner instructions and validation to keep independent work parallel, ask once for a revised plan when three or more work tasks form a fully serial chain, and ensure a final consolidation task depends on every work task.
- Released consolidation only after successful prerequisite outputs are available; retained partial deliverables when work fails. Goal research tasks now default to a 300,000 ms timeout.
- Added fake-model tests for independent plans, serial-plan replanning, consolidation dependencies, and research timeouts.
- Planner tasks now require 2-4 subject-specific instruction sentences and an expected output format; durable tasks persist those fields and the full goal context.
- Task turns include completed dependency outputs and guidance to proceed with reasonable assumptions and cite sources used in search. Empty or question-only results retry once, then fail with a task-history reason; automatic retry remains blocked after unsafe actions.
- Added persisted `awaiting-approval` task status, task/goal pending-approval API, and approval-time deadline pausing through the existing Mastra response path. The worker can continue independent tasks while an approval is pending.
- Seeded Market Researcher and Competitor Analyst agents now pre-approve only search/read tools for up to eight actions per task run; write and send tools still require approval. Research tasks use a five-minute default timeout.

## 2026-11-30

- Added a minimal Goals view reachable from the sidebar, backed by the existing goal and task APIs. It creates and approves plans, cancels unfinished tasks, polls running plans, displays expandable outputs/errors and task history, accepts mid-run instructions, and shows the final or partial deliverable with the active LIVE/MOCK label.
- Added client API wrappers for goal creation, retrieval, approval, instructions, task retrieval, and cancellation, with a focused dependency-label test.

## 2026-12-01

- Rejected tool approvals now resume Mastra with an explicit “not executed” reason so the next provider request contains a matching result for the original tool-call ID. Pending approvals do not trigger another model request, and task cancellation aborts rather than resuming the call.
- Task history records rejected actions; a task can complete with its remaining work and reports the rejection when the model output does not. Added a strict fake-provider session test, task rejection/cancellation tests, and a test that provider HTTP 400 errors include redacted response text truncated to 500 characters.

## 2026-11-28

- Made OpenAI-compatible endpoint defaults configurable with `OPENAI_COMPATIBLE_MODEL` and `OPENAI_COMPATIBLE_FALLBACK_MODEL`; new bots and seeded profiles use that provider when it is the only configured live provider.
- Legacy bots now visibly report when runtime routing moves them to the configured endpoint. The model picker includes configured model IDs and accepts custom IDs, normalizing a leading `models/` prefix.
- Enabled two retries for OpenAI-compatible model candidates before ordered fallback, surfaced upstream HTTP status and redacted error text in chat/planner failures, and added injected-fetch retry/fallback tests.
- Added app model-default metadata so new bot forms select the endpoint's configured model.

## 2026-11-28

- Fixed the MOCK model's `memory_add` call to include the required provenance reason; memory tool chips now show success only after completion and display failures with their error details.
- Added tests for a MOCK memory save writing provenance and for failed memory saves being presented as failures.

## 2026-11-28

- Added eight Markdown skills with tool prerequisites and task-keyword selection, injected into each turn's system prompt only when the bot already has every required tool.
- Added eight file-backed seeded agent profiles and idempotent startup seeding that preserves existing bots, including Atlas.
- Added a LIVE/MOCK-aware goal smoke script that does not approve its plan, and included raw planner response text in invalid-JSON errors after one retry.

## 2026-11-28

- Added the Chief of Staff planning API under `/api/goals`, with durable goal metadata, validated task dependencies, plan approval, instruction revisions, and partial deliverable tasks using the existing worker.
- Added tests for agent validation, cycle rejection, pending-approval persistence, approval, partial output, and mid-run instruction changes. Test planner generation is deterministic MOCK behavior injected only by tests.

## 2026-11-26

- Added project guidance for extending OpenCrewBot into 2.0 while preserving the existing architecture, MIT license, and attribution.
- Recorded audited repository facts and current LIVE/MOCK behavior; documented permission-gate, task-persistence, provider, and memory provenance gaps as follow-up work.
- No application code or runtime behavior changed in this entry.
# 2026-11-26
- Added Vitest and `npm test`; added a focused central permission gate with explicit tool metadata, safe ask-first bot defaults, SQLite permission audit records, and redaction.
- Routed built-in tool and connector tool execution through the permission gate while preserving Mastra approval responses.
- Added permission policy tests covering denial, approval, limits, allowlists, unknown tools, audit writes, and secret redaction.
- Added provider-neutral model selection for Nebius and OpenAI-compatible endpoints, per-bot provider/fallback configuration, native ordered model fallback, and SQLite per-call usage estimates with explicit unknown pricing.
- Kept no-key behavior on the scripted MOCK model and documented endpoint environment variables and current live-verification limits.
- Added provenance-formatted Markdown memory entries with required reasons, field redaction, and agent, room, project, user-preference, and decision scopes while preserving the existing per-agent MEMORY.md path and legacy lines.
- Added fresh scoped memory reads for prompts, the API, and agent memory tools; gated agent memory tool calls through `executeGated`; added persistent-store, redaction, scope, and provenance tests.
- Added a SQLite-backed task repository, legal task-state transitions, dependency graph validation, append-only status history, a bounded worker with retries/timeouts/cancellation, task API routes, and restart recovery. Task turns continue through `runTurn` and its per-chat chain; task action counts flow into `executeGated`.
