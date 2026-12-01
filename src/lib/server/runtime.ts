// The agent harness glue. Mastra's AgentController owns the agent loop,
// sessions, thread history, tool approvals and ask-user suspensions. This file
// gives each bot one controller, each conversation one session, and folds the
// controller's events into the chat messages the UI renders.
import { Agent } from "@mastra/core/agent";
import { AgentController, type AgentControllerEvent, type Session } from "@mastra/core/agent-controller";
import type { MastraBrowser } from "@mastra/core/browser";
import { LibSQLStore } from "@mastra/libsql";
import { Memory } from "@mastra/memory";
import { RequestContext } from "@mastra/core/request-context";
import { randomUUID } from "node:crypto";
import type { Bot, ChatMessage, ConversationId, Part, RouteNote } from "@/lib/shared/types";
import { MASTRA_DB_URL, OWNER_ID, isMock } from "./config";
import { conversationGeneration, getBot, saveMessage, writeAuditEntry } from "./db";
import { writeModelUsage } from "./db";
import { publish } from "./bus";
import { costUsd, findModel } from "./models";
import { createMockModel } from "./mock-model";
import { formatModelError, resolveAgentModel, resolveModelRoute } from "./model-provider";
import { announceLiveView, createSession, releaseSession } from "./browserbase";
import { buildConnectorTools, connectionsVersion } from "./connectors";
import { systemPrompt } from "./prompt";
import { buildTools, toolCategory, toolLabel, toolPreview, toolSources } from "./tools";
import { browserToolMetadata, gateToolset } from "./tools";
import { isGoogleGenerativeLanguageEndpoint } from "./config";
import { toolsForModelProvider } from "./model-tool-schemas";
import { bindTaskExecutionContext, evaluate, recordApprovalDecision, registerToolMetadata, registeredTools, type BotPolicy } from "./permissions";

// ── shared state that must survive Next.js hot reloads ─────────────────

interface BotRuntime {
  signature: string;
  /** The latest saved bot; the system prompt reads it on every model call. */
  holder: { bot: Bot };
  controller: AgentController;
  ready: Promise<void>;
  /** Disconnects the bot's MCP servers. */
  closeConnectors: () => Promise<void>;
}

interface State {
  storage: LibSQLStore;
  runtimes: Map<string, BotRuntime>;
  /** `${conversationId}|${botId}` → live session */
  sessions: Map<string, Session>;
  /** `${conversationId}|${botId}` → tail of that bot's turn queue */
  chains: Map<string, Promise<unknown>>;
  /** conversationId → bots with a turn in flight */
  running: Map<ConversationId, Set<string>>;
  /** `${conversationId}|${botId}` → the turn currently folding events */
  folders: Map<string, TurnFolder>;
  /** conversationId → bumped by Stop, so turns queued before it never start */
  stopEpoch: Map<ConversationId, number>;
}

const g = globalThis as unknown as { __opencrewbotRuntime?: State };
const state: State = (g.__opencrewbotRuntime ??= {
  storage: new LibSQLStore({ id: "opencrewbot-mastra", url: MASTRA_DB_URL }),
  runtimes: new Map(),
  sessions: new Map(),
  chains: new Map(),
  running: new Map(),
  folders: new Map(),
  stopEpoch: new Map(),
});

const key = (conversationId: ConversationId, botId: string) => `${conversationId}|${botId}`;

// ── one controller per bot ──────────────────────────────────────────────

/** Settings that need a new controller when they change. Persona text doesn't:
 * the system prompt is rebuilt from the latest bot on every model call. */
async function signatureOf(bot: Bot): Promise<string> {
  // The model isn't here: it's read from the latest bot on every call, so a
  // model switch applies to the next reply without dropping any sessions.
  // Connections are, along with a version that bumps when any app or server changes.
  return JSON.stringify({
    tools: bot.tools,
    modelProvider: isMock() ? "mock" : resolveModelRoute(bot).primary.providerId,
    model: isMock() ? "mock" : resolveModelRoute(bot).primary.modelId,
    modelFallbacks: isMock() ? [] : resolveModelRoute(bot).fallbacks,
    approval: bot.permissionLevel ?? "ask-first",
    connections: bot.connections,
    connectionsVersion: bot.connections.length ? await connectionsVersion() : 0,
    mock: isMock(),
  });
}

/** A Browserbase cloud browser, reached over CDP. The session starts on the
 * bot's first browser action and is released when its controller closes. */
async function createBrowser(bot: Bot): Promise<MastraBrowser | undefined> {
  if (!bot.tools.browser) return undefined;
  const { AgentBrowser } = await import("@mastra/agent-browser");
  const route = resolveModelRoute(bot);
  const model = isMock() ? undefined : await findModel(route.primary.modelId, route.primary.providerId);
  const browser = new AgentBrowser({
    cdpUrl: () => createSession(bot.id),
    scope: "shared",
    onLaunch: () => announceLiveView(bot.id),
    onClose: () => releaseSession(bot.id),
    // A screenshot comes back as an image, which text-only models can't read.
    excludeTools: model?.vision ? [] : ["browser_screenshot"],
  });
  for (const [id, metadata] of Object.entries(browserToolMetadata())) registerToolMetadata(id, metadata);
  const rawGetTools = browser.getTools.bind(browser);
  browser.getTools = (() => gateToolset(rawGetTools() as any, bot) as any) as typeof browser.getTools;
  return browser as unknown as MastraBrowser;
}

async function buildRuntime(bot: Bot): Promise<BotRuntime> {
  const holder = { bot };
  const memory = new Memory({ storage: state.storage, options: { lastMessages: 40 } });
  const builtIn = buildTools(bot);
  const connectors = await buildConnectorTools(bot, `bot-${bot.id}-${Date.now()}`);
  const capabilities = [...builtIn.capabilities, ...connectors.capabilities];
  const agentTools = { ...connectors.tools, ...builtIn.tools };
  const availableToolIds = Object.keys(agentTools);
  const agent = new Agent({
    id: `bot-${bot.id}`,
    name: bot.name,
    instructions: ({ requestContext }) => systemPrompt(holder.bot, capabilities, builtIn.instructions,
      String(requestContext.getRaw("opencrewbot.taskText") ?? ""), availableToolIds),
    model: () => resolveAgentModel(holder.bot, isMock()),
    tools: toolsForModelProvider(agentTools, !isMock() && isGoogleGenerativeLanguageEndpoint()),
    memory,
  });
  const browser = await createBrowser(bot);
  const controller = new AgentController({
    id: `controller-${bot.id}`,
    agent,
    storage: state.storage,
    modes: [{ id: "chat", name: "Chat", metadata: { default: true } }],
    browser,
    toolCategoryResolver: toolCategory,
    disableBuiltinTools: [
      "submit_plan",
      "task_write",
      "task_update",
      "task_complete",
      "task_check",
      "subagent",
      "ask_user",
    ],
  });
  return { signature: await signatureOf(bot), holder, controller, ready: controller.init(), closeConnectors: connectors.close };
}

function isBotBusy(botId: string): boolean {
  for (const bots of state.running.values()) if (bots.has(botId)) return true;
  return false;
}

async function dropRuntime(botId: string): Promise<void> {
  const runtime = state.runtimes.get(botId);
  if (!runtime) return;
  state.runtimes.delete(botId);
  for (const k of [...state.sessions.keys()]) if (k.endsWith(`|${botId}`)) state.sessions.delete(k);
  await runtime.controller.destroy().catch(() => {});
  await runtime.closeConnectors().catch(() => {});
  await releaseSession(botId);
}

async function runtimeFor(bot: Bot): Promise<BotRuntime> {
  let runtime = state.runtimes.get(bot.id);
  if (runtime && runtime.signature !== (await signatureOf(bot)) && !isBotBusy(bot.id)) {
    await dropRuntime(bot.id);
    runtime = undefined;
  }
  if (!runtime) {
    runtime = await buildRuntime(bot);
    state.runtimes.set(bot.id, runtime);
  }
  runtime.holder.bot = bot;
  await runtime.ready;
  return runtime;
}

async function sessionFor(bot: Bot, conversationId: ConversationId): Promise<Session> {
  const runtime = await runtimeFor(bot);
  const generation = await conversationGeneration(conversationId);
  const threadId = `${conversationId}:${bot.id}:${generation}`;
  const k = key(conversationId, bot.id);
  const cached = state.sessions.get(k);
  if (cached && cached.thread.getId() === threadId) return cached;
  const session = await runtime.controller.createSession({ resourceId: OWNER_ID, scope: conversationId, threadId });
  await session.permissions.setForCategory({ category: "read", policy: "allow" });
  await session.permissions.setForCategory({ category: "other", policy: "deny" });
  await session.permissions.setForCategory({ category: "edit", policy: "deny" });
  await session.permissions.setForCategory({ category: "mcp", policy: "deny" });
  await session.permissions.setForCategory({ category: "execute", policy: "deny" });
  const permissionPolicy: BotPolicy = {
    permissionLevel: bot.permissionLevel ?? "ask-first",
    registeredToolIds: registeredTools().map(([id]) => id),
    allowedToolIds: bot.permissionPolicy?.allowedToolIds ?? [],
    deniedToolIds: bot.permissionPolicy?.deniedToolIds ?? [],
    maxActionsPerRun: bot.permissionPolicy?.maxActionsPerRun ?? 3,
    actionsUsed: bot.permissionPolicy?.maxActionsPerRun ?? 3,
  };
  for (const [toolId, metadata] of registeredTools()) {
    const decision = evaluate({ actor: "agent", botId: bot.id, conversationId, toolId,
      category: metadata.category, argsSummary: "{}", sensitive: metadata.sensitive, external: metadata.external }, permissionPolicy);
    await session.permissions.setForTool({ toolName: toolId, policy: decision.decision === "allow" ? "allow" : decision.decision === "deny" ? "deny" : "ask" });
  }
  state.sessions.set(k, session);
  return session;
}

// ── running state ──────────────────────────────────────────────────────

function setRunning(conversationId: ConversationId, botId: string, on: boolean) {
  const bots = state.running.get(conversationId) ?? new Set<string>();
  if (on) bots.add(botId);
  else bots.delete(botId);
  if (bots.size) state.running.set(conversationId, bots);
  else state.running.delete(conversationId);
  publish({ type: "running", conversationId, botIds: [...bots] });
}

/** Changes whenever Stop is pressed in this conversation. */
export function stopEpochOf(conversationId: ConversationId): number {
  return state.stopEpoch.get(conversationId) ?? 0;
}

export function runningBots(conversationId: ConversationId): string[] {
  return [...(state.running.get(conversationId) ?? [])];
}

// ── folding controller events into one chat message per turn ────────────

class TurnFolder {
  readonly message: ChatMessage;
  private textPart = new Map<string, number>();
  private reasoningPart = new Map<string, number>();
  private toolPart = new Map<string, number>();
  private input = 0;
  private output = 0;
  private botId: string;
  private conversationId: ConversationId;
  private primaryProviderId: string;
  private modelSelections: Array<{ providerId: string; modelId: string }>;
  private hasFallbacks: boolean;
  private usageWrites: Promise<void>[] = [];
  private approvalRegistrations = new Map<string, Promise<void>>();
  private estimatedCost = 0;
  private pricingKnown = true;
  private onApprovalRequired?: (toolCallId: string) => Promise<void>;
  private onApprovalResolved?: (toolCallId: string, approved: boolean) => Promise<void>;
  private resolveDone!: (m: ChatMessage) => void;
  readonly done = new Promise<ChatMessage>((r) => (this.resolveDone = r));
  finished = false;

  constructor(conversationId: ConversationId, bot: Bot, route?: RouteNote, approvalHooks?: Pick<TurnRequest, "onApprovalRequired" | "onApprovalResolved">) {
    this.botId = bot.id;
    this.conversationId = conversationId;
    this.onApprovalRequired = approvalHooks?.onApprovalRequired;
    this.onApprovalResolved = approvalHooks?.onApprovalResolved;
    const modelRoute = isMock() ? undefined : resolveModelRoute(bot);
    this.primaryProviderId = isMock() ? "mock" : modelRoute!.primary.providerId;
    this.modelSelections = isMock() ? [] : [modelRoute!.primary, ...modelRoute!.fallbacks];
    this.hasFallbacks = !isMock() && Boolean(modelRoute!.fallbacks.length);
    this.message = {
      id: randomUUID(),
      conversationId,
      role: "bot",
      botId: bot.id,
      createdAt: new Date().toISOString(),
      status: "streaming",
      parts: [],
      model: isMock() ? "mock" : modelRoute!.primary.modelId,
      modelProvider: isMock() ? "mock" : modelRoute!.primary.providerId,
      modelNotice: modelRoute?.notice,
      route,
    };
  }

  private emit(persist = false) {
    publish({ type: "message", message: this.message });
    if (persist) void saveMessage(this.message);
  }

  private streamInto(kind: "text" | "reasoning", sourceId: string, delta: string) {
    const index = kind === "text" ? this.textPart : this.reasoningPart;
    let i = index.get(sourceId);
    const last = this.message.parts.length - 1;
    // Start a new part when another part (a tool call) came in between.
    if (i === undefined || i !== last) {
      this.message.parts.push({ kind, text: "" });
      i = this.message.parts.length - 1;
      index.set(sourceId, i);
      this.emit();
    }
    const part = this.message.parts[i] as { text: string };
    part.text += delta;
    publish({ type: "delta", conversationId: this.message.conversationId, messageId: this.message.id, partIndex: i, kind, delta });
  }

  private tool(toolCallId: string): Extract<Part, { kind: "tool" }> | undefined {
    const i = this.toolPart.get(toolCallId);
    return i === undefined ? undefined : (this.message.parts[i] as Extract<Part, { kind: "tool" }>);
  }

  waitingOnPerson(): boolean {
    return this.message.parts.some(
      (p) => (p.kind === "tool" && p.status === "awaiting-approval") || (p.kind === "question" && p.answer === undefined),
    );
  }

  handle(event: AgentControllerEvent) {
    if (this.finished) return;
    switch (event.type) {
      case "message_update": {
        if (event.event.type === "text-delta") this.streamInto("text", event.id, event.event.delta);
        else if (event.event.type === "reasoning-delta") this.streamInto("reasoning", event.id, event.event.delta);
        break;
      }
      case "tool_start": {
        if (event.toolName === "ask_user" || this.toolPart.has(event.toolCallId)) break;
        const { label, detail } = toolLabel(event.toolName, event.args);
        this.message.parts.push({ kind: "tool", toolCallId: event.toolCallId, name: event.toolName, label, detail, status: "running" });
        this.toolPart.set(event.toolCallId, this.message.parts.length - 1);
        this.emit(true);
        break;
      }
      case "tool_approval_required": {
        let part = this.tool(event.toolCallId);
        if (!part) {
          const { label, detail } = toolLabel(event.toolName, event.args);
          this.message.parts.push({ kind: "tool", toolCallId: event.toolCallId, name: event.toolName, label, detail, status: "awaiting-approval" });
          this.toolPart.set(event.toolCallId, this.message.parts.length - 1);
          part = this.tool(event.toolCallId);
        }
        part!.status = "awaiting-approval";
        this.emit(true);
        if (this.onApprovalRequired) {
          const registration = this.onApprovalRequired(event.toolCallId);
          this.approvalRegistrations.set(event.toolCallId, registration);
          void registration.then(() => this.approvalRegistrations.delete(event.toolCallId), () => this.approvalRegistrations.delete(event.toolCallId));
        }
        break;
      }
      case "tool_suspended": {
        if (event.toolName !== "ask_user") break;
        const payload = (event.suspendPayload ?? {}) as { question?: string; options?: { label: string; description?: string }[] };
        this.message.parts.push({
          kind: "question",
          toolCallId: event.toolCallId,
          question: payload.question ?? String((event.args as { question?: string })?.question ?? "The bot has a question."),
          options: payload.options ?? [],
        });
        this.emit(true);
        break;
      }
      case "tool_end": {
        const part = this.tool(event.toolCallId);
        if (!part) break;
        part.status = event.denied ? "denied" : event.isError ? "error" : "done";
        part.preview = toolPreview(event.result);
        part.sources = toolSources(event.result);
        this.emit(true);
        break;
      }
      case "usage_update": {
        const u = event.usage as { promptTokens?: number; completionTokens?: number };
        const input = u.promptTokens ?? 0;
        const output = u.completionTokens ?? 0;
        this.input += input;
        this.output += output;
        const raw = (event.usage as { raw?: any }).raw;
        const identified = raw?.modelId ?? raw?.model ?? raw?.response?.modelId ?? raw?.response?.model;
        const selectedId = typeof identified === "string" ? identified : undefined;
        const namesProvider = selectedId?.startsWith("nebius/") || selectedId?.startsWith("openai-compatible/");
        const namedProviderId = namesProvider ? selectedId!.slice(0, selectedId!.indexOf("/")) : undefined;
        const namedModelId = namesProvider ? selectedId!.slice(selectedId!.indexOf("/") + 1) : undefined;
        const matches = selectedId && !namesProvider ? this.modelSelections.filter((candidate) => candidate.modelId === selectedId) : [];
        const canAttributeSelection = !this.hasFallbacks || matches.length === 1 || namesProvider;
        const providerId = namedProviderId ?? (matches.length === 1 ? matches[0].providerId : canAttributeSelection ? this.primaryProviderId : "unknown");
        const modelId = namedModelId ?? (canAttributeSelection ? selectedId ?? this.message.model ?? "unknown" : "unknown (fallback identity unavailable)");
        this.message.model = modelId;
        this.message.modelProvider = providerId;
        const inputTokens = input;
        const outputTokens = output;
        this.usageWrites.push(findModel(modelId, providerId).then((model) => {
          const callCost = costUsd(model, inputTokens, outputTokens);
          if (callCost === null) this.pricingKnown = false;
          else this.estimatedCost += callCost;
          return writeModelUsage({
            id: randomUUID(), timestamp: new Date().toISOString(), botId: this.botId, conversationId: this.conversationId,
            providerId, modelId, inputTokens, outputTokens, estimatedCostUsd: callCost,
          });
        }));
        break;
      }
      case "error": {
        const detail = formatModelError(event.error ?? new Error("The model returned an error."));
        this.message.error = this.hasFallbacks ? `All configured model candidates failed. ${detail}` : detail;
        break;
      }
      case "agent_end": {
        if (event.reason === "suspended") {
          this.emit(true);
          break;
        }
        void this.finish(event.reason === "aborted" ? "stopped" : event.reason === "error" ? "error" : "done");
        break;
      }
    }
  }

  answer(toolCallId: string, answer: string) {
    const part = this.message.parts.find((p) => p.kind === "question" && p.toolCallId === toolCallId);
    if (part && part.kind === "question") part.answer = answer;
    this.emit(true);
  }

  async approvalResolved(toolCallId: string, approved: boolean) {
    const part = this.tool(toolCallId);
    if (part) {
      part.status = approved ? "running" : "denied";
      this.emit(true);
    }
    if (this.onApprovalResolved) await this.onApprovalResolved(toolCallId, approved);
  }

  async waitForApprovalRegistration(toolCallId: string) {
    await this.approvalRegistrations.get(toolCallId);
  }

  async finish(status: ChatMessage["status"], error?: string) {
    if (this.finished) return;
    this.finished = true;
    await Promise.allSettled(this.usageWrites);
    if (error) this.message.error = error;
    if (this.message.error && status === "done" && !this.message.parts.some((p) => p.kind === "text" && p.text.trim())) {
      status = "error";
    }
    this.message.status = status;
    for (const p of this.message.parts) {
      if (p.kind === "tool" && (p.status === "running" || p.status === "awaiting-approval")) {
        p.status = status === "stopped" ? "denied" : "error";
      }
    }
    const knownEstimate = this.pricingKnown && this.usageWrites.length > 0 ? this.estimatedCost : null;
    this.message.usage = { input: this.input, output: this.output, costUsd: knownEstimate, costKind: knownEstimate === null ? "unknown" : "estimate" };
    await saveMessage(this.message);
    publish({ type: "message", message: this.message });
    this.resolveDone(this.message);
  }
}

// ── public API ──────────────────────────────────────────────────────────

export interface TurnRequest {
  bot: Bot;
  conversationId: ConversationId;
  /** What the bot receives: the person's words, or a room's catch-up text. */
  content: string;
  route?: RouteNote;
  /** Task metadata is passed through the same serialized turn and tool gate. */
  taskId?: string;
  actionCount?: number;
  signal?: AbortSignal;
  onActionStarted?: (unsafe: boolean) => Promise<void>;
  onApprovalRequired?: (toolCallId: string) => Promise<void>;
  onApprovalResolved?: (toolCallId: string, approved: boolean) => Promise<void>;
}

/** Queue one turn for one bot in one conversation and resolve with its reply,
 * or null when Stop cancelled it before it started. */
export function runTurn(request: TurnRequest): Promise<ChatMessage | null> {
  const k = key(request.conversationId, request.bot.id);
  const epoch = state.stopEpoch.get(request.conversationId) ?? 0;
  const previous = state.chains.get(k) ?? Promise.resolve();
  const next = previous
    .catch(() => {})
    .then(() => ((state.stopEpoch.get(request.conversationId) ?? 0) === epoch && !request.signal?.aborted ? executeTurn(request) : null));
  state.chains.set(k, next);
  void next.finally(() => {
    if (state.chains.get(k) === next) state.chains.delete(k);
  });
  return next;
}

async function executeTurn({ bot, conversationId, content, route, taskId, actionCount = 0, signal, onActionStarted, onApprovalRequired, onApprovalResolved }: TurnRequest): Promise<ChatMessage> {
  const latest = (await getBot(bot.id)) ?? bot;
  const k = key(conversationId, latest.id);
  const folder = new TurnFolder(conversationId, latest, route, { onApprovalRequired, onApprovalResolved });
  setRunning(conversationId, latest.id, true);
  state.folders.set(k, folder);
  await saveMessage(folder.message);
  publish({ type: "message", message: folder.message });

  let unsubscribe: (() => void) | undefined;
  let unbindTask: (() => void) | undefined;
  let removeAbortListener: (() => void) | undefined;
  try {
    const session = await sessionFor(latest, conversationId);
    if (taskId && signal && onActionStarted) {
      const threadId = session.thread.getId();
      if (!threadId) throw new Error("Task session has no Mastra thread id; refusing to run tools without task permissions.");
      unbindTask = bindTaskExecutionContext(threadId, { taskId, actionsUsed: actionCount, signal, onActionStarted });
    }
    unsubscribe = session.subscribe((event) => folder.handle(event));
    if (signal) {
      const abortSession = () => {
        try { session.abort(); } catch { /* the session may already be settled */ }
        if (!folder.finished) void folder.finish("stopped");
      };
      signal.addEventListener("abort", abortSession, { once: true });
      removeAbortListener = () => signal.removeEventListener("abort", abortSession);
      if (signal.aborted) abortSession();
    }
    if (signal?.aborted) return await folder.done;
    const requestContext = new RequestContext();
    requestContext.setRaw("opencrewbot.taskText", content);
    await session.sendMessage({ content, requestContext });
    // The run settled. If no terminal event reached us and nothing waits on the
    // person, close the turn here so it never hangs as "streaming".
    if (!folder.finished && !folder.waitingOnPerson()) await folder.finish("done");
    return await folder.done;
  } catch (error) {
    await folder.finish("error", formatModelError(error));
    return folder.message;
  } finally {
    removeAbortListener?.();
    unsubscribe?.();
    unbindTask?.();
    if (state.folders.get(k) === folder) state.folders.delete(k);
    setRunning(conversationId, latest.id, false);
  }
}

export async function respondToApproval(conversationId: ConversationId, botId: string, toolCallId: string, approve: boolean) {
  const session = state.sessions.get(key(conversationId, botId));
  if (!session) throw new Error("That request is no longer waiting. The bot may have restarted.");
  const folder = state.folders.get(key(conversationId, botId));
  await folder?.waitForApprovalRegistration(toolCallId);
  const part = folder?.message.parts.find((p) => p.kind === "tool" && p.toolCallId === toolCallId);
  await recordApprovalDecision({ toolCallId, approved: approve, botId, conversationId,
    toolId: part?.kind === "tool" ? part.name : "unknown", approver: OWNER_ID });
  await folder?.approvalResolved(toolCallId, approve);
  await session.respondToToolApproval({ toolCallId, decision: approve ? "approve" : "decline",
    ...approve ? {} : { declineContext: { reason: "The user rejected this action. It was not executed." } } });
}

export async function answerQuestion(conversationId: ConversationId, botId: string, toolCallId: string, answer: string) {
  const k = key(conversationId, botId);
  const session = state.sessions.get(k);
  if (!session) throw new Error("That question is no longer waiting. The bot may have restarted.");
  state.folders.get(k)?.answer(toolCallId, answer);
  await session.respondToToolSuspension({ toolCallId, resumeData: answer });
}

export async function stopConversation(conversationId: ConversationId) {
  state.stopEpoch.set(conversationId, (state.stopEpoch.get(conversationId) ?? 0) + 1);
  for (const [k, session] of state.sessions) {
    if (!k.startsWith(`${conversationId}|`)) continue;
    const folder = state.folders.get(k);
    try {
      session.abort();
    } catch {
      // nothing running
    }
    // A run parked on an approval or question has no live stream to abort.
    if (folder && !folder.finished) await folder.finish("stopped");
  }
}

/** Forget a bot's controller, e.g. after it's deleted or its settings change. */
export async function resetBot(botId: string) {
  if (!isBotBusy(botId)) await dropRuntime(botId);
}

/** Drop cached sessions so the next turn starts a fresh model-side thread. */
export function forgetConversation(conversationId: ConversationId) {
  for (const k of [...state.sessions.keys()]) if (k.startsWith(`${conversationId}|`)) state.sessions.delete(k);
}
