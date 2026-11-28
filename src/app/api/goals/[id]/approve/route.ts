import { handle } from "@/lib/server/http";
import { chiefPlanner } from "@/lib/server/planner";

export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  return handle(async () => ({ goal: await chiefPlanner().approve((await params).id) }));
}
