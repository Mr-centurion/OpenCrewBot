import { body, handle } from "@/lib/server/http";
import { chiefPlanner } from "@/lib/server/planner";
import { InputError } from "@/lib/server/service";

export async function POST(request: Request) {
  return handle(async () => {
    const payload = await body<{ goal?: unknown }>(request);
    if (typeof payload.goal !== "string") throw new InputError("Expected { goal: string }.");
    return { goal: await chiefPlanner().createGoal(payload.goal) };
  });
}
