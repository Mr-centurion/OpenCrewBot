import { randomUUID } from "node:crypto";
import type { Client } from "@libsql/client";
import type { TaskEvent, TaskRecord, TaskStatus } from "@/lib/shared/types";
import { db, getBot, persistTask, readTaskRows } from "./db";

export interface CreateTaskInput {
  id?: string;
  goalId?: string;
  title: string;
  instructions?: string;
  expectedOutput?: string;
  goalContext?: string;
  agentId: string;
  conversationId?: string;
  dependsOn?: string[];
  requiresApproval?: boolean;
  maxRetries?: number;
  timeoutMs?: number;
}

export interface TaskExecutor {
  (task: TaskRecord, context: { signal: AbortSignal; actionCount: number; onActionStarted: (unsafe: boolean) => Promise<void>;
    onApprovalRequired: (toolCallId: string) => Promise<void>; onApprovalResolved: (toolCallId: string, approved: boolean) => Promise<void>; retryReminder?: string }): Promise<string>;
}

const transitions: Record<TaskStatus, readonly TaskStatus[]> = {
  "pending-approval": ["queued", "cancelled"],
  queued: ["blocked", "running", "cancelled"],
  blocked: ["queued", "cancelled"],
  running: ["awaiting-approval", "succeeded", "failed", "cancelled", "timed-out", "queued"],
  "awaiting-approval": ["running", "failed", "cancelled", "timed-out"],
  succeeded: [],
  failed: ["queued", "pending-approval", "cancelled"],
  cancelled: [],
  "timed-out": ["queued", "pending-approval", "cancelled"],
};

export function canTransition(from: TaskStatus, to: TaskStatus): boolean { return transitions[from].includes(to); }

export class TaskRepository {
  private readonly taskLocks = new Map<string, Promise<void>>();
  constructor(private readonly clientPromise: Promise<Client> = db(), private readonly now: () => string = () => new Date().toISOString()) {}

  private async client() { return this.clientPromise; }
  private async withTaskLock<T>(id: string, work: () => Promise<T>): Promise<T> {
    const previous = this.taskLocks.get(id) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => { release = resolve; });
    this.taskLocks.set(id, current);
    await previous;
    try { return await work(); }
    finally { release(); if (this.taskLocks.get(id) === current) this.taskLocks.delete(id); }
  }
  async get(id: string): Promise<TaskRecord | null> { return (await this.list()).find((task) => task.id === id) ?? null; }
  async list(): Promise<TaskRecord[]> { return readTaskRows(await this.client()); }

  async history(taskId: string): Promise<TaskEvent[]> {
    const result = await (await this.client()).execute({
      sql: "SELECT id, task_id, timestamp, from_status, to_status, reason FROM task_events WHERE task_id = ? ORDER BY id",
      args: [taskId],
    });
    return result.rows.map((row) => ({ id: Number(row.id), taskId: String(row.task_id), timestamp: String(row.timestamp),
      from: row.from_status === null ? null : String(row.from_status) as TaskStatus,
      to: String(row.to_status) as TaskStatus, reason: String(row.reason) }));
  }

  private async event(taskId: string, from: TaskStatus | null, to: TaskStatus, reason: string): Promise<void> {
    await (await this.client()).execute({ sql: "INSERT INTO task_events (task_id, timestamp, from_status, to_status, reason) VALUES (?, ?, ?, ?, ?)",
      args: [taskId, this.now(), from, to, reason] });
  }

  async note(taskId: string, reason: string): Promise<void> {
    const task = await this.get(taskId);
    if (task) await this.event(taskId, task.status, task.status, reason);
  }

  async createMany(inputs: CreateTaskInput[]): Promise<TaskRecord[]> {
    if (!inputs.length) throw new Error("At least one task is required.");
    const existing = await this.list();
    const existingById = new Map(existing.map((task) => [task.id, task]));
    const proposed = inputs.map((input) => ({ ...input, id: input.id ?? randomUUID() }));
    const ids = new Set<string>();
    for (const input of proposed) {
      if (existingById.has(input.id) || ids.has(input.id)) throw new Error(`Task id already exists: ${input.id}`);
      ids.add(input.id);
      if (!input.title.trim() || !input.agentId.trim()) throw new Error("Task title and agentId are required.");
      if (!Number.isFinite(input.timeoutMs ?? 120_000) || (input.timeoutMs ?? 120_000) < 1) throw new Error("timeoutMs must be positive.");
      if (!Number.isInteger(input.maxRetries ?? 2) || (input.maxRetries ?? 2) < 0 || (input.maxRetries ?? 2) > 2) throw new Error("maxRetries must be between 0 and 2.");
      if (new Set(input.dependsOn ?? []).size !== (input.dependsOn ?? []).length) throw new Error("A task cannot list a dependency more than once.");
    }
    const allIds = new Set([...existingById.keys(), ...ids]);
    for (const input of proposed) for (const dep of input.dependsOn ?? []) if (!allIds.has(dep)) throw new Error(`Missing dependency: ${dep}`);

    const edges = new Map(existing.map((task) => [task.id, task.dependsOn]));
    for (const input of proposed) edges.set(input.id, input.dependsOn ?? []);
    const visiting = new Set<string>();
    const visited = new Set<string>();
    const visit = (id: string) => {
      if (visiting.has(id)) throw new Error("Task dependencies contain a cycle.");
      if (visited.has(id)) return;
      visiting.add(id);
      for (const dep of edges.get(id) ?? []) visit(dep);
      visiting.delete(id); visited.add(id);
    };
    for (const id of ids) visit(id);

    const now = this.now();
    const records = proposed.map((input): TaskRecord => {
      const deps = input.dependsOn ?? [];
      const allSucceeded = deps.every((id) => existingById.get(id)?.status === "succeeded");
      // A new prerequisite cannot be complete yet, so dependent tasks remain blocked.
      const status: TaskStatus = input.requiresApproval ? "pending-approval" : deps.length && !allSucceeded ? "blocked" : "queued";
      return { id: input.id!, goalId: input.goalId, title: input.title.trim(), agentId: input.agentId,
        instructions: input.instructions?.trim() || `Complete the task: ${input.title.trim()}.`,
        expectedOutput: input.expectedOutput?.trim() || "A clear, complete result that directly addresses the task.",
        goalContext: input.goalContext,
        conversationId: input.conversationId ?? `task:${input.id}`, dependsOn: deps, status, createdAt: now,
        startedAt: null, finishedAt: null, output: null, error: null, retryCount: 0, maxRetries: input.maxRetries ?? 2,
        timeoutMs: input.timeoutMs ?? 120_000, requiresApproval: input.requiresApproval ?? false,
        cancelRequested: false, actionCount: 0, hasUnsafeAction: false, nextAttemptAt: null };
    });
    for (const task of records) {
      await persistTask(await this.client(), task);
      await this.event(task.id, null, task.status, task.status === "blocked" ? "Waiting for dependencies." : task.status === "pending-approval" ? "Task requires approval before starting." : "Task created.");
    }
    return records;
  }

  async transition(id: string, status: TaskStatus, reason: string, patch: Partial<TaskRecord> = {}): Promise<TaskRecord> {
    return this.withTaskLock(id, async () => {
      const task = await this.get(id);
      if (!task) throw new Error("Task not found.");
      if (!canTransition(task.status, status)) throw new Error(`Illegal task transition: ${task.status} -> ${status}.`);
      const terminal = ["succeeded", "failed", "cancelled", "timed-out"].includes(status);
      const next: TaskRecord = { ...task, ...patch, status,
        startedAt: status === "running" ? (task.startedAt ?? patch.startedAt ?? this.now()) : task.startedAt,
        finishedAt: terminal ? (patch.finishedAt ?? this.now()) : null };
      await persistTask(await this.client(), next);
      await this.event(id, task.status, status, reason);
      return next;
    });
  }

  async patch(id: string, patch: Partial<TaskRecord>): Promise<TaskRecord> {
    return this.withTaskLock(id, async () => {
      const task = await this.get(id);
      if (!task) throw new Error("Task not found.");
      const next = { ...task, ...patch };
      await persistTask(await this.client(), next);
      return next;
    });
  }

  async recordAction(id: string, unsafe: boolean): Promise<void> {
    await this.withTaskLock(id, async () => {
      const task = await this.get(id);
      if (!task) throw new Error("Task not found.");
      await persistTask(await this.client(), { ...task, actionCount: task.actionCount + 1, hasUnsafeAction: task.hasUnsafeAction || unsafe });
    });
  }

  async approve(id: string): Promise<TaskRecord> {
    return this.transition(id, "queued", "Task approved by the user.", { requiresApproval: false, cancelRequested: false,
      actionCount: 0, hasUnsafeAction: false, error: null, nextAttemptAt: null });
  }

  async retry(id: string): Promise<TaskRecord> {
    const task = await this.get(id);
    if (!task) throw new Error("Task not found.");
    if (task.retryCount >= task.maxRetries) throw new Error("Task retry limit reached.");
    const status = task.hasUnsafeAction ? "pending-approval" : "queued";
    return this.transition(id, status, task.hasUnsafeAction ? "Retry requires fresh approval after an external or sensitive action." : "Task manually retried.",
      { retryCount: task.retryCount + 1, requiresApproval: task.hasUnsafeAction, error: null, nextAttemptAt: null,
        actionCount: 0, hasUnsafeAction: false, cancelRequested: false });
  }

  async cancel(id: string): Promise<TaskRecord> {
    return this.withTaskLock(id, async () => {
      const task = await this.get(id);
      if (!task) throw new Error("Task not found.");
      if (task.status === "running" || task.status === "awaiting-approval") {
        const next = { ...task, cancelRequested: true };
        await persistTask(await this.client(), next);
        return next;
      }
      if (!canTransition(task.status, "cancelled")) throw new Error(`Illegal task transition: ${task.status} -> cancelled.`);
      const next = { ...task, status: "cancelled" as const, cancelRequested: true, finishedAt: this.now() };
      await persistTask(await this.client(), next);
      await this.event(id, task.status, "cancelled", "Task cancelled by the user.");
      return next;
    });
  }

  async recoverInterrupted(): Promise<void> {
    for (const task of await this.list()) {
      if (task.status === "awaiting-approval") {
        await this.transition(task.id, "failed", "Approval wait was interrupted by a server restart; the pending action was not resumed.", {
          error: "Approval wait ended during restart. Review the task and start it again if needed.",
        });
        continue;
      }
      if (task.status !== "running") continue;
      if (task.cancelRequested) {
        await this.transition(task.id, "cancelled", "Task cancellation was pending when the process stopped.", { error: "Task cancelled." });
      } else if (task.hasUnsafeAction) {
        if (task.retryCount < task.maxRetries) {
          await this.transition(task.id, "pending-approval", "Interrupted by restart after an external or sensitive action; fresh approval required.",
            { requiresApproval: true, error: "Interrupted during an action; outcome may be uncertain.", retryCount: task.retryCount + 1, startedAt: task.startedAt });
        } else {
          await this.transition(task.id, "failed", "Interrupted after an unsafe action and no retries remain.", { error: "Interrupted during an action; retry limit reached." });
        }
      } else if (task.retryCount < task.maxRetries && !task.cancelRequested) {
        await this.transition(task.id, "queued", "Interrupted by restart; safe retry scheduled.",
          { retryCount: task.retryCount + 1, error: "Interrupted by a server restart.", nextAttemptAt: null });
      } else {
        await this.transition(task.id, task.cancelRequested ? "cancelled" : "failed", "Interrupted by restart; no safe retries remain.",
          { error: "Interrupted by a server restart." });
      }
    }
  }
}

export class RetryableTaskError extends Error {}

export function isQuestionOnlyOutput(output: string): boolean {
  const text = output.trim().replace(/^(?:[-*+]\s+|>\s*)/gm, "").trim();
  if (!text) return true;
  const sentences = text.split(/(?<=[.!?])\s+/).filter(Boolean);
  return sentences.length > 0 && sentences.every((sentence) => sentence.trim().endsWith("?"));
}

function retryable(error: unknown): boolean {
  return error instanceof RetryableTaskError || (error instanceof Error && /ECONNRESET|ETIMEDOUT|429|rate limit|temporarily unavailable|fetch failed/i.test(error.message));
}

interface TaskEngineOptions {
  repository: TaskRepository;
  executor: TaskExecutor;
  concurrency?: number;
  now?: () => string;
  backoffMs?: (retryCount: number) => number;
}

export class TaskEngine {
  private readonly repository: TaskRepository;
  private readonly executor: TaskExecutor;
  private readonly concurrency: number;
  private readonly now: () => string;
  private readonly backoffMs: (retryCount: number) => number;
  private readonly active = new Map<string, { controller: AbortController; cancel: () => void; promise: Promise<void>; awaitingApproval: boolean }>();
  private pumpPromise: Promise<void> | null = null;
  private loop: Promise<void> | null = null;
  private stopping = false;

  constructor(options: TaskEngineOptions) {
    this.repository = options.repository;
    this.executor = options.executor;
    const configuredConcurrency = options.concurrency ?? Number(process.env.OPENCREWBOT_TASK_CONCURRENCY ?? 3);
    this.concurrency = Number.isInteger(configuredConcurrency) && configuredConcurrency > 0 ? configuredConcurrency : 3;
    this.now = options.now ?? (() => new Date().toISOString());
    this.backoffMs = options.backoffMs ?? ((retryCount) => Math.min(1000 * 2 ** Math.max(0, retryCount - 1), 30_000));
  }

  async create(inputs: CreateTaskInput[]): Promise<TaskRecord[]> { return this.repository.createMany(inputs); }
  async get(id: string) { return this.repository.get(id); }
  async list() { return this.repository.list(); }
  async history(id: string) { return this.repository.history(id); }
  async patch(id: string, patch: Partial<TaskRecord>) { return this.repository.patch(id, patch); }
  async approve(id: string) { const task = await this.repository.approve(id); void this.runAvailable(); return task; }
  async approveMany(ids: string[]) {
    const approved = [];
    for (const id of ids) {
      const task = await this.repository.get(id);
      if (task?.status === "pending-approval") approved.push(await this.repository.approve(id));
    }
    void this.runAvailable();
    return approved;
  }
  async retry(id: string) { const task = await this.repository.retry(id); void this.runAvailable(); return task; }

  async cancel(id: string): Promise<TaskRecord> {
    const task = await this.repository.cancel(id);
    if (task.status === "running" || task.status === "awaiting-approval") {
      const active = this.active.get(id);
      active?.cancel();
      if (active) await active.promise;
    }
    return (await this.repository.get(id)) ?? task;
  }

  async recoverInterrupted(): Promise<void> { await this.repository.recoverInterrupted(); }

  async runAvailable(): Promise<void> {
    if (this.pumpPromise) return this.pumpPromise;
    this.pumpPromise = this.pump().finally(() => { this.pumpPromise = null; });
    return this.pumpPromise;
  }

  private async pump(): Promise<void> {
    while (true) {
      const tasks = await this.repository.list();
      const byId = new Map(tasks.map((task) => [task.id, task]));
      for (const task of tasks) {
        if (task.status !== "queued" && task.status !== "blocked") continue;
        const dependencies = task.dependsOn.map((id) => byId.get(id));
        const ready = dependencies.every((dependency) => dependency?.status === "succeeded");
        if (!ready && task.status === "queued") await this.repository.transition(task.id, "blocked", "A prerequisite is not complete.");
        else if (ready && task.status === "blocked") await this.repository.transition(task.id, "queued", "All prerequisites succeeded.");
      }
      const refreshed = await this.repository.list();
      const slots = this.concurrency - this.active.size;
      const candidates = refreshed.filter((task) => task.status === "queued" && !this.active.has(task.id)
        && (!task.nextAttemptAt || task.nextAttemptAt <= this.now())
        && task.dependsOn.every((id) => refreshed.find((item) => item.id === id)?.status === "succeeded"));
      for (const task of candidates.slice(0, Math.max(0, slots))) this.launch(task);

      const active = [...this.active.values()];
      if (!active.length || active.every((entry) => entry.awaitingApproval)) return;
      await Promise.race([
        Promise.race(active.map((entry) => entry.promise)),
        new Promise((resolve) => setTimeout(resolve, 25)),
      ]);
    }
  }

  private launch(task: TaskRecord): Promise<void> {
    const controller = new AbortController();
    let resolveCancelled!: () => void;
    const cancelled = new Promise<void>((resolve) => { resolveCancelled = resolve; });
    const promise = this.execute(task, controller, cancelled).finally(() => { this.active.delete(task.id); });
    this.active.set(task.id, { controller, cancel: () => { controller.abort(); resolveCancelled(); }, promise, awaitingApproval: false });
    return promise;
  }

  private async execute(task: TaskRecord, controller: AbortController, cancelled: Promise<void>): Promise<void> {
    const current = await this.repository.get(task.id);
    if (!current || current.cancelRequested || controller.signal.aborted) {
      if (current && current.status === "running") await this.repository.transition(task.id, "cancelled", "Cancellation requested before execution.", { cancelRequested: true });
      return;
    }
    const running = await this.repository.transition(task.id, "running", "Task worker started.", { error: null, cancelRequested: false });
    let remainingMs = running.timeoutMs;
    let timerStartedAt = 0;
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    let resolveTimeout!: () => void;
    const taskTimeout = new Promise<"timeout">((resolve) => {
      resolveTimeout = () => resolve("timeout");
    });
    const startTimer = () => {
      timerStartedAt = Date.now();
      timeoutHandle = setTimeout(resolveTimeout, remainingMs);
    };
    const pauseTimer = () => {
      if (timeoutHandle) clearTimeout(timeoutHandle);
      timeoutHandle = undefined;
      remainingMs = Math.max(1, remainingMs - (Date.now() - timerStartedAt));
    };
    const pendingApprovals = new Set<string>();
    let rejectedApprovalCount = 0;
    startTimer();
    const executeOnce = (retryReminder?: string) => Promise.resolve().then(() => this.executor(running, {
      signal: controller.signal,
      actionCount: running.actionCount,
      onActionStarted: (unsafe) => this.repository.recordAction(running.id, unsafe),
      onApprovalRequired: async (toolCallId) => {
        if (pendingApprovals.has(toolCallId)) return;
        if (!pendingApprovals.size) pauseTimer();
        pendingApprovals.add(toolCallId);
        const active = this.active.get(running.id);
        if (active) active.awaitingApproval = true;
        const latest = await this.repository.get(running.id);
        if (latest?.status === "running") await this.repository.transition(running.id, "awaiting-approval", `Waiting for approval of tool call ${toolCallId}.`);
      },
      onApprovalResolved: async (toolCallId, approved) => {
        pendingApprovals.delete(toolCallId);
        if (!approved) {
          rejectedApprovalCount += 1;
          await this.repository.note(running.id, `User rejected tool call ${toolCallId}; the action was not executed.`);
        }
        if (pendingApprovals.size) return;
        const active = this.active.get(running.id);
        if (active) active.awaitingApproval = false;
        const latest = await this.repository.get(running.id);
        if (latest?.status === "awaiting-approval" && !latest.cancelRequested) {
          await this.repository.transition(running.id, "running", "Approval decision received; task resumed.");
          startTimer();
        }
      },
      retryReminder,
    })).then((output) => ({ kind: "success" as const, output }), (error: unknown) => ({ kind: "error" as const, error }));
    let result = await Promise.race([executeOnce(), taskTimeout, cancelled.then(() => "cancelled" as const)]);
    if (result !== "timeout" && result !== "cancelled" && result.kind === "success" && isQuestionOnlyOutput(result.output)) {
      const latest = await this.repository.get(task.id);
      if (!latest?.hasUnsafeAction && !controller.signal.aborted) {
        await this.repository.note(task.id, "Task returned an empty or question-only response; retrying once with an instruction to proceed.");
        result = await Promise.race([executeOnce("The prior response was empty or only asked a question. Do not ask clarifying questions; make reasonable assumptions, state them, and complete the task."), taskTimeout, cancelled.then(() => "cancelled" as const)]);
        if (result !== "timeout" && result !== "cancelled" && result.kind === "success" && isQuestionOnlyOutput(result.output)) {
          result = { kind: "error", error: new Error("Task output remained empty or question-only after one retry.") };
        }
      } else {
        result = { kind: "error", error: new Error("Task output was empty or question-only after an external or sensitive action; retry requires fresh approval.") };
      }
    }
    if (timeoutHandle) clearTimeout(timeoutHandle);
    if (result === "timeout") {
      controller.abort();
      const latest = await this.repository.get(task.id);
      if (latest?.status === "running" || latest?.status === "awaiting-approval") {
        const timedOut = await this.repository.transition(task.id, "timed-out", `Task exceeded ${running.timeoutMs}ms.`, { error: "Task timed out." });
        if (!timedOut.hasUnsafeAction && timedOut.retryCount < timedOut.maxRetries) await this.autoRetry(timedOut);
      }
      return;
    }
    if (result === "cancelled" || controller.signal.aborted) {
      const latest = await this.repository.get(task.id);
      if (latest?.status === "running" || latest?.status === "awaiting-approval") await this.repository.transition(task.id, "cancelled", "Task cancellation stopped further tool execution.", { cancelRequested: true, error: "Task cancelled." });
      return;
    }
    const latest = await this.repository.get(task.id);
    if (!latest || (latest.status !== "running" && latest.status !== "awaiting-approval")) return;
    if (result.kind === "success") {
      const rejectionNote = "A requested tool action was rejected by the user and was not executed.";
      const output = rejectedApprovalCount && !/rejected.*action|action.*rejected/i.test(result.output)
        ? `${result.output.trim()}\n\nNote: ${rejectionNote}` : result.output;
      await this.repository.transition(task.id, "succeeded", "Task completed.", { output, error: null });
      return;
    }
    const message = result.error instanceof Error ? result.error.message : String(result.error);
    const failed = await this.repository.transition(task.id, "failed", `Task failed: ${message}`, { error: message });
    if (failed.hasUnsafeAction) {
      await this.repository.transition(task.id, "pending-approval", "Retry paused because an external or sensitive action may have run.", { requiresApproval: true });
    } else if (retryable(result.error) && failed.retryCount < failed.maxRetries) await this.autoRetry(failed);
  }

  private async autoRetry(task: TaskRecord): Promise<void> {
    const nextAttemptAt = new Date(Date.parse(this.now()) + this.backoffMs(task.retryCount + 1)).toISOString();
    await this.repository.transition(task.id, "queued", "Retrying a classified safe failure with backoff.", {
      retryCount: task.retryCount + 1, nextAttemptAt, error: task.error, actionCount: 0, hasUnsafeAction: false,
    });
  }

  start(pollMs = 250): void {
    if (this.loop) return;
    this.stopping = false;
    this.loop = (async () => {
      while (!this.stopping) {
        await this.runAvailable().catch(() => {});
        if (!this.stopping) await new Promise((resolve) => setTimeout(resolve, pollMs));
      }
    })().finally(() => { this.loop = null; });
  }

  async stop(): Promise<void> {
    this.stopping = true;
    for (const active of this.active.values()) active.cancel();
    await this.loop;
    await Promise.all([...this.active.values()].map((active) => active.promise));
  }
}

let productionEngine: TaskEngine | undefined;

export function buildTaskPrompt(task: Pick<TaskRecord, "goalContext" | "title" | "instructions" | "expectedOutput">, dependencies: Array<Pick<TaskRecord, "title" | "output" | "status">>, retryReminder?: string): string {
  const completed = dependencies.filter((dependency) => dependency.status === "succeeded");
  return [
    `FULL GOAL:\n${task.goalContext?.trim() || "No goal context was stored for this legacy task."}`,
    `TASK:\n${task.title}`,
    `INSTRUCTIONS:\n${task.instructions}`,
    `EXPECTED OUTPUT FORMAT:\n${task.expectedOutput}`,
    `COMPLETED DEPENDENCY OUTPUTS:\n${completed.length ? completed.map((dependency) => `--- ${dependency.title} ---\n${dependency.output ?? "(no output)"}`).join("\n\n") : "None."}`,
    "Do not ask clarifying questions. Make reasonable assumptions, state them, and complete the task. Cite sources (URLs) for factual claims when you used search.",
    retryReminder ? `RETRY REMINDER:\n${retryReminder}` : "",
  ].filter(Boolean).join("\n\n");
}

async function runTaskTurn(task: TaskRecord, context: { signal: AbortSignal; actionCount: number; onActionStarted: (unsafe: boolean) => Promise<void>;
  onApprovalRequired: (toolCallId: string) => Promise<void>; onApprovalResolved: (toolCallId: string, approved: boolean) => Promise<void>; retryReminder?: string }): Promise<string> {
  const { runTurn } = await import("./runtime");
  const bot = await getBot(task.agentId);
  if (!bot) throw new Error(`Assigned agent ${task.agentId} no longer exists.`);
  const dependencies = await Promise.all(task.dependsOn.map((dependencyId) => taskEngine().get(dependencyId)));
  const reply = await runTurn({ bot, conversationId: task.conversationId,
    content: buildTaskPrompt(task, dependencies.filter((dependency): dependency is TaskRecord => Boolean(dependency)), context.retryReminder), taskId: task.id,
    actionCount: context.actionCount, signal: context.signal, onActionStarted: context.onActionStarted,
    onApprovalRequired: context.onApprovalRequired, onApprovalResolved: context.onApprovalResolved });
  if (!reply) throw new Error("Task turn was cancelled before it started.");
  if (reply.status === "error") {
    const message = reply.error ?? "Agent turn failed.";
    if (/ECONNRESET|ETIMEDOUT|429|rate limit|temporarily unavailable|fetch failed/i.test(message)) throw new RetryableTaskError(message);
    throw new Error(message);
  }
  if (reply.status === "stopped") throw new Error("Agent turn was stopped.");
  return reply.parts.filter((part) => part.kind === "text").map((part) => (part as { text: string }).text).join("\n");
}

export function taskEngine(): TaskEngine {
  productionEngine ??= new TaskEngine({ repository: new TaskRepository(), executor: runTaskTurn });
  return productionEngine;
}
export function startTaskWorker(): void { taskEngine().start(); }
