<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# AGENTS.md

## Project

Extend the MIT-licensed OpenCrewBot into **OpenCrewBot 2.0**, an autonomous multi-agent workforce. This is an extension of the existing code, never a rewrite. Preserve the original architecture, `LICENSE`, and attribution.

## Non-negotiable rules

1. Never rebuild from scratch. Read the existing code first, then extend or replace specific components and record the reason in `docs/DECISIONS.md`.
2. No hard-coded demos. Every demo output must come from the running system.
3. Label behavior honestly as **LIVE** or **MOCK** in code, UI, and `docs/LIVE_VS_MOCK.md`. Never present a mocked integration as live.
4. Route every tool and external action through one central permission gate. Do not call tools directly. A rejected action must never execute; add a test that proves this for each permission-gate feature.
5. Read secrets only from environment variables or `.env` (which must remain gitignored). Never put secrets in source, logs, or memory files. Keep `.env.example` current and free of real secrets.
6. Store memory as plain, user-editable Markdown with provenance lines recording what, when, and why.
7. Keep the model interface provider-agnostic and provide a working mock mode. Do not hard-code one LLM provider into the architecture.
8. Every task must have an id, agent, dependencies, status, timestamps, output, error, and approval flag. Persist task state so work survives restart.

## Working style

- Work on one module per session. Keep changes small and commits focused.
- Before changing code, state what will change and why.
- Add a test with each feature. Do not claim something works unless you ran it; report the command and result.
- If something is unclear, ask or record it in `docs/OPEN_QUESTIONS.md`; do not guess.
- Keep `docs/CHANGELOG.md` up to date.

## Repo facts (audited)

- **Stack:** Next.js 16.4, React 19.3, TypeScript 5, Mastra `AgentController`; pnpm 11.21.0 (`package.json`).
- **Run command:** `pnpm dev` (binds to `127.0.0.1`).
- **Test command:** None is configured in `package.json`, and no test files were found during the initial audit. `pnpm lint` and `pnpm build` are available; add focused tests as test infrastructure is introduced.
- **Memory location:** `data/workspaces/<botId>/MEMORY.md` by default, configurable with `OPENCREWBOT_DATA_DIR`.

## Existing framework guidance

Before changing Next.js code, follow the generated Next.js agent rules at the top of this file and consult the installed version's documentation.
