import { body, handle } from "@/lib/server/http";
import { getBot } from "@/lib/server/db";
import { publish } from "@/lib/server/bus";
import { MEMORY_PROMPT_LIMIT, memoryPath, readMemory, sanitizeMemoryField, writeMemory, type MemoryScope } from "@/lib/server/memory-files";
import { InputError } from "@/lib/server/service";

async function requireBot(id: string) {
  if (!(await getBot(id))) throw new InputError("That bot doesn't exist.");
}

const MEMORY_SCOPES: MemoryScope[] = ["agent", "room", "project", "user-preferences", "decisions"];
function memoryTarget(scope: unknown, scopeId: unknown) {
  const selected = scope ?? "agent";
  if (typeof selected !== "string" || !MEMORY_SCOPES.includes(selected as MemoryScope)) throw new InputError("Unknown memory scope.");
  if (selected === "room" || selected === "project") {
    if (typeof scopeId !== "string" || sanitizeMemoryField(scopeId) !== scopeId || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(scopeId)) throw new InputError("Room and project memory require a valid scopeId.");
  }
  return { scope: selected as MemoryScope, scopeId: typeof scopeId === "string" ? scopeId : undefined };
}

export async function GET(_request: Request, ctx: RouteContext<"/api/bots/[id]/memory">) {
  const { id } = await ctx.params;
  return handle(async () => {
    await requireBot(id);
    const url = new URL(_request.url);
    const target = memoryTarget(url.searchParams.get("scope") ?? undefined, url.searchParams.get("scopeId") ?? undefined);
    return { content: readMemory(id, target), path: memoryPath(id, target), limit: MEMORY_PROMPT_LIMIT, scope: target.scope, scopeId: target.scopeId };
  });
}

export async function PUT(request: Request, ctx: RouteContext<"/api/bots/[id]/memory">) {
  const { id } = await ctx.params;
  return handle(async () => {
    await requireBot(id);
    const { content, scope, scopeId } = await body<{ content: string; scope?: MemoryScope; scopeId?: string }>(request);
    if (typeof content !== "string") throw new InputError("Expected { content }.");
    const target = memoryTarget(scope, scopeId);
    const saved = writeMemory(id, content, target);
    publish({ type: "memory-changed", botId: id });
    return { content: saved };
  });
}
