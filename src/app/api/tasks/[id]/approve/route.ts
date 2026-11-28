import { handle } from "@/lib/server/http";
import { InputError } from "@/lib/server/service";
import { taskEngine } from "@/lib/server/tasks";

export async function POST(_request: Request, ctx: RouteContext<"/api/tasks/[id]/approve">) {
  const { id } = await ctx.params;
  return handle(async () => {
    try { return { task: await taskEngine().approve(id) }; }
    catch (error) { throw new InputError(error instanceof Error ? error.message : "Could not approve task."); }
  });
}
