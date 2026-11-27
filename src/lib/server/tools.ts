// The tools a bot gets, from its settings. Names are short snake_case words
// because open models pick tools by name more reliably that way.
import type { ToolsInput } from "@mastra/core/agent";
import { createTool, createCodeMode } from "@mastra/core/tools";
import type { ToolCategory } from "@mastra/core/agent-controller";
import { createTavilyCrawlTool, createTavilyExtractTool, createTavilySearchTool } from "@mastra/tavily";
import { QuickJsCodeModeTransport } from "@mastra/quickjs";
import { z } from "zod";
import type { Bot, Source } from "@/lib/shared/types";
import { appendMemory, editMemory, readMemory, type MemoryScope } from "./memory-files";
import { publish } from "./bus";
import { keys } from "./config";
import { mcpServerNames } from "./connectors";
import { registerToolMetadata, registeredToolMetadata, registeredTools, wrapTool, type BotPolicy, type ToolMetadata } from "./permissions";

export const CODE_MODE_TOOL = "execute_typescript";

const BUILTIN_METADATA: Record<string, ToolMetadata> = {
  memory_add: { category: "edit", sensitive: true, external: false },
  memory_edit: { category: "edit", sensitive: true, external: false },
  memory_read: { category: "read", sensitive: false, external: false },
  web_search: { category: "mcp", sensitive: false, external: true },
  read_page: { category: "mcp", sensitive: false, external: true },
  crawl_site: { category: "mcp", sensitive: false, external: true },
  execute_typescript: { category: "execute", sensitive: true, external: false },
  ask_user: { category: "read", sensitive: false, external: false },
  browser_goto: { category: "execute", sensitive: true, external: true },
  browser_snapshot: { category: "read", sensitive: false, external: true },
  browser_click: { category: "execute", sensitive: true, external: true },
  browser_type: { category: "execute", sensitive: true, external: true },
  browser_scroll: { category: "read", sensitive: false, external: true },
  browser_wait: { category: "read", sensitive: false, external: true },
  browser_tabs: { category: "read", sensitive: false, external: true },
  browser_screenshot: { category: "read", sensitive: false, external: true },
  browser_close: { category: "execute", sensitive: true, external: true },
  browser_press: { category: "execute", sensitive: true, external: true },
  browser_select: { category: "execute", sensitive: true, external: true },
  browser_hover: { category: "execute", sensitive: true, external: true },
  browser_back: { category: "execute", sensitive: true, external: true },
  browser_dialog: { category: "execute", sensitive: true, external: true },
  browser_drag: { category: "execute", sensitive: true, external: true },
  browser_evaluate: { category: "execute", sensitive: true, external: true },
};
for (const [id, metadata] of Object.entries(BUILTIN_METADATA)) registerToolMetadata(id, metadata);

export function gateToolset(tools: ToolsInput, bot: Bot): ToolsInput {
  const policy: BotPolicy = {
    permissionLevel: bot.permissionLevel ?? "ask-first",
    registeredToolIds: registeredTools().map(([id]) => id),
    allowedToolIds: bot.permissionPolicy?.allowedToolIds ?? Object.keys(tools).filter((id) => {
      const metadata = registeredToolMetadata(id); return metadata && !metadata.sensitive;
    }),
    deniedToolIds: bot.permissionPolicy?.deniedToolIds ?? [],
    maxActionsPerRun: bot.permissionPolicy?.maxActionsPerRun ?? 3,
    // Until the durable task engine supplies a trustworthy run counter, fail
    // closed and require approval for controlled actions.
    actionsUsed: bot.permissionPolicy?.maxActionsPerRun ?? 3,
  };
  const gated: ToolsInput = {};
  for (const [id, value] of Object.entries(tools)) {
    const metadata = registeredToolMetadata(id);
    gated[id] = wrapTool(id, value as any, metadata, policy, { botId: bot.id }) as any;
  }
  return gated;
}

export function browserToolMetadata(): Record<string, ToolMetadata> {
  return Object.fromEntries(Object.entries(BUILTIN_METADATA).filter(([id]) => id.startsWith("browser_")));
}

function memoryTools(botId: string): ToolsInput {
  const scopes = ["agent", "room", "project", "user-preferences", "decisions"] as const;
  const scopeFields = {
    scope: z.enum(scopes).default("agent").describe("Memory file scope. Defaults to this agent's existing MEMORY.md."),
    scopeId: z.string().optional().describe("Required for room or project scope."),
  };
  const validateScope = <T extends { scope: MemoryScope; scopeId?: string }>(input: T) =>
    (input.scope === "room" || input.scope === "project") ? Boolean(input.scopeId?.trim()) : true;
  const target = (scope: MemoryScope, scopeId?: string) => ({ scope, scopeId });
  return {
    memory_add: createTool({
      id: "memory_add",
      description:
        "Save one durable fact to a plain Markdown memory file. Include a clear reason for saving it. One short line per call.",
      inputSchema: z.object({
        note: z.string().min(1).describe("The fact, as one short sentence."),
        reason: z.string().trim().min(1).describe("Why this fact should be retained."),
        section: z.string().optional().describe("Optional heading to file it under, e.g. 'About the person' or 'Projects'."),
        ...scopeFields,
      }).refine(validateScope, "room and project scopes require a scopeId"),
      execute: async ({ note, reason, section, scope, scopeId }) => {
        appendMemory(botId, note, reason, { ...target(scope, scopeId), section, author: "agent" });
        publish({ type: "memory-changed", botId });
        return { saved: true };
      },
    }),
    memory_edit: createTool({
      id: "memory_edit",
      description:
        "Fix or remove a line in your MEMORY.md. `find` must match the current text exactly once; use an empty `replace` to delete it.",
      inputSchema: z.object({ find: z.string().min(1), replace: z.string(), ...scopeFields }).refine(validateScope, "room and project scopes require a scopeId"),
      execute: async ({ find, replace, scope, scopeId }) => {
        const result = editMemory(botId, find, replace, target(scope, scopeId));
        if (result.ok) publish({ type: "memory-changed", botId });
        return result;
      },
    }),
    memory_read: createTool({
      id: "memory_read",
      description: "Read the current contents of an agent, room, project, user-preferences, or decisions Markdown memory file. Room and project require scopeId.",
      inputSchema: z.object({ ...scopeFields }).refine(validateScope, "room and project scopes require a scopeId"),
      execute: async ({ scope, scopeId }) => ({ content: readMemory(botId, target(scope, scopeId)) }),
    }),
  };
}

function webTools(): ToolsInput {
  const apiKey = process.env.TAVILY_API_KEY;
  return {
    web_search: createTavilySearchTool({ apiKey }),
    read_page: createTavilyExtractTool({ apiKey }),
    crawl_site: createTavilyCrawlTool({ apiKey }),
  };
}

export interface BotToolset {
  tools: ToolsInput;
  /** Extra prompt text the tools need (Code Mode's function stubs). */
  instructions: string[];
  /** What the bot can do, in words, for its own system prompt. */
  capabilities: string[];
}

export function buildTools(bot: Bot): BotToolset {
  const tools: ToolsInput = {};
  const instructions: string[] = [];
  const capabilities: string[] = [];

  if (bot.tools.webSearch && keys.tavily()) {
    Object.assign(tools, webTools());
    capabilities.push("Search the web (web_search), read pages (read_page) and crawl sites (crawl_site). Cite the URLs you used.");
  } else if (bot.tools.webSearch) {
    capabilities.push("Web search is switched on for you, but no Tavily key is set yet, so you can't search right now. Say so if asked.");
  }
  if (bot.tools.memory) {
    Object.assign(tools, memoryTools(bot.id));
  }
  if (bot.tools.codeMode) {
    // The program runs in a QuickJS (WebAssembly) isolate with no filesystem or
    // network; its only reach is the tools passed here, bridged back to the host.
    const reachable = gateToolset({ ...tools }, bot);
    const codeMode = createCodeMode({ tools: reachable, timeout: 60_000 }, new QuickJsCodeModeTransport({ memoryLimitMb: 128 }));
    tools[CODE_MODE_TOOL] = codeMode.tool;
    instructions.push(codeMode.instructions);
    capabilities.push(
      `Run TypeScript with ${CODE_MODE_TOOL} when a question needs several tool calls, filtering, or exact arithmetic; call the other tools from inside it with Promise.all.`,
    );
  }
  if (bot.tools.browser && keys.browserbase()) {
    capabilities.push(
      "Drive a real cloud browser with the browser_* tools for pages that need clicks, forms or JavaScript. Start with browser_goto, then browser_snapshot to get element refs. The person can watch you live. Prefer read_page for plain reading; it's faster.",
    );
  } else if (bot.tools.browser) {
    capabilities.push("The browser is switched on for you, but no Browserbase key is set yet, so browsing will fail. Say so if asked.");
  }
  return { tools: gateToolset(tools, bot), instructions, capabilities };
}

export function toolCategory(toolName: string): ToolCategory | null {
  const metadata = BUILTIN_METADATA[toolName];
  return (metadata?.category as ToolCategory | undefined) ?? null;
}

// ── how tool calls look in chat ─────────────────────────────────────────

function host(url: unknown): string {
  try {
    return new URL(String(url)).host.replace(/^www\./, "");
  } catch {
    return String(url ?? "");
  }
}

/** "SLACK_SEND_MESSAGE" → "Slack: send message" */
function composioAction(slug: string): string {
  const [app, ...rest] = String(slug).toLowerCase().split("_");
  return `${app.charAt(0).toUpperCase()}${app.slice(1)}: ${rest.join(" ")}`;
}

export function toolLabel(name: string, args: unknown): { label: string; detail?: string } {
  const a = (args ?? {}) as Record<string, unknown>;
  if (name.startsWith("COMPOSIO_")) {
    if (/SEARCH_TOOLS/.test(name)) {
      const queries = Array.isArray(a.queries) ? a.queries.map((q) => (q as { use_case?: string })?.use_case ?? q) : [];
      return { label: "Looked up app actions", detail: queries.map(String).join(", ") || undefined };
    }
    if (/MULTI_EXECUTE/.test(name)) {
      const runs = Array.isArray(a.tools) ? a.tools.map((t) => composioAction((t as { tool_slug?: string })?.tool_slug ?? "")) : [];
      return { label: "Used connected apps", detail: runs.join(", ") || undefined };
    }
    return { label: composioAction(name.replace(/^COMPOSIO_/, "")) };
  }
  if (name.startsWith("mcp_")) {
    const [, id, ...rest] = name.split("_");
    return { label: `${mcpServerNames.get(id) ?? "MCP"}: ${rest.join(" ")}` };
  }
  switch (name) {
    case "web_search":
      return { label: "Searched the web", detail: String(a.query ?? "") };
    case "read_page": {
      const urls = Array.isArray(a.urls) ? a.urls : [a.urls ?? a.url];
      return { label: "Read", detail: urls.map(host).join(", ") };
    }
    case "crawl_site":
      return { label: "Crawled", detail: host(a.url) };
    case "memory_add":
      return { label: "Saved to memory", detail: String(a.note ?? "") };
    case "memory_edit":
      return { label: "Updated memory" };
    case CODE_MODE_TOOL:
      return { label: "Ran code" };
    case "ask_user":
      return { label: "Asked you" };
    default:
      if (name.startsWith("browser_")) {
        const action = name.slice("browser_".length).replace(/_/g, " ");
        return { label: `Browser: ${action}`, detail: a.url ? host(a.url) : undefined };
      }
      return { label: name.replace(/_/g, " ") };
  }
}

export function toolSources(result: unknown): Source[] | undefined {
  const r = result as { results?: Array<{ title?: string; url?: string }> } | null;
  if (!r || !Array.isArray(r.results)) return undefined;
  const sources = r.results
    .filter((x) => typeof x?.url === "string")
    .map((x) => ({ title: x.title || host(x.url), url: x.url as string }));
  return sources.length ? sources.slice(0, 8) : undefined;
}

export function toolPreview(result: unknown): string | undefined {
  if (result === undefined || result === null) return undefined;
  if (typeof result === "string") return result.slice(0, 400);
  const r = result as Record<string, unknown>;
  if (typeof r.answer === "string" && r.answer) return r.answer.slice(0, 400);
  if (typeof r.error === "string") return r.error.slice(0, 400);
  if (typeof r.reason === "string") return r.reason.slice(0, 400);
  try {
    return JSON.stringify(result).slice(0, 400);
  } catch {
    return undefined;
  }
}
