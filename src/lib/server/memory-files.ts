// User-editable Markdown memory. The default per-agent path remains
// data/workspaces/<botId>/MEMORY.md for compatibility with existing installs.
import { mkdirSync, readFileSync, renameSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DATA_DIR, WORKSPACES_DIR } from "./config";

/** How much of the agent's assembled memory goes into the prompt. */
export const MEMORY_PROMPT_LIMIT = { lines: 200, bytes: 16 *  1024 };

export type MemoryScope = "agent" | "room" | "project" | "user-preferences" | "decisions";
export interface MemoryTarget { scope?: MemoryScope; scopeId?: string }
export interface ProvenanceEntry {
  date: string;
  author: "agent" | "user";
  fact: string;
  reason: string;
  taskId: string;
}

const SECRET_PATTERNS: RegExp[] = [
  /\b(?:sk|pk|rk|tvly|ak|ghp|gho|github_pat|xox[abp])-[_A-Za-z0-9-]{12,}\b/gi,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /\b(password|passwd|secret|api[_-]?key|token|authorization|credential)\s*[:=]\s*\S+/gi,
  /\bBearer\s+\S+/gi,
];

/** Remove control/newline injection and redact likely credentials from any memory field. */
export function sanitizeMemoryField(value: string): string {
  let clean = value.replace(/[\r\n\u0000-\u001f\u007f]+/g, " ").trim().replace(/\|/g, "／");
  for (const pattern of SECRET_PATTERNS) clean = clean.replace(pattern, (match) => `«redacted ${match.length} chars»`);
  return clean.slice(0, 2000);
}

function safeId(id: string | undefined, label: string): string {
  if (!id || sanitizeMemoryField(id) !== id || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(id)) throw new Error(`A valid ${label} id is required for this memory scope.`);
  return id;
}

function legacyBotDirectory(botId: string): string {
  // Match the historical path mapping so existing bot IDs keep finding their file.
  const id = botId.replace(/[^a-zA-Z0-9_-]/g, "");
  if (!id) throw new Error("A valid agent id is required for memory.");
  return id;
}

function resolveMemoryPath(root: string, botId: string, target: MemoryTarget = {}): string {
  const scope = target.scope ?? "agent";
  if (scope === "agent") {
    const id = legacyBotDirectory(botId);
    return join(root, "workspaces", id, "MEMORY.md");
  }
  if (scope === "room" || scope === "project") {
    const id = safeId(target.scopeId, scope);
    return join(root, "memory", `${scope}s`, `${id}.md`);
  }
  if (scope === "user-preferences") return join(root, "memory", "USER_PREFERENCES.md");
  if (scope === "decisions") return join(root, "memory", "DECISIONS.md");
  throw new Error("Unknown memory scope.");
}

/** A file-backed store can be re-opened with the same root after restart. */
export class MarkdownMemoryStore {
  constructor(private readonly root = DATA_DIR) {}

  path(botId: string, target: MemoryTarget = {}): string {
    return resolveMemoryPath(this.root, botId, target);
  }

  read(botId: string, target: MemoryTarget = {}): string {
    const path = this.path(botId, target);
    return existsSync(path) ? readFileSync(path, "utf8") : "";
  }

  write(botId: string, content: string, target: MemoryTarget = {}): string {
    const path = this.path(botId, target);
    mkdirSync(join(path, ".."), { recursive: true });
    const clean = redactSecrets(content);
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, clean, { mode: 0o600 });
    renameSync(tmp, path);
    return clean;
  }

  append(botId: string, fact: string, reason: string, options: MemoryTarget & { section?: string; author?: "agent" | "user"; taskId?: string } = {}): string {
    const entry = formatProvenanceEntry({
      date: new Date().toISOString().slice(0, 10),
      author: options.author ?? "agent",
      fact,
      reason,
      taskId: options.taskId ?? "none",
    });
    let content = this.read(botId, options).trimEnd();
    if (options.section) {
      const section = sanitizeMemoryField(options.section);
      if (!section) throw new Error("Memory section cannot be empty.");
      const heading = `## ${section}`;
      const lines = content.split("\n");
      const idx = lines.findIndex((line) => line.trim().toLowerCase() === heading.toLowerCase());
      if (idx >= 0) {
        let end = idx + 1;
        while (end < lines.length && !lines[end].startsWith("## ")) end++;
        while (end > idx + 1 && lines[end - 1].trim() === "") end--;
        lines.splice(end, 0, entry);
        content = lines.join("\n");
      } else content = `${content}${content ? "\n\n" : ""}${heading}\n${entry}`;
    } else {
      const afterHeading = /(^|\n)#[^\n]*$/.test(content);
      content = `${content}${content ? (afterHeading ? "\n\n" : "\n") : ""}${entry}`;
    }
    return this.write(botId, `${content}\n`, options);
  }

  edit(botId: string, find: string, replace: string, target: MemoryTarget = {}): { ok: boolean; reason?: string } {
    const content = this.read(botId, target);
    const needle = redactSecrets(find);
    const replacement = redactSecrets(replace);
    const count = content.split(needle).length - 1;
    if (!needle || count === 0) return { ok: false, reason: "That exact text isn't in this memory file. Read it again and copy the text exactly." };
    if (count > 1) return { ok: false, reason: `That text appears ${count} times. Include more surrounding words so it matches once.` };
    this.write(botId, content.replace(needle, replacement), target);
    return { ok: true };
  }
}

export function formatProvenanceEntry(entry: ProvenanceEntry): string {
  const date = sanitizeMemoryField(entry.date);
  const author = entry.author;
  const fact = sanitizeMemoryField(entry.fact);
  const reason = sanitizeMemoryField(entry.reason);
  const taskId = sanitizeMemoryField(entry.taskId);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("Memory date must use YYYY-MM-DD.");
  if (!fact) throw new Error("Memory fact cannot be empty.");
  if (!reason) throw new Error("A reason is required to save memory.");
  return `- ${date} | author: ${author} | ${fact} | why: ${reason} | task: ${taskId || "none"}`;
}

export function parseProvenanceEntries(content: string): ProvenanceEntry[] {
  const entries: ProvenanceEntry[] = [];
  for (const line of content.split("\n")) {
    const match = line.match(/^- (\d{4}-\d{2}-\d{2}) \| author: (agent|user) \| (.*?) \| why: (.*?) \| task: (.*?)$/);
    if (match) entries.push({ date: match[1], author: match[2] as ProvenanceEntry["author"], fact: match[3], reason: match[4], taskId: match[5] });
  }
  return entries;
}

/** Redact secrets before storing either new entries or user-edited Markdown. */
export function redactSecrets(text: string): string {
  let out = text;
  for (const pattern of SECRET_PATTERNS) out = out.replace(pattern, (match) => `«redacted ${match.length} chars»`);
  return out;
}

const store = new MarkdownMemoryStore();
export function workspaceDir(botId: string): string {
  const dir = join(WORKSPACES_DIR, legacyBotDirectory(botId));
  mkdirSync(dir, { recursive: true });
  return dir;
}
export function memoryPath(botId: string, target: MemoryTarget = {}): string { return store.path(botId, target); }
export function readMemory(botId: string, target: MemoryTarget = {}): string { return store.read(botId, target); }
export function writeMemory(botId: string, content: string, target: MemoryTarget = {}): string { return store.write(botId, content, target); }
export function deleteWorkspace(botId: string): void { rmSync(workspaceDir(botId), { recursive: true, force: true }); }

/** Fresh file reads on each call ensure editor changes are reflected in the next prompt. */
export function memoryForPrompt(botId: string): { text: string; truncated: boolean } {
  const own = readMemory(botId);
  const preferences = readMemory(botId, { scope: "user-preferences" });
  const decisions = readMemory(botId, { scope: "decisions" });
  const full = [own, preferences && `## User preferences\n${preferences}`, decisions && `## Decisions\n${decisions}`].filter(Boolean).join("\n\n");
  let text = full.split("\n").slice(0, MEMORY_PROMPT_LIMIT.lines).join("\n");
  if (Buffer.byteLength(text) > MEMORY_PROMPT_LIMIT.bytes) text = Buffer.from(text).subarray(0, MEMORY_PROMPT_LIMIT.bytes).toString("utf8");
  return { text: text.trim(), truncated: text.length < full.trimEnd().length };
}

export function appendMemory(botId: string, fact: string, reason: string, options: MemoryTarget & { section?: string; author?: "agent" | "user"; taskId?: string } = {}): string {
  return store.append(botId, fact, reason, options);
}
export function editMemory(botId: string, find: string, replace: string, target: MemoryTarget = {}): { ok: boolean; reason?: string } {
  return store.edit(botId, find, replace, target);
}
