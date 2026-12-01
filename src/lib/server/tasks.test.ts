import { createClient, type Client } from "@libsql/client";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ensureTaskSchema } from "./db";
import { bindTaskExecutionContext, executeGated } from "./permissions";
import { buildTaskPrompt, RetryableTaskError, TaskEngine, TaskRepository, type CreateTaskInput } from "./tasks";

const resources: Array<{ client: Client; dir: string }> = [];
const timestamp = "2026-11-27T09:00:00.000Z";

async function setup(options: { concurrency?: number; executor?: ConstructorParameters<typeof TaskEngine>[0]["executor"]; backoffMs?: (count: number) => number } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "opencrewbot-tasks-"));
  const client = createClient({ url: `file:${join(dir, "tasks.db")}` });
  resources.push({ client, dir });
  await ensureTaskSchema(client);
  const repository = new TaskRepository(Promise.resolve(client), () => timestamp);
  const engine = new TaskEngine({ repository, concurrency: options.concurrency, executor: options.executor ?? (async (task) => `done:${task.id}`), now: () => timestamp, backoffMs: options.backoffMs ?? (() => 0) });
  return { dir, client, repository, engine };
}

afterEach(async () => {
  for (const { client, dir } of resources.splice(0)) {
    await client.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

const task = (id: string, extra: Partial<CreateTaskInput> = {}) => ({ id, title: id, agentId: "bot-1", ...extra });

describe("durable task engine", () => {
  it("rejects illegal transitions", async () => {
    const { engine, repository } = await setup();
    await engine.create([task("one")]);
    await expect(repository.transition("one", "succeeded", "skip execution")).rejects.toThrow("Illegal task transition: queued -> succeeded");
    expect(await repository.get("one")).toMatchObject({ status: "queued", createdAt: timestamp });
  });

  it("rejects missing dependencies and cycles", async () => {
    const { engine } = await setup();
    await expect(engine.create([task("missing", { dependsOn: ["does-not-exist"] })])).rejects.toThrow("Missing dependency");
    await expect(engine.create([task("a", { dependsOn: ["b"] }), task("b", { dependsOn: ["a"] })])).rejects.toThrow("cycle");
  });

  it("runs dependent tasks only after prerequisites succeed", async () => {
    const order: string[] = [];
    const { engine, repository } = await setup({ executor: async (item) => { order.push(item.id); return item.id; } });
    await engine.create([task("first"), task("second", { dependsOn: ["first"] })]);
    await engine.runAvailable();
    expect(order).toEqual(["first", "second"]);
    expect((await repository.get("second"))?.status).toBe("succeeded");
  });

  it("builds task prompts from the full goal, instructions, format, and completed dependency outputs", () => {
    const prompt = buildTaskPrompt({ goalContext: "Research Acme's market position", title: "Compare pricing",
      instructions: "Compare Acme pricing with peers.", expectedOutput: "A Markdown comparison table." }, [
      { title: "Gather sources", status: "succeeded", output: "https://example.test/pricing — listed tiers" },
      { title: "Failed task", status: "failed", output: "must not appear" },
    ]);
    expect(prompt).toContain("Research Acme's market position");
    expect(prompt).toContain("Compare Acme pricing with peers.");
    expect(prompt).toContain("A Markdown comparison table.");
    expect(prompt).toContain("https://example.test/pricing — listed tiers");
    expect(prompt).not.toContain("must not appear");
    expect(prompt).toContain("Do not ask clarifying questions.");
  });

  it("retries question-only output once, then fails with a history reason", async () => {
    let attempts = 0;
    let retryReminder = "";
    const { engine, repository } = await setup({ executor: async (_item, context) => {
      attempts += 1;
      retryReminder = context.retryReminder ?? retryReminder;
      return attempts === 1 ? "Which market do you mean?" : "Could you clarify the intended region?";
    } });
    await engine.create([task("question")]);
    await engine.runAvailable();
    expect(attempts).toBe(2);
    expect(retryReminder).toContain("Do not ask clarifying questions");
    expect(await repository.get("question")).toMatchObject({ status: "failed", error: "Task output remained empty or question-only after one retry." });
    expect((await engine.history("question")).at(-1)?.reason).toContain("question-only");
  });

  it("pauses the task timeout while awaiting approval and resumes after approval", async () => {
    let resolveApproval!: (id: string, approved: boolean) => Promise<void>;
    let markWaiting!: () => void;
    const waiting = new Promise<void>((resolve) => { markWaiting = resolve; });
    let release!: () => void;
    const hold = new Promise<void>((resolve) => { release = resolve; });
    const { engine, repository } = await setup({ executor: async (_item, context) => {
      if (_item.id !== "approval-wait") return "independent work completed";
      resolveApproval = context.onApprovalResolved;
      await context.onApprovalRequired("tool-call-1");
      markWaiting();
      await hold;
      return "approved work completed";
    } });
    await engine.create([task("approval-wait", { timeoutMs: 60, maxRetries: 0 }), task("other-work")]);
    const worker = engine.runAvailable();
    await waiting;
    await new Promise((resolve) => setTimeout(resolve, 90));
    expect(await repository.get("approval-wait")).toMatchObject({ status: "awaiting-approval" });
    expect(await repository.get("other-work")).toMatchObject({ status: "succeeded" });
    await resolveApproval("tool-call-1", true);
    expect(await repository.get("approval-wait")).toMatchObject({ status: "running" });
    release();
    await worker;
    await engine.runAvailable();
    expect(await repository.get("approval-wait")).toMatchObject({ status: "succeeded", output: "approved work completed" });
    expect((await engine.history("approval-wait")).map((event) => event.to)).toContain("awaiting-approval");
  });

  it("continues successfully after a rejected tool action and records the rejection", async () => {
    let rejected = false;
    let resolveToolDecision!: (toolCallId: string, approved: boolean) => Promise<void>;
    let signalAwaiting!: () => void;
    let releaseTurn!: () => void;
    const awaiting = new Promise<void>((resolve) => { signalAwaiting = resolve; });
    const turnGate = new Promise<void>((resolve) => { releaseTurn = resolve; });
    const toolExecutor = vi.fn();
    const { engine, repository } = await setup({ executor: async (_item, context) => {
      resolveToolDecision = context.onApprovalResolved;
      await context.onApprovalRequired("tool-call-rejected");
      signalAwaiting();
      await turnGate;
      if (!rejected) toolExecutor();
      return "Completed the remaining work with available information.";
    } });
    await engine.create([task("rejected-action", { maxRetries: 0 })]);
    const worker = engine.runAvailable();
    await awaiting;
    rejected = true;
    await resolveToolDecision("tool-call-rejected", false);
    releaseTurn();
    await worker;
    await engine.runAvailable();

    expect(toolExecutor).not.toHaveBeenCalled();
    expect(await repository.get("rejected-action")).toMatchObject({ status: "succeeded", actionCount: 0 });
    expect((await repository.get("rejected-action"))?.output).toContain("rejected by the user and was not executed");
    expect((await engine.history("rejected-action")).some((event) => event.reason.includes("User rejected tool call"))).toBe(true);
  });

  it("does not resume an unanswered approval when a task is cancelled", async () => {
    let signalAwaiting!: () => void;
    let providerCalls = 0;
    const awaiting = new Promise<void>((resolve) => { signalAwaiting = resolve; });
    const toolExecutor = vi.fn();
    const { engine, repository } = await setup({ executor: async (_item, context) => {
      providerCalls += 1;
      await context.onApprovalRequired("pending-tool-call");
      signalAwaiting();
      await new Promise<void>((resolve) => context.signal.addEventListener("abort", () => resolve(), { once: true }));
      if (!context.signal.aborted) toolExecutor();
      return "should not complete";
    } });
    await engine.create([task("cancel-approval", { maxRetries: 0 })]);
    void engine.runAvailable();
    await awaiting;
    expect(await repository.get("cancel-approval")).toMatchObject({ status: "awaiting-approval" });
    await engine.cancel("cancel-approval");
    expect(providerCalls).toBe(1);
    expect(toolExecutor).not.toHaveBeenCalled();
    expect(await repository.get("cancel-approval")).toMatchObject({ status: "cancelled" });
  });

  it("runs independent tasks in parallel up to the concurrency cap", async () => {
    let active = 0;
    let peak = 0;
    const envConcurrency = process.env.OPENCREWBOT_TASK_CONCURRENCY;
    const concurrencyCap = envConcurrency === undefined ? 2 : Number(envConcurrency);
    const { engine } = await setup({ concurrency: envConcurrency === undefined ? 2 : undefined, executor: async () => {
      active += 1; peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 20));
      active -= 1; return "ok";
    } });
    await engine.create([task("a"), task("b"), task("c")]);
    await engine.runAvailable();
    expect(peak).toBe(Math.min(3, concurrencyCap));
  });

  it("retries retryable failures only up to the configured cap", async () => {
    let attempts = 0;
    const { engine, repository } = await setup({ executor: async () => { attempts += 1; throw new RetryableTaskError("temporary failure"); } });
    await engine.create([task("retry", { maxRetries: 2 })]);
    await engine.runAvailable();
    expect(attempts).toBe(3);
    expect(await repository.get("retry")).toMatchObject({ status: "failed", retryCount: 2, error: "temporary failure" });
  });

  it("requires fresh approval before retrying after a sensitive action", async () => {
    let attempts = 0;
    const { engine, repository } = await setup({ executor: async (_item, context) => {
      attempts += 1;
      await context.onActionStarted(true);
      throw new RetryableTaskError("connection reset after action");
    } });
    await engine.create([task("unsafe", { maxRetries: 2 })]);
    await engine.runAvailable();
    expect(attempts).toBe(1);
    expect(await repository.get("unsafe")).toMatchObject({ status: "pending-approval", requiresApproval: true, hasUnsafeAction: true });
    await engine.approve("unsafe");
    await engine.runAvailable();
    expect(attempts).toBe(2);
  });

  it("marks a task timed-out", async () => {
    const { engine, repository } = await setup({ executor: async () => new Promise<string>(() => {}) });
    await engine.create([task("slow", { timeoutMs: 5, maxRetries: 0 })]);
    await engine.runAvailable();
    expect(await repository.get("slow")).toMatchObject({ status: "timed-out", finishedAt: timestamp, error: "Task timed out." });
  });

  it("cancels queued tasks without execution and keeps dependents blocked", async () => {
    let calls = 0;
    const { engine, repository } = await setup({ executor: async () => { calls += 1; return "unexpected"; } });
    await engine.create([task("cancel-me"), task("dependent", { dependsOn: ["cancel-me"] })]);
    await engine.cancel("cancel-me");
    await engine.runAvailable();
    expect(calls).toBe(0);
    expect(await repository.get("cancel-me")).toMatchObject({ status: "cancelled", cancelRequested: true });
    expect(await repository.get("dependent")).toMatchObject({ status: "blocked" });
  });

  it("prevents a gated action from starting after a running task is cancelled", async () => {
    let releaseExecutor!: () => void;
    let markStarted!: () => void;
    let markExecutorDone!: () => void;
    const hold = new Promise<void>((resolve) => { releaseExecutor = resolve; });
    const started = new Promise<void>((resolve) => { markStarted = resolve; });
    const executorDone = new Promise<void>((resolve) => { markExecutorDone = resolve; });
    let actionCalls = 0;
    let unbind: (() => void) | undefined;
    const policy = { permissionLevel: "full" as const, registeredToolIds: ["side_effect"], allowedToolIds: ["side_effect"] };
    const { engine, repository } = await setup({ executor: async (_item, context) => {
      unbind = bindTaskExecutionContext("task-thread", { taskId: "running", actionsUsed: context.actionCount, signal: context.signal, onActionStarted: context.onActionStarted });
      markStarted();
      await hold;
      try {
        await executeGated({ actor: "agent", botId: "bot-1", conversationId: "task-thread", toolId: "side_effect", category: "execute", argsSummary: "{}", external: true },
          () => { actionCalls += 1; }, policy, { audit: async () => {} });
      } catch { /* cancellation denial is the expected gated result */ }
      unbind?.(); markExecutorDone();
      return "cancelled";
    } });
    await engine.create([task("running")]);
    const worker = engine.runAvailable();
    await started;
    await engine.cancel("running");
    releaseExecutor();
    await executorDone;
    await worker;
    expect(actionCalls).toBe(0);
    expect(await repository.get("running")).toMatchObject({ status: "cancelled", cancelRequested: true });
  });

  it("recovers a running task after reopening SQLite and appends recovery history", async () => {
    const { dir, client, engine, repository } = await setup();
    await engine.create([task("recover")]);
    await repository.transition("recover", "running", "Simulated process began.");
    await client.close();
    resources.splice(resources.findIndex((resource) => resource.client === client), 1);
    const reopenedClient = createClient({ url: `file:${join(dir, "tasks.db")}` });
    resources.push({ client: reopenedClient, dir });
    await ensureTaskSchema(reopenedClient);
    const reopened = new TaskRepository(Promise.resolve(reopenedClient), () => timestamp);
    const recoveryEngine = new TaskEngine({ repository: reopened, executor: async () => "ok", now: () => timestamp, backoffMs: () => 0 });
    await recoveryEngine.recoverInterrupted();
    expect(await reopened.get("recover")).toMatchObject({ status: "queued", retryCount: 1, error: "Interrupted by a server restart." });
    expect((await reopened.history("recover")).at(-1)).toMatchObject({ from: "running", to: "queued", reason: "Interrupted by restart; safe retry scheduled." });
  });

  it("blocks dependents while a prerequisite waits for approval", async () => {
    let calls = 0;
    const { engine, repository } = await setup({ executor: async () => { calls += 1; return "ok"; } });
    await engine.create([task("approval", { requiresApproval: true }), task("after", { dependsOn: ["approval"] })]);
    await engine.runAvailable();
    expect(calls).toBe(0);
    expect(await repository.get("approval")).toMatchObject({ status: "pending-approval" });
    expect(await repository.get("after")).toMatchObject({ status: "blocked" });
    await engine.approve("approval");
    await engine.runAvailable();
    expect(calls).toBe(2);
    expect(await repository.get("after")).toMatchObject({ status: "succeeded" });
  });

  it("uses a per-task action counter for controlled permissions", async () => {
    let calls = 0;
    const remove = bindTaskExecutionContext("thread:task", { taskId: "task", actionsUsed: 0, signal: new AbortController().signal, onActionStarted: async () => {} });
    const policy = { permissionLevel: "controlled" as const, registeredToolIds: ["safe"], allowedToolIds: ["safe"], maxActionsPerRun: 2 };
    const request = { actor: "agent" as const, botId: "bot", conversationId: "thread:task", taskId: "task", toolId: "safe", category: "read", argsSummary: "{}" };
    try {
      await executeGated(request, () => { calls += 1; }, policy, { audit: async () => {} });
      await executeGated(request, () => { calls += 1; }, policy, { audit: async () => {} });
      await expect(executeGated(request, () => { calls += 1; }, policy, { audit: async () => {} })).rejects.toThrow("needs-approval");
      expect(calls).toBe(2);
    } finally { remove(); }
  });

  it("persists the action counter and unsafe-action marker on the task", async () => {
    const { engine, repository } = await setup({ executor: async (_item, context) => {
      await context.onActionStarted(false);
      await context.onActionStarted(true);
      return "done";
    } });
    await engine.create([task("counted")]);
    await engine.runAvailable();
    expect(await repository.get("counted")).toMatchObject({ status: "succeeded", actionCount: 2, hasUnsafeAction: true });
  });
});
