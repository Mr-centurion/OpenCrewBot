import { randomUUID } from "node:crypto";
import { Agent } from "@mastra/core/agent";
import type { Client } from "@libsql/client";
import type { Bot, TaskRecord, TaskStatus } from "@/lib/shared/types";
import { db, listBots } from "./db";
import { isMock } from "./config";
import { InputError } from "./errors";
import { formatModelError, redactModelSecrets, resolveAgentModel } from "./model-provider";
import { taskEngine, type TaskEngine } from "./tasks";

export interface ProposedTask { title: string; agentId: string; dependsOn: string[]; requiresApproval: boolean }
export interface GoalPlan {
  id: string;
  goal: string;
  chiefBotId: string;
  taskIds: string[];
  deliverableTaskId?: string;
  status: "pending-approval" | "running" | "complete" | "partial";
  instructionHistory: Array<{ instruction: string; timestamp: string }>;
}
export interface GoalView { plan: GoalPlan; tasks: TaskRecord[]; history: Array<{ taskId: string; events: Awaited<ReturnType<TaskEngine["history"]>> }>; deliverable: TaskRecord | null }
export type PlanGenerator = (goal: string, chief: Bot) => Promise<string>;
export interface GoalStore { get(id: string): Promise<GoalPlan | undefined>; set(plan: GoalPlan): Promise<void> }

const goalKey = (id: string) => `goal:${id}`;
export class SettingsGoalStore implements GoalStore {
  constructor(private readonly clientPromise: Promise<Client> = db()) {}
  async get(id: string): Promise<GoalPlan | undefined> {
    const result = await (await this.clientPromise).execute({ sql: "SELECT data FROM settings WHERE key = ?", args: [goalKey(id)] });
    return result.rows[0] ? JSON.parse(String(result.rows[0].data)) as GoalPlan : undefined;
  }
  async set(plan: GoalPlan): Promise<void> {
    await (await this.clientPromise).execute({ sql: "INSERT INTO settings (key, data) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET data = excluded.data",
      args: [goalKey(plan.id), JSON.stringify(plan)] });
  }
}
const sqliteGoalStore: GoalStore = {
  get: async (id) => new SettingsGoalStore().get(id),
  set: async (plan) => new SettingsGoalStore().set(plan),
};

async function livePlanGenerator(goal: string, chief: Bot): Promise<string> {
  const model = await resolveAgentModel(chief, isMock());
  const agent = new Agent({
    id: `chief-planner-${chief.id}`, name: "Chief of Staff Planner",
    instructions: "Return only valid JSON with shape {\"tasks\":[{\"title\":string,\"agentId\":string,\"dependsOn\":string[],\"requiresApproval\":boolean}]}. Each dependsOn item must be the exact title of another task. Use only the supplied bot IDs. Do not include markdown fences or commentary.",
    model,
  });
  const bots = await listBots();
  const prompt = `Plan this goal as a small set of actionable tasks. Use only these agents:\n${bots.map((bot) => `${bot.id}: ${bot.name}`).join("\n")}\n\nGoal:\n${goal}`;
  try { return (await agent.generate(prompt)).text; }
  catch (error) { throw new InputError(formatModelError(error)); }
}

function parsePlan(text: string): ProposedTask[] {
  let value: unknown;
  try { value = JSON.parse(text); }
  catch {
    const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (!fenced) throw new Error("Planner returned invalid JSON.");
    try { value = JSON.parse(fenced[1]); } catch { throw new Error("Planner returned invalid JSON."); }
  }
  if (!value || typeof value !== "object" || !Array.isArray((value as { tasks?: unknown }).tasks)) throw new Error("Planner JSON must contain a tasks array.");
  const tasks = (value as { tasks: unknown[] }).tasks;
  if (!tasks.length) throw new Error("Planner returned an empty task list.");
  return tasks.map((raw, index) => {
    if (!raw || typeof raw !== "object") throw new Error(`Planner task ${index + 1} is invalid.`);
    const task = raw as Record<string, unknown>;
    if (typeof task.title !== "string" || !task.title.trim() || typeof task.agentId !== "string" || !task.agentId.trim()
      || !Array.isArray(task.dependsOn) || !task.dependsOn.every((dep) => typeof dep === "string")
      || typeof task.requiresApproval !== "boolean") throw new Error(`Planner task ${index + 1} must include title, agentId, dependsOn, and requiresApproval.`);
    return { title: task.title.trim(), agentId: task.agentId.trim(), dependsOn: task.dependsOn as string[], requiresApproval: task.requiresApproval };
  });
}

export class ChiefPlanner {
  private finalizing = new Map<string, Promise<void>>();
  constructor(private readonly options: { engine?: TaskEngine; bots?: () => Promise<Bot[]>; generate?: PlanGenerator; now?: () => string; store?: GoalStore } = {}) {}
  private get engine() { return this.options.engine ?? taskEngine(); }
  private get bots() { return this.options.bots ?? listBots; }
  private get generate() { return this.options.generate ?? livePlanGenerator; }
  private get now() { return this.options.now ?? (() => new Date().toISOString()); }
  private get store() { return this.options.store ?? sqliteGoalStore; }

  private async chief(): Promise<Bot> {
    const bots = await this.bots();
    const chief = bots.find((bot) => bot.name.toLowerCase() === "chief of staff")
      ?? bots.find((bot) => bot.title.toLowerCase() === "planning") ?? bots[0];
    if (!chief) throw new InputError("Create an agent before planning a goal.");
    return chief;
  }

  private async propose(goal: string, chief: Bot): Promise<ProposedTask[]> {
    let parsed: ProposedTask[] | undefined;
    let lastError: unknown;
    let lastRaw = "";
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        lastRaw = await this.generate(goal, chief);
        parsed = parsePlan(lastRaw);
        break;
      }
      catch (error) {
        lastError = error;
        if (!(error instanceof Error) || !/invalid JSON|must contain a tasks array|empty task list|must include title/i.test(error.message)) throw error;
      }
    }
    if (!parsed) throw new InputError(`Could not produce a valid plan after two attempts: ${lastError instanceof Error ? redactModelSecrets(lastError.message) : "invalid planner response"}\nRaw planner response:\n${redactModelSecrets(lastRaw)}`);
    const bots = new Map((await this.bots()).map((bot) => [bot.id, bot]));
    for (const task of parsed) if (!bots.has(task.agentId)) throw new InputError(`Plan references an unknown agent: ${task.agentId}`);
    const titles = parsed.map((task) => task.title);
    if (new Set(titles).size !== titles.length) throw new InputError("Plan task titles must be unique so dependencies are unambiguous.");
    const ids = new Map(parsed.map((task) => [task.title, randomUUID()]));
    for (const task of parsed) for (const dependency of task.dependsOn) if (!ids.has(dependency)) throw new InputError(`Plan dependency does not exist: ${dependency}`);
    return parsed.map((task) => ({ ...task, dependsOn: task.dependsOn.map((title) => ids.get(title)!) , __id: ids.get(task.title) } as ProposedTask & { __id: string }));
  }

  private async createTasks(goalId: string, proposed: ProposedTask[]): Promise<TaskRecord[]> {
    const withIds = proposed as Array<ProposedTask & { __id: string }>;
    // Dependencies have already been converted to task IDs during proposal.
    return this.engine.create(withIds.map((task) => ({ id: task.__id, goalId, title: task.title, agentId: task.agentId,
      dependsOn: task.dependsOn, requiresApproval: true })));
  }

  async createGoal(goal: string): Promise<GoalView> {
    const cleanGoal = goal.trim();
    if (!cleanGoal || cleanGoal.length > 20_000) throw new InputError("Goal must be between 1 and 20,000 characters.");
    const chief = await this.chief();
    const proposed = await this.propose(cleanGoal, chief);
    const id = randomUUID();
    const tasks = await this.createTasks(id, proposed);
    const plan: GoalPlan = { id, goal: cleanGoal, chiefBotId: chief.id, taskIds: tasks.map((task) => task.id), status: "pending-approval", instructionHistory: [] };
    await this.store.set(plan);
    return { plan, tasks, history: await this.histories(tasks), deliverable: null };
  }

  async getGoal(id: string): Promise<GoalView> {
    const plan = await this.store.get(id);
    if (!plan) throw new InputError("Goal not found.");
    const tasks = (await Promise.all([...plan.taskIds, ...(plan.deliverableTaskId ? [plan.deliverableTaskId] : [])].map((taskId) => this.engine.get(taskId))))
      .filter((task): task is TaskRecord => Boolean(task));
    const deliverable = plan.deliverableTaskId ? tasks.find((task) => task.id === plan.deliverableTaskId) ?? null : null;
    return { plan, tasks, history: await this.histories(tasks), deliverable };
  }

  private async histories(tasks: TaskRecord[]) { return Promise.all(tasks.map(async (task) => ({ taskId: task.id, events: await this.engine.history(task.id) }))); }

  async approve(id: string): Promise<GoalView> {
    const plan = await this.store.get(id);
    if (!plan) throw new InputError("Goal not found.");
    await this.engine.approveMany(plan.taskIds);
    await this.store.set({ ...plan, status: "running" });
    void this.watch(id);
    return this.getGoal(id);
  }

  async instruct(id: string, instruction: string): Promise<GoalView> {
    const cleanInstruction = instruction.trim();
    if (!cleanInstruction || cleanInstruction.length > 20_000) throw new InputError("Instruction must be between 1 and 20,000 characters.");
    const plan = await this.store.get(id);
    if (!plan) throw new InputError("Goal not found.");
    const chief = (await this.bots()).find((bot) => bot.id === plan.chiefBotId);
    if (!chief) throw new InputError("The Chief agent no longer exists.");
    const proposed = await this.propose(`${plan.goal}\n\nNew user instruction: ${cleanInstruction}`, chief);
    for (const taskId of plan.taskIds) {
      const task = await this.engine.get(taskId);
      if (task && !isTerminal(task.status)) await this.engine.cancel(taskId);
    }
    const added = await this.createTasks(id, proposed);
    const updated: GoalPlan = { ...plan, deliverableTaskId: undefined, taskIds: [...plan.taskIds, ...added.map((task) => task.id)], status: "pending-approval",
      instructionHistory: [...plan.instructionHistory, { instruction: cleanInstruction, timestamp: this.now() }] };
    await this.store.set(updated);
    return this.getGoal(id);
  }

  async finalizeIfReady(id: string): Promise<void> {
    const existing = this.finalizing.get(id);
    if (existing) return existing;
    const work = this.finalize(id).finally(() => { if (this.finalizing.get(id) === work) this.finalizing.delete(id); });
    this.finalizing.set(id, work);
    return work;
  }

  private async finalize(id: string): Promise<void> {
    while (true) {
      const plan = await this.store.get(id);
      if (!plan || plan.deliverableTaskId) return;
      let tasks = await Promise.all(plan.taskIds.map((taskId) => this.engine.get(taskId)));
      const byId = new Map(tasks.filter((task): task is TaskRecord => Boolean(task)).map((task) => [task.id, task]));
      for (const task of tasks) {
        if (task?.status === "blocked" && task.dependsOn.some((dependency) => {
          const prerequisite = byId.get(dependency);
          return prerequisite && ["failed", "cancelled", "timed-out"].includes(prerequisite.status);
        })) await this.engine.cancel(task.id);
      }
      tasks = await Promise.all(plan.taskIds.map((taskId) => this.engine.get(taskId)));
      if (tasks.some((task) => !task || !isTerminal(task.status))) {
        return;
      }
      const chief = (await this.bots()).find((bot) => bot.id === plan.chiefBotId);
      if (!chief) return;
      const successful = tasks.filter((task): task is TaskRecord => Boolean(task && task.status === "succeeded"));
      const missing = tasks.filter((task): task is TaskRecord => Boolean(task && task.status !== "succeeded"));
      const prompt = [
        `Assemble a final deliverable for this goal: ${plan.goal}`,
        "Use only the completed task outputs below. Never invent absent facts. State clearly which parts are missing and why.",
        ...successful.map((task) => `COMPLETED — ${task.title}\n${task.output ?? "(no output)"}`),
        ...missing.map((task) => `MISSING — ${task.title}\nStatus: ${task.status}. Error: ${task.error ?? "No output available."}`),
      ].join("\n\n");
      const [deliverable] = await this.engine.create([{ goalId: id, title: prompt, agentId: chief.id, requiresApproval: false }]);
      await this.store.set({ ...plan, deliverableTaskId: deliverable.id, status: missing.length ? "partial" : "complete" });
      await this.engine.runAvailable();
      // The first call may have joined a pump that started before this task was
      // created. A second pump observes and drains it after that run settles.
      await this.engine.runAvailable();
      return;
    }
  }

  private async watch(id: string): Promise<void> {
    while (true) {
      const plan = await this.store.get(id);
      if (!plan || plan.deliverableTaskId) return;
      await this.finalizeIfReady(id);
      const after = await this.store.get(id);
      if (!after || after.deliverableTaskId) return;
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
  }
}

function isTerminal(status: TaskStatus): boolean { return status === "succeeded" || status === "failed" || status === "cancelled" || status === "timed-out"; }

let productionPlanner: ChiefPlanner | undefined;
export function chiefPlanner() { productionPlanner ??= new ChiefPlanner(); return productionPlanner; }
