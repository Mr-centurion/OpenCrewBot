import { body, handle } from "@/lib/server/http";
import { chiefPlanner } from "@/lib/server/planner";
import { InputError } from "@/lib/server/service";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const payload = await body<{ instruction?: unknown }>(request);
    if (typeof payload.instruction !== "string") throw new InputError("Expected { instruction: string }.");
    return { goal: await chiefPlanner().instruct((await params).id, payload.instruction) };
  });
}
