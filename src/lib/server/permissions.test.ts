import { describe, expect, it, vi } from "vitest";
import { assertAgentToolRegistry, bindTaskExecutionContext, evaluate, executeGated, isGatedTool, redactSummary, registerToolMetadata, type ActionRequest, type BotPolicy } from "./permissions";
import { browserToolMetadata, buildTools, gateToolset } from "./tools";
import type { Bot } from "@/lib/shared/types";

const request: ActionRequest = {
  actor: "agent", botId: "bot-1", conversationId: "dm:bot-1", toolId: "send_message",
  category: "mcp", argsSummary: '{"text":"hello"}', external: true, sensitive: true,
};
const policy = (overrides: Partial<BotPolicy> = {}): BotPolicy => ({
  permissionLevel: "ask-first", registeredToolIds: ["send_message"], allowedToolIds: [], deniedToolIds: [], maxActionsPerRun: 3, actionsUsed: 0, ...overrides,
});

describe("central permission gate", () => {
  it("denied action never calls its executor", async () => {
    const executor = vi.fn();
    await expect(executeGated(request, executor, policy({ permissionLevel: "full" }), { audit: async () => {} })).rejects.toThrow("deny");
    expect(executor).toHaveBeenCalledTimes(0);
  });

  it("rejected approval never calls its executor", async () => {
    const executor = vi.fn();
    await expect(executeGated(request, executor, policy(), { approved: false, audit: async () => {} })).rejects.toThrow("needs-approval");
    expect(executor).toHaveBeenCalledTimes(0);
  });

  it("ask-first requires approval for an external action", () => {
    expect(evaluate(request, policy()).decision).toBe("needs-approval");
  });

  it("controlled allows an approved tool within limits and requires approval beyond them", () => {
    const controlled = policy({ permissionLevel: "controlled", allowedToolIds: ["send_message"], maxActionsPerRun: 2, actionsUsed: 1 });
    expect(evaluate(request, controlled).decision).toBe("allow");
    expect(evaluate(request, { ...controlled, actionsUsed: 2 }).decision).toBe("needs-approval");
  });

  it("lets research web search run within its per-task limit and requests approval beyond it", async () => {
    let actions = 0;
    const remove = bindTaskExecutionContext("research-thread", { taskId: "research-task", actionsUsed: 0,
      signal: new AbortController().signal, onActionStarted: async () => { actions += 1; } });
    const controlled = policy({ permissionLevel: "controlled", registeredToolIds: ["web_search"],
      allowedToolIds: ["web_search"], maxActionsPerRun: 2 });
    const search = { ...request, conversationId: "research-thread", taskId: "research-task", toolId: "web_search", external: true, sensitive: false };
    const executor = vi.fn(async () => "results");
    try {
      await executeGated(search, executor, controlled, { audit: async () => {} });
      await executeGated(search, executor, controlled, { audit: async () => {} });
      await expect(executeGated(search, executor, controlled, { audit: async () => {} })).rejects.toThrow("needs-approval");
      expect(executor).toHaveBeenCalledTimes(2);
      expect(actions).toBe(2);
    } finally { remove(); }
  });

  it("full still denies deny-listed tools", () => {
    expect(evaluate(request, policy({ permissionLevel: "full", allowedToolIds: ["send_message"], deniedToolIds: ["send_message"] })).decision).toBe("deny");
  });

  it("unknown tool is denied", () => {
    expect(evaluate({ ...request, toolId: "unregistered" }, policy()).decision).toBe("deny");
  });

  it("writes audit entries with secrets redacted", async () => {
    const audit = vi.fn(async () => {});
    const executor = vi.fn(async () => "sent");
    await executeGated({ ...request, argsSummary: '{"api_key":"sk-1234567890","text":"Bearer abcdef"}' }, executor,
      policy({ permissionLevel: "controlled", allowedToolIds: ["send_message"] }), { audit });
    expect(executor).toHaveBeenCalledTimes(1);
    expect(audit).toHaveBeenCalled();
    const serialized = JSON.stringify(audit.mock.calls);
    expect(serialized).not.toContain("sk-1234567890");
    expect(serialized).not.toContain("abcdef");
    expect(redactSummary('{"password":"hunter2"}')).not.toContain("hunter2");
  });

  it("registers and wraps every built-in, Code Mode, connector, and browser tool supplied to an agent", () => {
    const bot = {
      id: "registry-bot", name: "Registry", handle: "registry", title: "", description: "", instructions: "", emoji: "", color: "",
      model: "mock", tools: { webSearch: false, memory: true, codeMode: true, browser: true, askUser: false },
      connections: [], approval: "ask", permissionLevel: "ask-first", pinned: false, createdAt: "",
    } as Bot;
    const builtins = buildTools(bot).tools as Record<string, unknown>;
    const browserRaw = Object.fromEntries(Object.keys(browserToolMetadata()).map((id) => [id, { id, execute: vi.fn() }]));
    const browser = gateToolset(browserRaw as any, bot) as Record<string, unknown>;
    registerToolMetadata("mcp_registry_lookup", { category: "mcp", sensitive: true, external: true });
    const connector = gateToolset({ mcp_registry_lookup: { id: "mcp_registry_lookup", execute: vi.fn() } } as any, bot) as Record<string, unknown>;
    const names = assertAgentToolRegistry([builtins, connector, browser]);
    expect(names).toEqual(expect.arrayContaining(["memory_add", "memory_edit", "execute_typescript", "mcp_registry_lookup", "browser_goto", "browser_evaluate"]));
    expect(Object.values(builtins).every(isGatedTool)).toBe(true);
  });

  it("browser actions require approval under ask-first and rejected actions never reach the executor", async () => {
    const executor = vi.fn();
    const browserRequest = { ...request, toolId: "browser_goto", category: "execute", external: true, sensitive: true };
    const browserPolicy = policy({ registeredToolIds: ["browser_goto"] });
    expect(evaluate(browserRequest, browserPolicy).decision).toBe("needs-approval");
    await expect(executeGated(browserRequest, executor, browserPolicy, { approved: false, audit: async () => {} })).rejects.toThrow("needs-approval");
    expect(executor).toHaveBeenCalledTimes(0);
  });
});
