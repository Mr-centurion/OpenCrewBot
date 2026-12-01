// Types shared by the server and the browser. Everything here is plain JSON.

export type ApprovalMode = "ask" | "full";
export type PermissionLevel = "ask-first" | "controlled" | "full";
export interface PermissionPolicyConfig {
  allowedToolIds?: string[];
  deniedToolIds?: string[];
  maxActionsPerRun?: number;
}

export interface BotTools {
  /** Tavily search, extract and crawl. */
  webSearch: boolean;
  /** Read and update the bot's MEMORY.md. */
  memory: boolean;
  /** Let the model write one TypeScript function that calls several tools at once. */
  codeMode: boolean;
  /** A real browser (Playwright) the bot can drive. */
  browser: boolean;
  /** The bot may stop and ask you a question with a card in chat. */
  askUser: boolean;
}

export interface Bot {
  id: string;
  name: string;
  /** Lowercase handle used for @mentions in rooms. */
  handle: string;
  title: string;
  description: string;
  instructions: string;
  emoji: string;
  color: string;
  model: string;
  /** Legacy bots normalize to Nebius, preserving the old model ID behavior. */
  modelProvider?: string;
  /** Ordered failover candidates tried after the primary model errors. */
  modelFallbacks?: Array<{ providerId: string; modelId: string }>;
  tools: BotTools;
  /** Connection ids this bot may use: `composio:<toolkit>` or `mcp:<serverId>`. */
  connections: string[];
  approval: ApprovalMode;
  /** Defaults to ask-first when loading bots saved before this field existed. */
  permissionLevel?: PermissionLevel;
  permissionPolicy?: PermissionPolicyConfig;
  /** Skill IDs declared by a file-backed seeded agent profile or the user. */
  skills?: string[];
  expectedOutputFormat?: string;
  pinned: boolean;
  createdAt: string;
}

export type BotInput = Omit<Bot, "id" | "createdAt" | "handle" | "connections"> & { handle?: string; connections?: string[] };

export type RoomResponder = "auto" | "lead" | "everyone";

export interface Room {
  id: string;
  name: string;
  topic: string;
  emoji: string;
  memberIds: string[];
  leadId: string | null;
  responder: RoomResponder;
  pinned: boolean;
  createdAt: string;
}

export type RoomInput = Omit<Room, "id" | "createdAt">;

/** `dm:<botId>` or `room:<roomId>`. */
export type ConversationId = string;

export type TaskStatus = "pending-approval" | "queued" | "blocked" | "running" | "awaiting-approval" | "succeeded" | "failed" | "cancelled" | "timed-out";
export interface TaskRecord {
  id: string;
  goalId?: string;
  title: string;
  instructions: string;
  expectedOutput: string;
  goalContext?: string;
  agentId: string;
  /** Shared conversation keys retain runTurn's existing per-chat serialization. */
  conversationId: ConversationId;
  dependsOn: string[];
  status: TaskStatus;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  output: string | null;
  error: string | null;
  retryCount: number;
  maxRetries: number;
  timeoutMs: number;
  requiresApproval: boolean;
  cancelRequested: boolean;
  actionCount: number;
  hasUnsafeAction: boolean;
  nextAttemptAt: string | null;
}

export interface TaskEvent {
  id: number;
  taskId: string;
  timestamp: string;
  from: TaskStatus | null;
  to: TaskStatus;
  reason: string;
}

export interface Source {
  title: string;
  url: string;
}

export type ToolStatus = "running" | "awaiting-approval" | "done" | "error" | "denied";

export type Part =
  | { kind: "text"; text: string }
  | { kind: "reasoning"; text: string }
  | {
      kind: "tool";
      toolCallId: string;
      name: string;
      label: string;
      detail?: string;
      status: ToolStatus;
      preview?: string;
      sources?: Source[];
    }
  | {
      kind: "question";
      toolCallId: string;
      question: string;
      options: { label: string; description?: string }[];
      answer?: string;
    };

export type MessageStatus = "streaming" | "done" | "error" | "stopped";

export interface RouteNote {
  by: "mention" | "jev" | "lead" | "everyone" | "handoff";
  confidence?: number;
}

export interface ChatMessage {
  id: string;
  conversationId: ConversationId;
  role: "user" | "bot" | "notice";
  botId?: string;
  createdAt: string;
  status: MessageStatus;
  parts: Part[];
  model?: string;
  modelProvider?: string;
  /** Visible explanation when routing changes because a saved provider is unavailable. */
  modelNotice?: string;
  usage?: { input: number; output: number; costUsd: number | null; costKind: "estimate" | "unknown" };
  route?: RouteNote;
  error?: string;
}

export interface ConversationSummary {
  id: ConversationId;
  lastMessage?: { text: string; createdAt: string; author: string };
  running: string[];
  unread: number;
}

export interface ModelOption {
  id: string;
  label: string;
  provider: string;
  modelProvider?: string;
  context: number;
  tools: boolean;
  reasoning: boolean;
  vision: boolean;
  inputPerM: number | null;
  outputPerM: number | null;
  live: boolean;
}

export interface AppStatus {
  mock: boolean;
  keys: { nebius: boolean; openAICompatible?: boolean; googleGenerativeAI?: boolean; tavily: boolean; jev: boolean; browserbase: boolean; composio: boolean };
  dataDir: string;
  modelDefaults?: { providerId: string; modelId: string; fallbackModelId?: string };
}

/** Events the server pushes to the browser over one SSE stream. */
export type ServerEvent =
  | { type: "message"; message: ChatMessage }
  | { type: "delta"; conversationId: ConversationId; messageId: string; partIndex: number; kind: "text" | "reasoning"; delta: string }
  | { type: "running"; conversationId: ConversationId; botIds: string[] }
  | { type: "bots-changed" }
  | { type: "rooms-changed" }
  | { type: "memory-changed"; botId: string }
  /** A bot's Browserbase live view opened (url) or closed (null). */
  | { type: "browser-session"; botId: string; liveUrl: string | null }
  | { type: "connections-changed" };

/** An app from Composio's catalog, with this install's connection state. */
export interface ComposioApp {
  slug: string;
  name: string;
  logo?: string;
  connected: boolean;
}

/** A remote MCP server you added. The token never leaves the server. */
export interface McpServer {
  id: string;
  name: string;
  url: string;
  hasToken: boolean;
  headerNames: string[];
}

export interface ConnectionsState {
  composio: { enabled: boolean; apps: ComposioApp[]; error?: string };
  mcpServers: McpServer[];
}

/** Something a bot can be given access to. */
export interface ConnectionOption {
  id: string;
  name: string;
  kind: "composio" | "mcp";
  logo?: string;
}
