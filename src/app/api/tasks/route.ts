import { getBot } from "@/lib/server/db";
import { body, handle } from "@/lib/server/http";
import { InputError } from "@/lib/server/service";
import { taskEngine, type CreateTaskInput } from "@/lib/server/tasks";

export async function GET() {
  return handle(async () => ({ tasks: await taskEngine().list() }));
}

export async function POST(request: Request) {
  return handle(async () => {
    const payload = await body<{ tasks?: CreateTaskInput[]; task?: CreateTaskInput }>(request);
    const tasks = payload.tasks ?? (payload.task ? [payload.task] : null);
    if (!tasks?.length) throw new InputError("Expected { tasks: [...] } or { task: {...} }.");
    for (const task of tasks) {
      if (!task.title || typeof task.title !== "string" || !task.agentId || typeof task.agentId !== "string") throw new InputError("Each task requires a title and agentId.");
      if (!(await getBot(task.agentId))) throw new InputError(`Assigned agent does not exist: ${task.agentId}`);
    }
    const created = await taskEngine().create(tasks);
    void taskEngine().runAvailable();
    return { tasks: created };
  });
}
