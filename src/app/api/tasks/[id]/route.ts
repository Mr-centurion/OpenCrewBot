import { handle } from "@/lib/server/http";
import { InputError } from "@/lib/server/service";
import { taskEngine } from "@/lib/server/tasks";

export async function GET(_request: Request, ctx: RouteContext<"/api/tasks/[id]">) {
  const { id } = await ctx.params;
  return handle(async () => {
    const task = await taskEngine().get(id);
    if (!task) throw new InputError("Task not found.");
    return { task, history: await taskEngine().history(id) };
  });
}
