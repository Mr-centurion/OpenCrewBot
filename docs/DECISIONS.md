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
