import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatProvenanceEntry, MarkdownMemoryStore, parseProvenanceEntries } from "./memory-files";

const roots: string[] = [];
function createStore() {
  const root = mkdtempSync(join(tmpdir(), "opencrewbot-memory-"));
  roots.push(root);
  return { root, store: new MarkdownMemoryStore(root) };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-26T12:00:00Z"));
});

afterEach(() => {
  vi.useRealTimers();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("Markdown memory", () => {
  it("writes and parses a one-line provenance entry", () => {
    const { store } = createStore();
    const line = formatProvenanceEntry({ date: "2026-11-26", author: "agent", fact: "Prefers concise replies", reason: "Useful in future drafts", taskId: "task-17" });
    store.append("bot-1", "Prefers concise replies", "Useful in future drafts", { taskId: "task-17" });
    const content = store.read("bot-1");
    expect(content).toContain(line);
    expect(parseProvenanceEntries(content)).toEqual([{ date: "2026-11-26", author: "agent", fact: "Prefers concise replies", reason: "Useful in future drafts", taskId: "task-17" }]);
  });

  it("preserves legacy Markdown lines when appending provenance", () => {
    const { store } = createStore();
    const legacy = "# Existing notes\n\n- Older note _(2025-01-02)_\nLegacy paragraph with spacing.\n";
    store.write("bot-1", legacy);
    store.append("bot-1", "New durable fact", "Needed next time");
    expect(store.read("bot-1").startsWith(`${legacy.trimEnd()}\n`)).toBe(true);
  });

  it("redacts secrets from every provenance field before writing", () => {
    const { store } = createStore();
    store.append("bot-1", "token=sk-abcdefghijklmnop", "password=hunter2", { taskId: "Bearer abcdefghijklmnop" });
    const content = store.read("bot-1");
    expect(content).not.toContain("sk-abcdefghijklmnop");
    expect(content).not.toContain("hunter2");
    expect(content).not.toContain("Bearer abcdefghijklmnop");
    const [entry] = parseProvenanceEntries(content);
    expect(entry.fact).toContain("redacted");
    expect(entry.reason).toContain("redacted");
    expect(entry.taskId).toContain("redacted");
  });

  it("reads an editor change on the next read", () => {
    const { store } = createStore();
    store.write("bot-1", "Edited by the user");
    expect(store.read("bot-1")).toBe("Edited by the user");
  });

  it("re-opens the file-backed store with content intact after restart", () => {
    const { root, store: first } = createStore();
    first.append("bot-1", "Survives restart", "Persistent Markdown storage");
    const reopened = new MarkdownMemoryStore(root);
    expect(reopened.read("bot-1")).toBe(first.read("bot-1"));
  });

  it("keeps all scopes as separate Markdown files and blocks unsafe scope ids", () => {
    const { store } = createStore();
    const scopes = [
      { scope: "agent" as const },
      { scope: "room" as const, scopeId: "room-1" },
      { scope: "project" as const, scopeId: "project-1" },
      { scope: "user-preferences" as const },
      { scope: "decisions" as const },
    ];
    for (const [index, scope] of scopes.entries()) store.write("bot-1", `scope-${index}`, scope);
    expect(new Set(scopes.map((scope) => store.path("bot-1", scope))).size).toBe(scopes.length);
    expect(() => store.read("bot-1", { scope: "room", scopeId: "../escape" })).toThrow();
  });

  it("rejects a missing reason", () => {
    expect(() => formatProvenanceEntry({ date: "2026-11-26", author: "agent", fact: "A fact", reason: " ", taskId: "none" })).toThrow("reason is required");
  });
});
