import { Agent } from "@mastra/core/agent";
import { MastraLanguageModelV2Mock } from "@mastra/core/test-utils/llm-mock";
import { createClient } from "@libsql/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { insertModelUsage } from "./db";
import { isMock } from "./config";
import { buildModelFallbacks, formatModelError, getModelProvider, normalizeModelSelection, openAICompatibleProvider, resolveAgentModel, resolveModelRoute } from "./model-provider";

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

const completion = (content: string) => new Response(JSON.stringify({
  id: "chatcmpl-test", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
  usage: { prompt_tokens: 3, completion_tokens: 2 },
}), { status: 200, headers: { "content-type": "application/json" } });

describe("model provider routing", () => {
  it("selects providers by their stable IDs", () => {
    expect(getModelProvider("nebius").label).toContain("Nebius");
    expect(getModelProvider("openai-compatible")).toBe(openAICompatibleProvider);
  });

  it("fails over to the next model after the primary throws", async () => {
    const primary = new MastraLanguageModelV2Mock({ provider: "test", modelId: "primary", doGenerate: async () => { throw new Error("primary offline"); } });
    const fallback = new MastraLanguageModelV2Mock({
      provider: "test", modelId: "fallback",
      doGenerate: {
        content: [{ type: "text", text: "fallback answered" }], finishReason: "stop",
        usage: { promptTokens: 2, completionTokens: 2 }, warnings: [], request: {}, response: undefined,
      } as any,
    });
    const agent = new Agent({
      id: "fallback-test", name: "Fallback test", instructions: "Reply briefly.",
      model: [{ model: primary, maxRetries: 0 }, { model: fallback, maxRetries: 0 }],
    });
    const result = await agent.generate("Say hello.");
    expect(result.text).toContain("fallback answered");
  });

  it("uses the MOCK model when no provider keys are configured", async () => {
    vi.stubEnv("NEBIUS_API_KEY", "");
    vi.stubEnv("OPENAI_COMPATIBLE_BASE_URL", "");
    vi.stubEnv("OPENAI_COMPATIBLE_API_KEY", "");
    expect(isMock()).toBe(true);
    const model = await resolveAgentModel({ name: "Mock", model: "any" }, true) as { provider?: string };
    expect(model.provider).toBe("mock");
  });

  it("builds an ordered fallback list", async () => {
    vi.stubEnv("NEBIUS_API_KEY", "test-key");
    vi.stubEnv("OPENAI_COMPATIBLE_BASE_URL", "http://localhost:11434/v1");
    const plan = await buildModelFallbacks(
      { providerId: "nebius", modelId: "primary" },
      [{ providerId: "openai-compatible", modelId: "qwen-local" }],
    );
    expect(plan).toHaveLength(2);
    expect(plan[0].id).toBe("nebius/primary");
    expect(plan[1].id).toBe("openai-compatible/qwen-local");
  });

  it("writes per-call usage to SQLite and leaves unknown pricing null", async () => {
    const client = createClient({ url: "file::memory:" });
    await client.execute(`CREATE TABLE model_usage (
      id TEXT PRIMARY KEY, timestamp TEXT NOT NULL, bot_id TEXT NOT NULL, conversation_id TEXT NOT NULL,
      provider_id TEXT NOT NULL, model_id TEXT NOT NULL, input_tokens INTEGER NOT NULL, output_tokens INTEGER NOT NULL,
      estimated_cost_usd REAL, cost_known INTEGER NOT NULL)`);
    await insertModelUsage(client, {
      id: "usage-1", timestamp: new Date().toISOString(), botId: "bot", conversationId: "dm:bot",
      providerId: "openai-compatible", modelId: "local-model", inputTokens: 10, outputTokens: 5, estimatedCostUsd: null,
    });
    const rows = await client.execute("SELECT provider_id, model_id, input_tokens, output_tokens, estimated_cost_usd, cost_known FROM model_usage WHERE id = 'usage-1'");
    expect(rows.rows[0]).toMatchObject({ provider_id: "openai-compatible", model_id: "local-model", input_tokens: 10, output_tokens: 5, cost_known: 0 });
    expect(rows.rows[0]?.estimated_cost_usd).toBeNull();
    await client.close();
  });

  it("returns a clear error for an unknown provider", async () => {
    await expect(buildModelFallbacks({ providerId: "missing", modelId: "x" }, [])).rejects.toThrow('Unknown model provider "missing"');
  });

  it("defaults legacy bots to OpenAI-compatible when that is the only configured provider", () => {
    vi.stubEnv("NEBIUS_API_KEY", "");
    vi.stubEnv("OPENAI_COMPATIBLE_BASE_URL", "http://localhost:11434/v1");
    vi.stubEnv("OPENAI_COMPATIBLE_API_KEY", "local-secret-key");
    vi.stubEnv("OPENAI_COMPATIBLE_MODEL", "models/qwen-local");
    const route = resolveModelRoute({ model: "MiniMaxAI/MiniMax-M3" });
    expect(route.primary).toEqual({ providerId: "openai-compatible", modelId: "qwen-local" });
    expect(route.notice).toContain("Saved provider");
  });

  it("strips the models/ prefix", () => {
    expect(normalizeModelSelection({ providerId: "openai-compatible", modelId: "models/gemini-3.5-flash" }).modelId).toBe("gemini-3.5-flash");
  });

  it("retries 503 with backoff then records the fallback model that answered", async () => {
    vi.stubEnv("NEBIUS_API_KEY", "");
    vi.stubEnv("OPENAI_COMPATIBLE_BASE_URL", "https://provider.invalid/v1");
    vi.stubEnv("OPENAI_COMPATIBLE_API_KEY", "key-never-return-this");
    const seen: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { model: string };
      seen.push(body.model);
      if (body.model === "primary") return new Response(JSON.stringify({ error: { message: "temporarily unavailable" } }), { status: 503, headers: { "retry-after": "0" } });
      return completion("fallback answered");
    }));
    const choices = await buildModelFallbacks({ providerId: "openai-compatible", modelId: "primary" }, [{ providerId: "openai-compatible", modelId: "fallback" }]);
    const agent = new Agent({ id: "http-fallback", name: "HTTP fallback", instructions: "Reply shortly.", model: choices });
    const result = await agent.generate("Say hello.");
    expect(result.text).toContain("fallback answered");
    expect(seen.at(-1)).toBe("fallback");
    expect(seen.slice(0, -1).every((model) => model === "primary")).toBe(true);
  }, 20_000);

  it("retries 429 responses with backoff before succeeding", async () => {
    vi.stubEnv("NEBIUS_API_KEY", "");
    vi.stubEnv("OPENAI_COMPATIBLE_BASE_URL", "https://provider.invalid/v1");
    let calls = 0;
    vi.stubGlobal("fetch", vi.fn(async () => ++calls < 3
      ? new Response(JSON.stringify({ error: { message: "rate limited" } }), { status: 429, headers: { "retry-after": "0" } })
      : completion("eventually answered")));
    const choices = await buildModelFallbacks({ providerId: "openai-compatible", modelId: "primary" }, []);
    const agent = new Agent({ id: "http-retry", name: "HTTP retry", instructions: "Reply shortly.", model: choices });
    const result = await agent.generate("Say hello.");
    expect(result.text).toContain("eventually answered");
    expect(calls).toBeGreaterThanOrEqual(3);
  }, 20_000);

  it("surfaces status and redacts secrets from provider errors", () => {
    vi.stubEnv("OPENAI_COMPATIBLE_API_KEY", "super-secret-token");
    const message = formatModelError(Object.assign(new Error("request failed with key=super-secret-token"), { statusCode: 404 }));
    expect(message).toContain("HTTP 404");
    expect(message).toContain("[REDACTED]");
    expect(message).not.toContain("super-secret-token");
  });
});
