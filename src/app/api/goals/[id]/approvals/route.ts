import { body, handle } from "@/lib/server/http";
import { listMessages } from "@/lib/server/db";
import { chiefPlanner } from "@/lib/server/planner";
import { InputError } from "@/lib/server/errors";
import { respondToApproval } from "@/lib/server/runtime";

async function pendingForGoal(id: string) {
  const goal = await chiefPlanner().getGoal(id);
  const pending: Array<{ goalId: string; taskId: string; agentId: string; conversationId: string; messageId: string; toolCallId: string;
    toolId: string; label: string; detail: string }> = [];
  for (const task of goal.tasks) {
    if (!task.conversationId) continue;
    for (const message of await listMessages(task.conversationId)) {
      for (const part of message.parts) {
        if (part.kind === "tool" && part.status === "awaiting-approval") {
          pending.push({ goalId: id, taskId: task.id, agentId: task.agentId, conversationId: task.conversationId,
            messageId: message.id, toolCallId: part.toolCallId, toolId: part.name, label: part.label, detail: part.detail ?? "" });
        }
      }
    }
  }
  return pending;
}

export async function GET(_request: Request, ctx: { params: Promise<{ id: string }> }) {
  return handle(async () => ({ approvals: await pendingForGoal((await ctx.params).id) }));
}

export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const id = (await ctx.params).id;
    const { taskId, toolCallId, approve } = await body<{ taskId: string; toolCallId: string; approve: boolean }>(request);
    if (!taskId || !toolCallId || typeof approve !== "boolean") throw new InputError("taskId, toolCallId, and boolean approve are required.");
    const goal = await chiefPlanner().getGoal(id);
    const task = goal.tasks.find((item) => item.id === taskId);
    if (!task) throw new InputError("Task does not belong to this goal.");
    const pending = await pendingForGoal(id);
    if (!pending.some((item) => item.taskId === taskId && item.toolCallId === toolCallId)) throw new InputError("Approval is no longer pending for this task.");
    await respondToApproval(task.conversationId, task.agentId, toolCallId, approve);
    return { approvals: await pendingForGoal(id) };
  });
}
