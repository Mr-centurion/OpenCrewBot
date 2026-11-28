import { Agent } from "@mastra/core/agent";
import { createTool } from "@mastra/core/tools";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { afterEach, describe, expect, it } from "vitest";
import { MarkdownMemoryStore } from "./memory-files";
import { createMockModel } from "./mock-model";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("MOCK memory flow", () => {
  it("calls memory_add with a reason and writes a provenance line", async () => {
    const root = mkdtempSync(join(tmpdir(), "opencrewbot-mock-memory-"));
    roots.push(root);
    const store = new MarkdownMemoryStore(root);
    const agent = new Agent({
      id: "mock-memory-test",
      name: "Mock memory test",
      instructions: "Use memory_add when asked to remember a fact.",
      model: createMockModel("Mock memory test"),
      tools: {
        memory_add: createTool({
          id: "memory_add",
          description: "Save a fact and its reason.",
          inputSchema: z.object({ note: z.string(), reason: z.string().min(1) }),
          execute: async ({ note, reason }) => {
            store.append("mock-bot", note, reason);
            return { saved: true };
          },
        }),
      },
    });

    const stream = await agent.stream("Remember that I like tea");
    for await (const _part of stream.fullStream) { /* consume tool and follow-up events */ }
    expect(store.read("mock-bot")).toMatch(/\| author: agent \| I like tea \| why: User asked me to remember this \|/);
  });
});
