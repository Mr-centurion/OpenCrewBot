import { describe, expect, it, vi } from "vitest";
import { evaluate, executeGated, redactSummary, type ActionRequest, type BotPolicy } from "./permissions";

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
    await expect(executeGated(request, executor, policy({ permissionLevel: "full" }))).rejects.toThrow("deny");
    expect(executor).toHaveBeenCalledTimes(0);
  });

  it("rejected approval never calls its executor", async () => {
    const executor = vi.fn();
    await expect(executeGated(request, executor, policy(), { approved: false })).rejects.toThrow("needs-approval");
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
});
