import { randomUUID } from "node:crypto";
import { Agent } from "@mastra/core/agent";
import type { Client } from "@libsql/client";
import type { Bot, TaskRecord, TaskStatus } from "@/lib/shared/types";
import { db, listBots } from "./db";
import { isMock } from "./config";
import { InputError } from "./errors";
import { formatModelError, redactModelSecrets, resolveAgentModel } from "./model-provider";
import { taskEngine, type TaskEngine } from "./tasks";

export interface ProposedTask { title: string; instructions?: string; expectedOutput?: string; agentId: string; dependsOn: string[]; requiresApproval: boolean; isFinalConsolidation?: boolean }
export interface GoalPlan {
  id: string;
  goal: string;
  chiefBotId: string;
  taskIds: string[];
  consolidationTaskId?: string;
  deliverableTaskId?: string;
  status: "pending-approval" | "running" | "complete" | "partial";
  instructionHistory: Array<{ instruction: string; timestamp: string }>;
}
export interface GoalView { plan: GoalPlan; tasks: TaskRecord[]; history: Array<{ taskId: string; events: Awaited<ReturnType<TaskEngine["history"]>> }>; deliverable: TaskRecord | null }
export type PlanGenerator = (goal: string, chief: Bot, feedback?: string) => Promise<string>;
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

async function livePlanGenerator(goal: string, chief: Bot, feedback?: string): Promise<string> {
  const model = await resolveAgentModel(chief, isMock());
  const agent = new Agent({
    id: `chief-planner-${chief.id}`, name: "Chief of Staff Planner",
    instructions: "Return only valid JSON with shape {\"tasks\":[{\"title\":string,\"instructions\":string,\"expectedOutput\":string,\"agentId\":string,\"dependsOn\":string[],\"requiresApproval\":boolean,\"isFinalConsolidation\"?:boolean}]}. Give every task 2-4 instruction sentences that name the subject and say what to do. expectedOutput must specify the concrete result and format. Each dependsOn item must be the exact title of another task. Use only the supplied bot IDs. Do not include markdown fences or commentary. Tasks must depend on another task only when they need that task's output; independent research and analysis must have no dependency on each other so they can run in parallel. Include exactly one final consolidation task, mark it isFinalConsolidation=true, and make it depend on every other task.",
    model,
  });
  const bots = await listBots();
  const prompt = `Plan this goal as a small set of actionable tasks. Use only these agents:\n${bots.map((bot) => `${bot.id}: ${bot.name}`).join("\n")}\n\nGoal:\n${goal}${feedback ? `\n\nRe-plan feedback:\n${feedback}` : ""}`;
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
    if (typeof task.title !== "string" || !task.title.trim() || typeof task.instructions !== "string" || !task.instructions.trim()
      || typeof task.expectedOutput !== "string" || !task.expectedOutput.trim() || typeof task.agentId !== "string" || !task.agentId.trim()
      || !Array.isArray(task.dependsOn) || !task.dependsOn.every((dep) => typeof dep === "string")
      || typeof task.requiresApproval !== "boolean"
      || (task.isFinalConsolidation !== undefined && typeof task.isFinalConsolidation !== "boolean")) throw new Error(`Planner task ${index + 1} must include title, instructions, expectedOutput, agentId, dependsOn, and requiresApproval.`);
    const instructionSentences = task.instructions.trim().match(/[^.!?]+[.!?]+|[^.!?]+$/g) ?? [];
    if (instructionSentences.length < 2 || instructionSentences.length > 4) throw new Error(`Planner task ${index + 1} instructions must contain 2-4 sentences.`);
    return { title: task.title.trim(), instructions: task.instructions.trim(), expectedOutput: task.expectedOutput.trim(), agentId: task.agentId.trim(), dependsOn: task.dependsOn as string[], requiresApproval: task.requiresApproval,
      isFinalConsolidation: task.isFinalConsolidation === true };
  });
}

function ensureConsolidationTask(tasks: ProposedTask[], chiefId: string): ProposedTask[] {
  const marked = tasks.filter((task) => task.isFinalConsolidation);
  if (marked.length > 1) throw new InputError("A plan must contain exactly one final consolidation task.");
  const consolidation = marked[0] ?? {
    title: "Consolidate final deliverable", instructions: "Review every completed task output for the stated goal. Combine supported findings into one coherent deliverable. Identify any missing or unsupported sections explicitly.",
    expectedOutput: "A concise, complete Markdown deliverable with clear sections and any missing work identified.",
    agentId: chiefId, dependsOn: [], requiresApproval: false, isFinalConsolidation: true,
  };
  const others = tasks.filter((task) => task !== consolidation);
  if (others.some((task) => task.dependsOn.includes(consolidation.title))) throw new InputError("Another task cannot depend on the final consolidation task.");
  return [...others, { ...consolidation, dependsOn: others.map((task) => task.title), isFinalConsolidation: true }];
}

function fullySerial(tasks: ProposedTask[]): boolean {
  const work = tasks.filter((task) => !task.isFinalConsolidation);
  if (work.length < 3) return false;
  const byTitle = new Map(work.map((task) => [task.title, task]));
  const ancestorsOf = (title: string, visited = new Set<string>()): Set<string> => {
    const result = new Set<string>();
    if (visited.has(title)) return result;
    visited.add(title);
    for (const dependency of byTitle.get(title)?.dependsOn ?? []) {
      if (!byTitle.has(dependency)) continue;
      result.add(dependency);
      for (const ancestor of ancestorsOf(dependency, visited)) result.add(ancestor);
    }
    return result;
  };
  const ancestors = new Map(work.map((task) => [task.title, ancestorsOf(task.title)]));
  return work.every((task, i) => work.slice(i + 1).every((other) =>
    ancestors.get(task.title)!.has(other.title) || ancestors.get(other.title)!.has(task.title)));
}

function researchTimeoutMs(title: string): number | undefined {
  return /research|investigat|competitor|market analysis|source gathering|deep dive/i.test(title) ? 300_000 : undefined;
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

  private async generatePlan(goal: string, chief: Bot, feedback?: string, attempts = 2): Promise<ProposedTask[]> {
    let lastError: unknown;
    let lastRaw = "";
    for (let attempt = 0; attempt < attempts; attempt++) {
      try {
        lastRaw = await this.generate(goal, chief, feedback);
        return ensureConsolidationTask(parsePlan(lastRaw), chief.id);
      } catch (error) {
        lastError = error;
        if (!(error instanceof Error) || !/invalid JSON|must contain a tasks array|empty task list|must include|instructions must contain/i.test(error.message) || attempt + 1 >= attempts) {
          if (attempts === 1 && error instanceof InputError) throw error;
          if (attempts === 1) throw new InputError(`Could not produce a valid re-plan: ${error instanceof Error ? redactModelSecrets(error.message) : "invalid planner response"}\nRaw planner response:\n${redactModelSecrets(lastRaw)}`);
          break;
        }
      }
    }
    throw new InputError(`Could not produce a valid plan after two attempts: ${lastError instanceof Error ? redactModelSecrets(lastError.message) : "invalid planner response"}\nRaw planner response:\n${redactModelSecrets(lastRaw)}`);
  }

  private async validatePlan(plan: ProposedTask[]): Promise<Array<ProposedTask & { __id: string }>> {
    const bots = new Map((await this.bots()).map((bot) => [bot.id, bot]));
    for (const task of plan) if (!bots.has(task.agentId)) throw new InputError(`Plan references an unknown agent: ${task.agentId}`);
    const titles = plan.map((task) => task.title);
    if (new Set(titles).size !== titles.length) throw new InputError("Plan task titles must be unique so dependencies are unambiguous.");
    const ids = new Map(plan.map((task) => [task.title, randomUUID()]));
    for (const task of plan) for (const dependency of task.dependsOn) if (!ids.has(dependency)) throw new InputError(`Plan dependency does not exist: ${dependency}`);
    return plan.map((task) => ({ ...task, dependsOn: task.dependsOn.map((title) => ids.get(title)!), __id: ids.get(task.title)! }));
  }

  private async propose(goal: string, chief: Bot): Promise<Array<ProposedTask & { __id: string }>> {
    let plan = await this.generatePlan(goal, chief);
    if (fullySerial(plan)) {
      console.warn("[planner] Fully serial plan detected; requesting one parallelism re-plan.");
      plan = await this.generatePlan(goal, chief,
        "The previous plan unnecessarily serialized every work task. Re-plan so tasks that do not need one another's outputs have no dependency edges and run in parallel. Preserve only real data dependencies, and keep one final consolidation task dependent on all work tasks.", 1);
      if (fullySerial(plan)) throw new InputError("Planner returned a fully serial plan after one parallelism re-plan.");
    }
    return this.validatePlan(plan);
  }

  private async createTasks(goalId: string, goalContext: string, proposed: ProposedTask[]): Promise<TaskRecord[]> {
    const withIds = proposed as Array<ProposedTask & { __id: string }>;
    // Dependencies have already been converted to task IDs during proposal.
    return this.engine.create(withIds.map((task) => ({ id: task.__id, goalId, goalContext, title: task.title,
      instructions: task.instructions, expectedOutput: task.expectedOutput, agentId: task.agentId,
      dependsOn: task.dependsOn, requiresApproval: true, timeoutMs: task.isFinalConsolidation ? undefined : researchTimeoutMs(task.title) })));
  }

  async createGoal(goal: string): Promise<GoalView> {
    const cleanGoal = goal.trim();
    if (!cleanGoal || cleanGoal.length > 20_000) throw new InputError("Goal must be between 1 and 20,000 characters.");
    const chief = await this.chief();
    const proposed = await this.propose(cleanGoal, chief);
    const id = randomUUID();
    const tasks = await this.createTasks(id, cleanGoal, proposed);
    const consolidationIndex = proposed.findIndex((task) => task.isFinalConsolidation);
    const plan: GoalPlan = { id, goal: cleanGoal, chiefBotId: chief.id, taskIds: tasks.map((task) => task.id),
      consolidationTaskId: tasks[consolidationIndex]?.id, status: "pending-approval", instructionHistory: [] };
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
    await this.engine.approveMany(plan.taskIds.filter((taskId) => taskId !== plan.consolidationTaskId));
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
    const goalContext = `${plan.goal}\n\nNew user instruction: ${cleanInstruction}`;
    const proposed = await this.propose(goalContext, chief);
    for (const taskId of plan.taskIds) {
      const task = await this.engine.get(taskId);
      if (task && !isTerminal(task.status)) await this.engine.cancel(taskId);
    }
    const added = await this.createTasks(id, goalContext, proposed);
    const consolidationIndex = proposed.findIndex((task) => task.isFinalConsolidation);
    const updated: GoalPlan = { ...plan, deliverableTaskId: undefined, consolidationTaskId: added[consolidationIndex]?.id,
      taskIds: [...plan.taskIds, ...added.map((task) => task.id)], status: "pending-approval",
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
      if (!plan) return;
      if (plan.deliverableTaskId) {
        const deliverable = await this.engine.get(plan.deliverableTaskId);
        if (!deliverable || !isTerminal(deliverable.status)) return;
        const status = deliverable.status === "succeeded" ? (plan.status === "partial" ? "partial" : "complete") : "partial";
        if (plan.status !== status) await this.store.set({ ...plan, status });
        return;
      }
      let tasks = await Promise.all(plan.taskIds.map((taskId) => this.engine.get(taskId)));
      const byId = new Map(tasks.filter((task): task is TaskRecord => Boolean(task)).map((task) => [task.id, task]));
      const workTasks = tasks.filter((task): task is TaskRecord => Boolean(task && task.id !== plan.consolidationTaskId));
      for (const task of workTasks) {
        if (task?.status === "blocked" && task.dependsOn.some((dependency) => {
          const prerequisite = byId.get(dependency);
          return prerequisite && ["failed", "cancelled", "timed-out"].includes(prerequisite.status);
        })) await this.engine.cancel(task.id);
      }
      tasks = await Promise.all(plan.taskIds.map((taskId) => this.engine.get(taskId)));
      const refreshedWork = tasks.filter((task): task is TaskRecord => Boolean(task && task.id !== plan.consolidationTaskId));
      if (refreshedWork.some((task) => !isTerminal(task.status))) {
        return;
      }
      const chief = (await this.bots()).find((bot) => bot.id === plan.chiefBotId);
      if (!chief) return;
      const successful = refreshedWork.filter((task) => task.status === "succeeded");
      const missing = refreshedWork.filter((task) => task.status !== "succeeded");
      const prompt = [
        `Assemble a final deliverable for this goal: ${plan.goal}`,
        "Use only the completed task outputs below. Never invent absent facts. State clearly which parts are missing and why.",
        ...successful.map((task) => `COMPLETED — ${task.title}\n${task.output ?? "(no output)"}`),
        ...missing.map((task) => `MISSING — ${task.title}\nStatus: ${task.status}. Error: ${task.error ?? "No output available."}`),
      ].join("\n\n");
      const consolidation = plan.consolidationTaskId ? await this.engine.get(plan.consolidationTaskId) : null;
      if (!missing.length && consolidation && consolidation.status === "pending-approval") {
        await this.engine.patch(consolidation.id, { title: prompt });
        await this.store.set({ ...plan, deliverableTaskId: consolidation.id, status: "running" });
        await this.engine.approve(consolidation.id);
        return;
      }
      if (consolidation && !isTerminal(consolidation.status)) await this.engine.cancel(consolidation.id);
      const [deliverable] = await this.engine.create([{ goalId: id, title: prompt, agentId: chief.id, requiresApproval: false }]);
      await this.store.set({ ...plan, deliverableTaskId: deliverable.id, status: missing.length ? "partial" : "running" });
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
      if (!plan) return;
      await this.finalizeIfReady(id);
      const after = await this.store.get(id);
      if (!after || (after.deliverableTaskId && (after.status === "complete" || after.status === "partial"))) return;
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
  }
}

function isTerminal(status: TaskStatus): boolean { return status === "succeeded" || status === "failed" || status === "cancelled" || status === "timed-out"; }

let productionPlanner: ChiefPlanner | undefined;
export function chiefPlanner() { productionPlanner ??= new ChiefPlanner(); return productionPlanner; }
