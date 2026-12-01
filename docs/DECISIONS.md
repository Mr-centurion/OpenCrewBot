# Decisions

## 2026-12-01: Route Google's compatible endpoint through native Gemini support

- **Finding:** The configured OpenAI-compatible model parser reads `extra_content.google.thought_signature` into provider metadata keyed as `openaiCompatible`, while its request serializer looks for `providerOptions.google.thoughtSignature`. A strict fake endpoint confirmed the next request omitted the signature and was rejected with HTTP 400.
- **Decision:** When `OPENAI_COMPATIBLE_BASE_URL` is Google's Generative Language `/vNbeta/openai/` endpoint, resolve the configured model ID to Mastra's native `google/<model>` model. Mastra bundles its Google adapter, so no new package dependency is required; its native request/response mapping preserves signatures. Other endpoint URLs continue using the existing OpenAI-compatible config.
- **Credential:** Google native routing requires `GOOGLE_GENERATIVE_AI_API_KEY`; the OpenAI-compatible key is not substituted. The app reports Google as unavailable until this variable is configured and returns a targeted configuration error when model construction is attempted without it.
- **Error handling:** The Google-specific fetch wrapper buffers only non-2xx Google responses and redacts configured secrets before returning them to the SDK, preventing raw error bodies from reaching Mastra's error logger. Successful requests and streams pass through unchanged. App-visible errors keep their status and sanitized response body.
- **Verification:** Fake strict-provider tests cover signature round-tripping, missing-signature rejection and redaction, and unchanged generic OpenAI-compatible model construction. Live Google authentication and tool execution remain unverified.

## 2026-11-30: Keep goal work parallel and represent consolidation in the task graph

- **Decision:** Require exactly one final consolidation task in every planner result. If a model omits it, append one for the Chief; if it supplies one, normalize it as the final task and make its dependencies include every work task. This keeps the dependency edge explicit and visible in task history.
- **Parallelism check:** Treat a plan with at least three non-consolidation tasks where every pair is transitively ordered as suspiciously serial. Log a static warning and ask the planner for one revision emphasizing only real output dependencies. Reject the result if it remains fully serial. This is a structural heuristic; the model still determines whether an individual dependency is semantically necessary.
- **Execution:** Hold the consolidation task until all work tasks finish. On full success, replace its prompt with the available outputs and release it through the task engine. If work failed, cancel that dependent task and create the existing partial-deliverable task from successful outputs plus explicit missing-task notes.
- **Timeout:** Goal work with research, investigation, competitor, market-analysis, source-gathering, or deep-dive titles gets a 300,000 ms timeout; other tasks keep the 120,000 ms task-engine default.
- **Reason:** Independent work should occupy separate ready slots, and final synthesis must wait for all source work without losing the existing partial-output behavior.

## 2026-11-30: Give task turns complete context and suspend their deadline for approvals

- **Task prompts:** Persist each planned task's 2-4 sentence instructions and expected output format, together with the full goal text. Before invoking `runTurn`, include those fields, successful dependency outputs, and explicit directions to make assumptions instead of asking questions and to cite URLs when search supports factual claims.
- **Output acceptance:** Treat empty and question-only task replies as invalid. Retry once with a direct reminder while the task remains active; if the retry is still invalid, fail the task and write the reason to task history. Do not automatically repeat after an external or sensitive action; retain the existing fresh-approval rule.
- **Approval lifecycle:** When the existing Mastra approval event suspends a task turn, persist `awaiting-approval` and pause its active-time deadline. The existing conversation approval path resolves that state after approve or reject; Mastra's decline path remains responsible for preventing rejected tool execution. The goal approval endpoint lists pending tool calls and delegates decisions to that same path.
- **Worker behavior:** A task parked on approval continues to occupy a concurrency slot but no longer blocks the worker from running other independent tasks. A process restart cannot resume Mastra's suspended session, so an interrupted approval wait fails with a history entry and requires review rather than silently running or reusing an expired approval.
- **Research permissions:** Seeded Market Researcher and Competitor Analyst profiles use Controlled mode with only `web_search`, `read_page`, and `crawl_site` pre-approved, capped at eight actions per task run. Other tools still request approval; write and send tools are not added to the pre-approved list. Existing bots matching these seeded profile names receive only this permission-policy update.
- **Reason:** The task title-only prompt caused context-free responses, question-only replies were incorrectly successful, and tool approval consumed the ordinary task deadline without a task-visible status. Reusing `runTurn`, `respondToApproval`, and `executeGated` preserves the existing runtime, approval UX, and permission boundary.

## 2026-12-01: Preserve provider-valid results for rejected task tools

- **Mastra history:** The application persists the approval card separately and calls `Session.respondToToolApproval`. Mastra 1.76 resumes the suspended run and persists the declined tool invocation with its original tool-call ID and the supplied rejection reason; its message adapter turns this into the corresponding tool result for the next provider request. The app now supplies the explicit reason “The user rejected this action. It was not executed.” rather than relying on Mastra's generic default.
- **Validation:** A fake OpenAI-compatible provider test exercises an actual Mastra `AgentController` session, rejects an approval, and rejects any next request containing an unmatched tool call or tool result. It verifies the next request contains the matching result and the tool executor spy remains unused. A pending approval causes no follow-up provider call before the decision; cancelling the task aborts its session instead of resuming the call.
- **Task result/history:** A rejected approval is recorded as a task-history note and does not itself fail the task. If the model's final text does not mention it, the task result receives a factual note that the user rejected the requested action and it was not executed.
- **Provider diagnostics:** Include upstream response bodies in provider error text only after secret redaction, capped at 500 characters. This retains enough information to diagnose HTTP 400 errors without returning the configured API key.
- **Reason:** OpenAI-compatible APIs require a result paired to every assistant tool call. Mastra owns the suspended run and correctly constructs the result when given the original ID and decline context; keeping the existing session path avoids rewriting its conversation state.

## 2026-11-28: Select OpenAI-compatible endpoint defaults explicitly

- **Decision:** When an OpenAI-compatible endpoint is configured and Nebius is not, choose the endpoint for new bots, file-backed seeded agents, and legacy bots whose saved provider is unavailable. Keep each legacy bot's original stored configuration intact and attach a visible per-message routing notice.
- **Model IDs:** Read primary and ordered fallback IDs from `OPENAI_COMPATIBLE_MODEL` and `OPENAI_COMPATIBLE_FALLBACK_MODEL`; the documented defaults target the configured Gemini-compatible endpoint and can be replaced for Ollama or another endpoint. Strip a leading `models/` prefix before requests and usage attribution.
- **Retries:** Give each OpenAI-compatible candidate two SDK retries for transient 429/503 failures before advancing to the next configured candidate. Preserve Mastra's model list so streaming and tool calls keep the same runtime path.
- **Errors and secrets:** Format chat/task/planner provider errors with upstream HTTP status and sanitized message. Redact the configured endpoint key and common credential forms before error text is persisted or returned.
- **Picker:** Merge configured primary/fallback IDs into the model catalog and allow direct IDs because many compatible servers expose incomplete or nonstandard `/models` results.
- **Reason:** The saved Nebius IDs caused `Not Found` failures when users configured only an OpenAI-compatible endpoint. An explicit visible route and endpoint-specific defaults keep old records usable while making the selected provider clear.

## 2026-11-26: Extend the existing OpenCrewBot architecture

- **Decision:** Build OpenCrewBot 2.0 by extending the current application; do not replace it with a new implementation.
- **Reason:** The project already has a Next.js app, Mastra `AgentController` runtime, persisted conversations, connector/tool construction, and Markdown memory. Keeping these as the starting point honors the project brief and preserves existing behavior and attribution.
- **Evidence reviewed:** `src/lib/server/runtime.ts`, `src/lib/server/tools.ts`, `src/lib/server/db.ts`, `src/lib/server/memory-files.ts`, `package.json`, and `LICENSE`.
- **Constraint:** Any future replacement of a component must identify the component and explain the reason here before implementation.

## 2026-11-26: Treat the 2.0 rules as target requirements, not current capabilities

- **Decision:** Document requested 2.0 requirements separately from verified behavior. Do not imply a central permission gate, durable task model, provider-agnostic model interface, or provenance-complete memory already exists.
- **Reason:** The initial source audit shows existing Mastra permission categories and a `toolCategory` resolver, an in-memory runtime coordinator, a Nebius-specific live model path, and date-stamped memory notes. Those are useful foundations but do not establish all of the new requirements.
- **Follow-up:** Track design questions in `docs/OPEN_QUESTIONS.md` and update `docs/LIVE_VS_MOCK.md` as behavior changes.

## 2026-11-26: Make permissions metadata-driven and fail closed

- **Decision:** Keep Mastra's existing approval controls as the approval UI, but make `src/lib/server/permissions.ts` the authoritative decision and execution boundary. Register tools with explicit category, sensitive, and external metadata; unknown tools and non-allowlisted full-access tools are denied.
- **Reason:** The old name heuristic could classify an unknown action as safe. A single wrapper can enforce policy and persist redacted audit outcomes while preserving the existing approval route and buttons.
- **Migration:** Old bot rows normalize to `permissionLevel: "ask-first"`; legacy `approval: "full"` does not silently grant the broader new policy. Audit records are append-only in SQLite.
- **Constraint:** Controlled policy defaults to an empty explicit allowlist and three actions per run unless configured. The current runtime does not yet provide durable per-run action counters; controlled actions therefore require approval until the task engine supplies that count.

## 2026-11-26: Route model selection through provider adapters

- **Decision:** Add `ModelProvider` adapters for Nebius Token Factory and an OpenAI-compatible chat endpoint. Keep legacy bot model IDs by normalizing missing provider IDs to `nebius`; preserve scripted MOCK mode when no live endpoint is configured.
- **Fallback:** Use Mastra's native ordered model fallback configuration so stream parts, tool calls, and provider errors retain the existing runtime path. Give each candidate a stable provider/model ID for usage attribution.
- **Usage:** Persist one SQLite usage row per model usage event. Cost is an estimate from known catalog prices; when price is missing or model attribution is unavailable, store `NULL` and label cost unknown.
- **Reason:** This removes provider construction from `buildRuntime` while keeping model routing compatible with the existing AgentController.
- **Scope note:** `db.ts`, `BotForms.tsx`, and `Message.tsx` are included because the requested SQLite usage record, per-bot provider selection, and visible estimate label cannot be completed through the planned file list alone.
- **Constraint:** Live Nebius/OpenAI-compatible endpoint calls were not verified in this session. When Mastra does not expose a fallback model ID in usage metadata, the record explicitly uses an unknown identity rather than assuming the primary answered.

## 2026-11-26: Keep memory file-backed and add provenance without rewriting legacy notes

- **Decision:** Preserve `data/workspaces/<botId>/MEMORY.md` as the default agent memory. Add independent Markdown files for room, project, user-preference, and decision scopes. Format new entries with date, author, fact, reason, and task id; leave existing Markdown lines untouched.
- **Decision:** Redact secrets from all new provenance fields and from complete Markdown writes, require a reason for agent additions, and route the memory tools through the existing `executeGated` wrapper.
- **Prompt behavior:** Read files afresh whenever `systemPrompt` is built. Include the agent file plus global user-preference and decision files; room and project files are readable/writable by explicit scope because the current prompt builder has no room/project context to infer safely.
- **Reason:** Plain files preserve user editability and survive process restarts without a separate memory database or cache invalidation protocol.
- **Constraint:** The existing editor remains focused on the per-agent file. Scope selection is available through the memory API and tools; room/project context is not automatically injected into prompts until runtime provides those identifiers.

## 2026-11-27: Durable tasks delegate to runTurn and retain its per-chat chain

- **Decision:** Persist workforce tasks and task-event history in SQLite. The task worker selects dependency-ready tasks up to a configurable process-local concurrency cap, and each executor delegates the assigned bot's work to the existing `runTurn` path so Mastra sessions and tool permissions remain authoritative.
- **Per-chat chain conflict:** `runTurn` serializes by `${conversationId}|${botId}` in `state.chains`. Therefore, two otherwise independent tasks assigned to the same bot in the same conversation cannot overlap; they will queue behind that existing guard. Tasks with distinct conversation/agent keys can overlap up to the worker cap. Keep this chain as the requested safety guard rather than weakening existing chat behavior.
- **Cancellation and retries:** Persist cancellation requests and check them at the permission-gate boundary before any tool executor runs. Retry only classified retryable failures, with bounded backoff; once a gated external or sensitive action has started, require fresh approval before another attempt because its side effect may already have happened.
- **Recovery:** Treat a task found `running` after restart as interrupted, record an event, and requeue only when its retry budget remains and no unsafe action was recorded. Otherwise fail it with an interruption reason.
- **Reason:** This adds durable workforce execution around the current conversational runtime without replacing chat serialization or duplicating its tool/approval pipeline.

## 2026-11-28: Chief of Staff plans use the durable task engine

- **Decision:** Store goal metadata in the existing SQLite `settings` table and represent every plan step, including the final deliverable, with existing durable task records. Use `TaskEngine` graph validation, transitions, history, worker, and `runTurn` executor rather than creating a second queue.
- **Planning model:** Call the selected Chief bot's existing provider/model through a tools-free Mastra `Agent`. Retry malformed JSON once; validate agent IDs and pass dependency edges to `TaskEngine.create` for missing-edge and cycle validation.
- **Approval and consolidation:** Store planned work as pending approval. Approve all initial tasks before starting the worker. After task records settle, create a final Chief task containing only successful outputs and explicit missing-task/error details; its prompt prohibits inventing unavailable material. When a prerequisite fails, cancel its now-unrunnable blocked dependents so the goal can produce a partial result.
- **Chief selection constraint:** There is no Chief role setting yet. This module selects a bot titled `Planning`, otherwise named `Chief of Staff`, otherwise the first bot. This is a compatibility default, not a user-configurable assignment.
- **Instruction changes:** Record each new instruction in goal metadata, cancel unfinished tasks, append replacement tasks in pending approval, and clear the prior deliverable pointer so a new consolidated output can be created after approval.
- **Reason:** This keeps goal planning an orchestration layer over the task engine while retaining provider selection, permission-gated `runTurn`, and SQLite task persistence.

## 2026-11-28: Load skills and seeded agent profiles from files

- **Decision:** Store reusable skill instructions as Markdown under `skills/` and seeded agent definitions as JSON under `agents/`. Load missing profile bots at startup by name, without overwriting existing bots; this keeps Scout, Quill, and Atlas intact and allows adding a profile without a source-code edit.
- **Skill safety:** Use frontmatter tool IDs only as prerequisites when choosing skill text. Match task keywords at prompt-build time, pass the actual tool IDs already supplied to the agent, and omit a skill if any required tool is unavailable. Skill text does not create tools, modify policy, or bypass `gateToolset`/`wrapTool`.
- **Runtime context:** Pass the current message in Mastra `RequestContext` so task-keyword selection can vary per turn without storing mutable task text on a shared bot runtime.
- **Planner diagnostics:** Include the last raw model response in the invalid-JSON error after one retry, for debugging the returned plan format.
- **Smoke check:** `scripts/smoke-goal.ts` reads the running app's active mock/live status, posts the requested goal, prints the returned plan/errors, and never approves it.
- **Reason:** Editable files keep skills and agent personas/configuration extensible while reusing current bot persistence, provider routing, and the central permission gate.
