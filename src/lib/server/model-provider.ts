import type { MastraModelConfig, OpenAICompatibleConfig } from "@mastra/core/llm";
import type { ModelOption } from "@/lib/shared/types";
import { keys } from "./config";
import { createMockModel } from "./mock-model";

export interface ModelSelection { providerId: string; modelId: string }
export interface ModelProvider {
  id: string;
  label: string;
  isConfigured(): boolean;
  listModels(fresh?: boolean): Promise<ModelOption[]>;
  buildModel(modelId: string): MastraModelConfig | Promise<MastraModelConfig>;
}

let nebiusCatalog: (fresh?: boolean) => Promise<ModelOption[]> = async () => [];
export function setNebiusCatalog(loader: (fresh?: boolean) => Promise<ModelOption[]>): void { nebiusCatalog = loader; }

export const nebiusProvider: ModelProvider = {
  id: "nebius",
  label: "Nebius Token Factory",
  isConfigured: keys.nebius,
  listModels: (fresh) => nebiusCatalog(fresh),
  buildModel: (modelId) => `nebius/${modelId}`,
};

export const openAICompatibleProvider: ModelProvider = {
  id: "openai-compatible",
  label: "OpenAI-compatible endpoint",
  isConfigured: keys.openAICompatible,
  async listModels(fresh = false) {
    const baseUrl = process.env.OPENAI_COMPATIBLE_BASE_URL?.replace(/\/$/, "");
    if (!baseUrl) return [];
    const cached = compatibleModelCache.get(baseUrl);
    if (!fresh && cached && Date.now() - cached.at < 60_000) return cached.models;
    try {
      const response = await fetch(`${baseUrl}/models`, {
        headers: process.env.OPENAI_COMPATIBLE_API_KEY ? { Authorization: `Bearer ${process.env.OPENAI_COMPATIBLE_API_KEY}` } : {},
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) return [];
      const data = (await response.json()) as { data?: Array<{ id?: string }> };
      const models = (data.data ?? []).filter((item): item is { id: string } => Boolean(item.id)).map(({ id }) => ({
        id, label: id, provider: "OpenAI-compatible", modelProvider: this.id, context: 0,
        tools: true, reasoning: false, vision: false, inputPerM: null, outputPerM: null, live: true,
      }));
      compatibleModelCache.set(baseUrl, { at: Date.now(), models });
      return models;
    } catch { return []; }
  },
  buildModel(modelId) {
    const baseURL = process.env.OPENAI_COMPATIBLE_BASE_URL?.replace(/\/$/, "");
    if (!baseURL) throw new Error("OpenAI-compatible provider is not configured: set OPENAI_COMPATIBLE_BASE_URL.");
    const model: OpenAICompatibleConfig = {
      providerId: "openai-compatible",
      modelId,
      url: baseURL,
      apiKey: process.env.OPENAI_COMPATIBLE_API_KEY || "local-no-key",
      api: "chat",
    };
    return model;
  },
};

const compatibleModelCache = new Map<string, { at: number; models: ModelOption[] }>();

export const modelProviders: readonly ModelProvider[] = [nebiusProvider, openAICompatibleProvider];

export function getModelProvider(providerId: string): ModelProvider {
  const provider = modelProviders.find((candidate) => candidate.id === providerId);
  if (!provider) throw new Error(`Unknown model provider "${providerId}". Available providers: ${modelProviders.map((p) => p.id).join(", ")}.`);
  return provider;
}

export async function resolveAgentModel(bot: { name: string; model: string; modelProvider?: string; modelFallbacks?: ModelSelection[] }, mockMode = false) {
  if (mockMode) return createMockModel(bot.name);
  return buildModelFallbacks(
    { providerId: bot.modelProvider ?? "nebius", modelId: bot.model },
    bot.modelFallbacks ?? [],
  );
}

export async function buildModelFallbacks(primary: ModelSelection, fallbacks: readonly ModelSelection[]): Promise<Array<{ id?: string; model: MastraModelConfig; maxRetries: number }>> {
  const candidates = [primary, ...fallbacks];
  const built: Array<{ id?: string; model: MastraModelConfig; maxRetries: number }> = [];
  const configurationErrors: string[] = [];
  for (const selection of candidates) {
    const provider = getModelProvider(selection.providerId);
    if (!provider.isConfigured()) {
      configurationErrors.push(`${provider.label} is not configured.`);
      continue;
    }
    try { built.push({ model: await provider.buildModel(selection.modelId), id: `${selection.providerId}/${selection.modelId}`, maxRetries: 0 }); }
    catch (error) { configurationErrors.push(error instanceof Error ? error.message : String(error)); }
  }
  if (!built.length) throw new Error(configurationErrors.join(" ") || "No configured model is available.");
  return built;
}
