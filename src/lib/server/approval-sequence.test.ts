import { Agent } from "@mastra/core/agent";
import { AgentController } from "@mastra/core/agent-controller";
import { createTool } from "@mastra/core/tools";
import { MastraLanguageModelV2Mock } from "@mastra/core/test-utils/llm-mock";
import { LibSQLStore } from "@mastra/libsql";
import { Memory } from "@mastra/memory";
import { z } from "zod";
import { describe, expect, it, vi } from "vitest";

interface PromptMessage { role?: string; content?: Array<{ type?: string; toolCallId?: string; [key: string]: unknown }> }

function hasNoOrphanedToolCalls(messages: PromptMessage[]): boolean {
  const pending = new Set<string>();
  for (const message of messages) {
    for (const part of message.content ?? []) {
      if (message.role === "assistant" && part.type === "tool-call" && part.toolCallId) pending.add(part.toolCallId);
      if ((message.role === "tool" || part.type === "tool-result") && part.toolCallId) {
        if (!pending.has(part.toolCallId)) return false;
        pending.delete(part.toolCallId);
      }
    }
  }
  return pending.size === 0;
}

describe("Mastra approval history with a strict fake provider", () => {
  it("sends a matching result after rejection and never invokes the tool executor", async () => {
    const executor = vi.fn(async () => "must not execute");
    let generation = 0;
    let secondPrompt: PromptMessage[] = [];
    let markSecondCall!: () => void;
    const secondCall = new Promise<void>((resolve) => { markSecondCall = resolve; });
    const model = new MastraLanguageModelV2Mock({
      provider: "strict-openai-compatible-fake", modelId: "strict-fake",
      doStream: async (options) => {
        generation += 1;
        secondPrompt = options.prompt as unknown as PromptMessage[];
        if (generation > 1) {
          markSecondCall();
          if (!hasNoOrphanedToolCalls(secondPrompt)) throw new Error("fake provider rejected an orphaned tool call");
        }
        const chunks = generation === 1 ? [
          { type: "stream-start", warnings: [] },
          { type: "tool-call", toolCallId: "call-rejected-1", toolName: "external_action", input: JSON.stringify({ target: "system" }) },
          { type: "finish", finishReason: "tool-calls", usage: { promptTokens: 2, completionTokens: 1 } },
        ] : [
          { type: "stream-start", warnings: [] },
          { type: "text-start", id: "answer" },
          { type: "text-delta", id: "answer", delta: "The user rejected the external action, so it was not executed. I completed the remaining analysis." },
          { type: "text-end", id: "answer" },
          { type: "finish", finishReason: "stop", usage: { promptTokens: 4, completionTokens: 10 } },
        ];
        return { stream: new ReadableStream({ start(stream) { for (const chunk of chunks) stream.enqueue(chunk as never); stream.close(); } }), request: {}, response: undefined };
      },
    });
    const storage = new LibSQLStore({ id: "strict-approval-test", url: "file::memory:" });
    const agent = new Agent({
      id: "strict-approval-test", name: "Strict approval test", instructions: "Continue after a rejected action.", model,
      memory: new Memory({ storage }),
      tools: { external_action: createTool({
        id: "external_action", description: "An external action.", inputSchema: z.object({ target: z.string() }),
        requireApproval: true, execute: executor,
      }) },
    });

    const controller = new AgentController({ id: "strict-approval-controller", agent, storage,
      modes: [{ id: "chat", name: "Chat", metadata: { default: true } }] });
    await controller.init();
    const session = await controller.createSession({ resourceId: "owner", scope: "test", threadId: "test-thread" });
    await session.permissions.setForTool({ toolName: "external_action", policy: "ask" });
    let signalApproval!: (toolCallId: string) => void;
    const approvalPending = new Promise<string>((resolve) => { signalApproval = resolve; });
    const end = new Promise<void>((resolve) => {
      const unsubscribe = session.subscribe((event) => {
        if (event.type === "tool_approval_required") signalApproval(event.toolCallId);
        if (event.type === "agent_end") { unsubscribe(); resolve(); }
      });
    });
    const sending = session.sendMessage({ content: "Try the external action, then finish." });
    const toolCallId = await approvalPending;
    expect(generation).toBe(1); // No follow-up provider request while approval is unanswered.
    const decision = session.respondToToolApproval({
      toolCallId, decision: "decline", declineContext: { reason: "The user rejected this action. It was not executed." },
    });
    expect(decision.accepted).toBe(true);
    await secondCall;
    await end;
    await sending;
    await controller.destroy();

    expect(generation).toBeGreaterThanOrEqual(2);
    expect(hasNoOrphanedToolCalls(secondPrompt)).toBe(true);
    expect(secondPrompt.flatMap((message) => message.content ?? []).some((part) => part.type === "tool-result" && part.toolCallId === toolCallId)).toBe(true);
    expect(executor).not.toHaveBeenCalled();
  });
});
