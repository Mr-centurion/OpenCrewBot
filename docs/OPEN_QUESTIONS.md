# Open questions

These questions are intentionally unresolved. Decide them before implementing the affected behavior.

1. **Central permission gate:** Should the app own a single wrapper/service that every built-in, Composio, MCP, browser, memory, and code-mode action must pass through, while Mastra continues to execute and persist approval state? Define the rejected-action guarantee and identify every invocation path before implementation.
2. **Task persistence:** Should workforce tasks live in the existing `data/opencrewbot.db`, Mastra storage, or a new store? Define task transitions, dependency failure/cancellation behavior, and restart recovery before choosing a schema.
3. **Memory provenance:** What stable line format should record what, when, and why? How should existing dated memory lines be preserved or migrated without silently changing user-edited files?
4. **LIVE/MOCK UI:** Which surfaces must show the label (model, each tool action, integration status, or all of these), and what exact state qualifies as LIVE when a key exists but a request has not yet succeeded?
5. **Provider interface:** Which model capabilities must the provider-agnostic interface expose (tool calls, streaming, usage/cost, vision, catalog metadata), and which non-Nebius provider should validate the abstraction?
6. **Tests:** Which test runner and integration-test boundaries should be adopted? `package.json` currently has no test script, and the initial audit found no test files.
