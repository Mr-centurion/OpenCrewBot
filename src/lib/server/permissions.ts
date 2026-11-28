import { writeAuditEntry } from "./db";

export type PermissionLevel = "ask-first" | "controlled" | "full";
export type ActionDecision = "allow" | "deny" | "needs-approval";

export interface ActionRequest {
  actor: "agent" | "user";
  botId: string;
  conversationId: string;
  taskId?: string;
  toolId: string;
  category: string;
  argsSummary: string;
  sensitive?: boolean;
  external?: boolean;
  approved?: boolean;
}

export interface BotPolicy {
  permissionLevel: PermissionLevel;
  registeredToolIds: readonly string[];
  allowedToolIds?: readonly string[];
  deniedToolIds?: readonly string[];
  maxActionsPerRun?: number;
  actionsUsed?: number;
}

export interface Decision { decision: ActionDecision; reason: string }
export interface AuditEntry {
  timestamp: string;
  actor: ActionRequest["actor"];
  bot: string;
  tool: string;
  decision: ActionDecision;
  approver: string | null;
  outcome: string;
  conversation: string;
  argsSummary: string;
}

interface TaskExecutionContext {
  taskId: string;
  actionsUsed: number;
  signal: AbortSignal;
  onActionStarted: (unsafe: boolean) => Promise<void>;
}

export interface ToolMetadata { category: string; sensitive: boolean; external: boolean }
const toolMetadata = new Map<string, ToolMetadata>();
const approvedCalls = new Set<string>();
const taskContexts = new Map<string, TaskExecutionContext>();
const GATED_TOOL = Symbol.for("opencrewbot.permissions.gated-tool");
export function registerToolMetadata(toolId: string, metadata: ToolMetadata): void { toolMetadata.set(toolId, metadata); }
export function registeredToolMetadata(toolId: string): ToolMetadata | undefined { return toolMetadata.get(toolId); }
export function registeredTools(): Array<[string, ToolMetadata]> { return [...toolMetadata.entries()]; }
export function isGatedTool(tool: unknown): boolean { return Boolean(tool && (tool as Record<PropertyKey, unknown>)[GATED_TOOL]); }
export function assertAgentToolRegistry(toolsets: readonly Record<string, unknown>[]): string[] {
  const names = toolsets.flatMap((tools) => Object.entries(tools).map(([id, tool]) => {
    if (!registeredToolMetadata(id)) throw new Error(`Agent tool ${id} has no permission metadata.`);
    if (!isGatedTool(tool)) throw new Error(`Agent tool ${id} is not wrapped by executeGated.`);
    return id;
  }));
  return names;
}
export function bindTaskExecutionContext(
  threadId: string,
  context: Omit<TaskExecutionContext, "actionsUsed"> & { actionsUsed: number },
): () => void {
  taskContexts.set(threadId, { ...context });
  return () => { if (taskContexts.get(threadId)?.taskId === context.taskId) taskContexts.delete(threadId); };
}
export function recordApproval(toolCallId: string, approved: boolean): void {
  if (approved) approvedCalls.add(toolCallId); else approvedCalls.delete(toolCallId);
}
export function consumeApproval(toolCallId?: string): boolean {
  if (!toolCallId || !approvedCalls.has(toolCallId)) return false;
  approvedCalls.delete(toolCallId);
  return true;
}

export async function recordApprovalDecision(input: {
  toolCallId: string; approved: boolean; botId: string; conversationId: string;
  toolId: string; approver: string; argsSummary?: string;
}): Promise<void> {
  recordApproval(input.toolCallId, input.approved);
  await writeAuditEntry({
    timestamp: new Date().toISOString(), actor: "user", bot: input.botId, tool: input.toolId,
    decision: input.approved ? "allow" : "deny", approver: input.approver,
    outcome: input.approved ? "approved" : "rejected", conversation: input.conversationId,
    argsSummary: redactSummary(input.argsSummary ?? "{}"),
  });
}

export function wrapTool<T extends { execute?: (...args: any[]) => any }>(
  toolId: string,
  tool: T,
  metadata: ToolMetadata | undefined,
  policy: BotPolicy,
  identity: { botId: string; conversationId?: string },
): T {
  if (isGatedTool(tool)) return tool;
  const executor = tool.execute;
  const wrapped = {
    ...tool,
    [GATED_TOOL]: true,
    execute: async (args: unknown, context: any) => executeGated({
      actor: "agent", botId: identity.botId,
      conversationId: String(context?.agent?.threadId ?? identity.conversationId ?? "unknown"),
      toolId, category: metadata?.category ?? "unknown", argsSummary: JSON.stringify(args),
      sensitive: metadata?.sensitive, external: metadata?.external,
      approved: consumeApproval(context?.agent?.toolCallId),
    }, () => {
      if (!executor) throw new Error(`Tool ${toolId} has no executor.`);
      return executor.call(tool, args, context);
    }, policy),
  };
  return wrapped as T;
}

const scrub = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(scrub);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) =>
      [/pass(word)?|secret|token|api.?key|authorization|credential|cookie/i.test(k) ? "[REDACTED]" : k,
        /pass(word)?|secret|token|api.?key|authorization|credential|cookie/i.test(k) ? "[REDACTED]" : scrub(v)]));
  }
  if (typeof value === "string") return value
    .replace(/\b(?:sk|pk|api|ghp|gho|github_pat|xox[baprs])-[-_A-Za-z0-9]{8,}\b/gi, "[REDACTED]")
    .replace(/Bearer\s+\S+/gi, "Bearer [REDACTED]");
  return value;
};

export function redactSummary(summary: string): string {
  try { return JSON.stringify(scrub(JSON.parse(summary))); }
  catch { return String(scrub(summary)).slice(0, 1000); }
}

export function evaluate(request: ActionRequest, botPolicy: BotPolicy): Decision {
  if (!botPolicy.registeredToolIds.includes(request.toolId)) return { decision: "deny", reason: "Tool is not registered." };
  if (botPolicy.deniedToolIds?.includes(request.toolId)) return { decision: "deny", reason: "Tool is deny-listed." };
  if (request.actor === "user") return { decision: "allow", reason: "User initiated action." };
  const approvalNeeded = Boolean(request.external || request.sensitive);
  if (botPolicy.permissionLevel === "ask-first") {
    if (approvalNeeded && !request.approved) return { decision: "needs-approval", reason: "This action requires approval." };
    return { decision: "allow", reason: "Action is permitted by ask-first policy." };
  }
  if (botPolicy.permissionLevel === "controlled") {
    const inAllowlist = botPolicy.allowedToolIds?.includes(request.toolId) ?? false;
    const underLimit = (botPolicy.actionsUsed ?? 0) < (botPolicy.maxActionsPerRun ?? 0);
    if (inAllowlist && underLimit) return { decision: "allow", reason: "Pre-approved tool is within the run limit." };
    if (request.approved) return { decision: "allow", reason: "Action was approved." };
    return { decision: "needs-approval", reason: "Tool or run limit requires approval." };
  }
  if (botPolicy.permissionLevel === "full") {
    if (!(botPolicy.allowedToolIds?.includes(request.toolId))) return { decision: "deny", reason: "Tool is not on the full-access allowlist." };
    return { decision: "allow", reason: "Tool is on the full-access allowlist." };
  }
  return { decision: "deny", reason: "Unknown permission policy." };
}

export async function executeGated<T>(request: ActionRequest, executor: () => Promise<T> | T, policy: BotPolicy, options: { approved?: boolean; approver?: string; audit?: (entry: AuditEntry) => Promise<void> } = {}): Promise<T> {
  const taskContext = taskContexts.get(request.conversationId);
  const effectiveRequest = {
    ...request,
    taskId: request.taskId ?? taskContext?.taskId,
    argsSummary: redactSummary(request.argsSummary),
    approved: options.approved ?? request.approved,
  };
  const effectivePolicy = taskContext ? { ...policy, actionsUsed: taskContext.actionsUsed } : policy;
  const result: Decision = taskContext?.signal.aborted
    ? { decision: "deny", reason: "Task was cancelled." }
    : evaluate(effectiveRequest, effectivePolicy);
  const audit = options.audit ?? writeAuditEntry;
  const log = async (outcome: string) => audit({
    timestamp: new Date().toISOString(), actor: request.actor, bot: request.botId, tool: request.toolId,
    decision: result.decision, approver: options.approver ?? null, outcome,
    conversation: request.conversationId, argsSummary: effectiveRequest.argsSummary,
  });
  if (result.decision !== "allow") {
    await log(taskContext?.signal.aborted ? "cancelled" : result.decision === "deny" ? "denied" : "approval-required");
    throw new Error(`${result.decision}: ${result.reason}`);
  }
  if (taskContext) {
    // Reserve the action synchronously before yielding so parallel tool calls
    // cannot all pass the same controlled-mode run limit.
    taskContext.actionsUsed += 1;
    await taskContext.onActionStarted(Boolean(request.external || request.sensitive));
    if (taskContext.signal.aborted) throw new Error("Task was cancelled before the action started.");
  }
  await log("started");
  try {
    const value = await executor();
    await log("succeeded");
    return value;
  } catch (error) {
    await log("failed");
    throw error;
  }
}
