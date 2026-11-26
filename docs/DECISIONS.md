# Decisions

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
