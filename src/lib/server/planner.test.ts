import { createClient, type Client } from "@libsql/client";
import type { Bot } from "@/lib/shared/types";
import { afterEach, describe, expect, it } from "vitest";
import { ensureTaskSchema } from "./db";
import { ChiefPlanner, SettingsGoalStore, type ProposedTask } from "./planner";
import { TaskEngine, TaskRepository } from "./tasks";

const bot: Bot = {
  id: "chief", name: "Atlas", handle: "atlas", title: "Planning", description: "", instructions: "", emoji: "🧭", color: "#123456",
  model: "mock", tools: { webSearch: false, memory: false, codeMode: false, browser: false, askUser: false }, connections: [], approval: "ask",
  permissionLevel: "ask-first", pinned: false, createdAt: "2026-01-01T00:00:00.000Z",
};
const worker: Bot = { ...bot, id: "worker", name: "Worker", title: "Research" };
const clients: Client[] = [];
const ts = "2026-11-28T00:00:00.000Z";

function mockPlanner(tasks: ProposedTask[]) {
  // MOCK deterministic plan generation. This fake is used only by tests.
  return async () => JSON.stringify({ tasks });
}

async function setup(options: { tasks?: ProposedTask[]; execute?: ConstructorParameters<typeof TaskEngine>[0]["executor"]; bots?: Bot[] } = {}) {
  const client = createClient({ url: "file::memory:" });
  clients.push(client);
  await client.execute("CREATE TABLE settings (key TEXT PRIMARY KEY, data TEXT NOT NULL)");
  await ensureTaskSchema(client);
  const repository = new TaskRepository(Promise.resolve(client), () => ts);
  const engine = new TaskEngine({ repository, executor: options.execute ?? (async (task) => `output:${task.title}`), now: () => ts, backoffMs: () => 0 });
  const store = new SettingsGoalStore(Promise.resolve(client));
  const tasks = options.tasks ?? [{ title: "Research", agentId: "worker", dependsOn: [], requiresApproval: false }];
  const planner = new ChiefPlanner({ engine, store, bots: async () => options.bots ?? [bot, worker], generate: mockPlanner(tasks), now: () => ts });
  return { client, engine, repository, planner, store };
}

afterEach(async () => { for (const client of clients.splice(0)) await client.close(); });

describe("Chief of Staff planner", () => {
  it("rejects a plan that references an unknown agent", async () => {
    const { planner } = await setup({ tasks: [{ title: "Do work", agentId: "missing", dependsOn: [], requiresApproval: false }] });
    await expect(planner.createGoal("Ship the feature")).rejects.toThrow("unknown agent: missing");
  });

  it("retries invalid JSON once and then returns a clear error", async () => {
    const { engine, store } = await setup();
    let calls = 0;
    const planner = new ChiefPlanner({ engine, store, bots: async () => [bot, worker], generate: async () => { calls += 1; return "not JSON"; }, now: () => ts });
    await expect(planner.createGoal("Make a plan")).rejects.toThrow("Could not produce a valid plan after two attempts");
    expect(calls).toBe(2);
  });

  it("rejects a cyclic plan through the task engine graph validator", async () => {
    const { planner } = await setup({ tasks: [
      { title: "A", agentId: "worker", dependsOn: ["B"], requiresApproval: false },
      { title: "B", agentId: "worker", dependsOn: ["A"], requiresApproval: false },
    ] });
    await expect(planner.createGoal("Cycle")).rejects.toThrow("cycle");
  });

  it("persists the plan and tasks in pending-approval state", async () => {
    const { planner, store } = await setup();
    const result = await planner.createGoal("Prepare a launch brief");
    expect((await store.get(result.plan.id))?.taskIds).toEqual(result.plan.taskIds);
    expect(result.tasks).toHaveLength(1);
    expect(result.tasks[0]).toMatchObject({ status: "pending-approval", requiresApproval: true, goalId: result.plan.id });
  });

  it("approves the plan and queues its tasks", async () => {
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => { release = resolve; });
    const { planner, engine } = await setup({ execute: async () => { await blocked; return "finished"; } });
    const plan = await planner.createGoal("Run the approved work");
    const approved = await planner.approve(plan.plan.id);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(approved.plan.status).toBe("running");
    expect((await engine.get(plan.tasks[0].id))?.status).toBe("running");
    release();
    await engine.runAvailable();
    const deadline = Date.now() + 1000;
    let view = await planner.getGoal(plan.plan.id);
    while (!view.deliverable || !["succeeded", "failed", "cancelled", "timed-out"].includes(view.deliverable.status)) {
      if (Date.now() > deadline) throw new Error("Planner did not finish the deliverable task.");
      await new Promise((resolve) => setTimeout(resolve, 10));
      view = await planner.getGoal(plan.plan.id);
    }
    await engine.runAvailable();
  });

  it("creates a partial deliverable that identifies failed work", async () => {
    const seen: string[] = [];
    const { planner, engine } = await setup({
      tasks: [
        { title: "Available section", agentId: "worker", dependsOn: [], requiresApproval: false },
        { title: "Missing section", agentId: "worker", dependsOn: [], requiresApproval: false },
      ],
      execute: async (task) => {
        if (task.title === "Missing section") throw new Error("research unavailable");
        if (task.title === "Available section") seen.push(task.title);
        return "verified notes";
      },
    });
    const plan = await planner.createGoal("Write a report");
    await planner.approve(plan.plan.id);
    await engine.runAvailable();
    await planner.finalizeIfReady(plan.plan.id);
    const view = await planner.getGoal(plan.plan.id);
    expect(view.plan.status).toBe("partial");
    expect(view.deliverable?.title).toContain("MISSING — Missing section");
    expect(view.deliverable?.title).toContain("Error: research unavailable");
    expect(view.deliverable?.agentId).toBe(bot.id);
    expect(seen).toEqual(["Available section"]);
  });

  it("cancels unfinished work and records a new approved-plan set for an instruction", async () => {
    const { planner, engine } = await setup();
    const original = await planner.createGoal("Draft the launch plan");
    const changed = await planner.instruct(original.plan.id, "Focus on a two-week timeline");
    expect((await engine.get(original.tasks[0].id))?.status).toBe("cancelled");
    expect(changed.plan.status).toBe("pending-approval");
    expect(changed.plan.instructionHistory).toEqual([{ instruction: "Focus on a two-week timeline", timestamp: ts }]);
    expect(changed.tasks.some((task) => task.id !== original.tasks[0].id && task.status === "pending-approval")).toBe(true);
  });
});
