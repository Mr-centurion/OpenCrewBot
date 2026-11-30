import { describe, expect, it } from "vitest";
import { goalTaskDependencies } from "./goals";
import type { TaskRecord } from "@/lib/shared/types";

const task = (id: string, title: string, dependsOn: string[] = []): TaskRecord => ({
  id, goalId: "goal", title, instructions: `Work on ${title}. Report the result.`, expectedOutput: "A concise result.",
  agentId: "agent", conversationId: "dm:agent", dependsOn, status: "queued",
  createdAt: "2026-11-30T00:00:00.000Z", startedAt: null, finishedAt: null, output: null, error: null,
  retryCount: 0, maxRetries: 2, timeoutMs: 1000, requiresApproval: true, cancelRequested: false, actionCount: 0,
  hasUnsafeAction: false, nextAttemptAt: null,
});

describe("goal task presentation", () => {
  it("shows dependency task titles and preserves unknown dependency IDs", () => {
    expect(goalTaskDependencies(task("c", "Draft", ["a", "missing"]), [task("a", "Research"), task("c", "Draft")]))
      .toEqual(["Research", "missing"]);
  });
});
