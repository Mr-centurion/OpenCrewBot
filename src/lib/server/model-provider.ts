import type { MastraModelConfig, OpenAICompatibleConfig } from "@mastra/core/llm";
import type { ModelOption } from "@/lib/shared/types";
import { normalizeOpenAICompatibleModelId } from "../shared/model-ids";
import { isGoogleGenerativeLanguageEndpoint, keys } from "./config";
import { createMockModel } from "./mock-model";

export interface ModelSelection { providerId: string; modelId: string }
export interface ModelRoute {
  primary: ModelSelection;
  fallbacks: ModelSelection[];
  notice?: string;
}
export interface ModelProvider {
  id: string;
  label: string;
  isConfigured(): boolean;
  listModels(fresh?: boolean): Promise<ModelOption[]>;
  buildModel(modelId: string): MastraModelConfig | Promise<MastraModelConfig>;
}

let nebiusCatalog: (fresh?: boolean) => Promise<ModelOption[]> = async () => [];
export function setNebiusCatalog(loader: (fresh?: boolean) => Promise<ModelOption[]>): void { nebiusCatalog = loader; }

// Verified against the configured Gemini OpenAI-compatible endpoint during
// development. Local/hosted users can replace both defaults in .env.
export const DEFAULT_OPENAI_COMPATIBLE_MODEL = "gemini-3.5-flash";
export const DEFAULT_OPENAI_COMPATIBLE_FALLBACK_MODEL = "gemini-3.1-flash-lite";

export function openAICompatibleModelDefaults(): { primary: string; fallback: string } {
  return {
    primary: normalizeOpenAICompatibleModelId(process.env.OPENAI_COMPATIBLE_MODEL || DEFAULT_OPENAI_COMPATIBLE_MODEL),
    fallback: normalizeOpenAICompatibleModelId(process.env.OPENAI_COMPATIBLE_FALLBACK_MODEL || DEFAULT_OPENAI_COMPATIBLE_FALLBACK_MODEL),
  };
}

export function defaultModelFallbacks(providerId: string): ModelSelection[] {
  if (providerId !== "openai-compatible") return [];
  const { fallback } = openAICompatibleModelDefaults();
  return fallback ? [{ providerId, modelId: fallback }] : [];
}

export function normalizeModelSelection(selection: ModelSelection): ModelSelection {
  return selection.providerId === "openai-compatible"
    ? { ...selection, modelId: normalizeOpenAICompatibleModelId(selection.modelId) }
    : selection;
}

/** Resolve legacy/unconfigured bot choices to the available provider explicitly. */
export function resolveModelRoute(
  bot: { model: string; modelProvider?: string; modelFallbacks?: ModelSelection[] },
  defaultNebiusModel = "MiniMaxAI/MiniMax-M3",
): ModelRoute {
  const savedProviderId = bot.modelProvider ?? "nebius";
  const savedProvider = modelProviders.find((provider) => provider.id === savedProviderId);
  if (!savedProvider) {
    throw new Error(`Unknown model provider "${savedProviderId}". Available providers: ${modelProviders.map((provider) => provider.id).join(", ")}.`);
  }

  const savedModel = savedProviderId === "openai-compatible"
    ? normalizeOpenAICompatibleModelId(bot.model || openAICompatibleModelDefaults().primary)
    : (bot.model || defaultNebiusModel);
  let primary: ModelSelection = { providerId: savedProviderId, modelId: savedModel };
  let notice: string | undefined;
  if (!savedProvider.isConfigured() && openAICompatibleProvider.isConfigured()) {
    primary = { providerId: "openai-compatible", modelId: openAICompatibleModelDefaults().primary };
    notice = `Saved provider ${savedProvider.label} is not configured. This turn is using the OpenAI-compatible endpoint model ${primary.modelId}.`;
  } else if (!savedProvider.isConfigured() && nebiusProvider.isConfigured()) {
    primary = { providerId: "nebius", modelId: savedProviderId === "nebius" ? savedModel : defaultNebiusModel };
    notice = `Saved provider ${savedProvider.label} is not configured. This turn is using the configured Nebius model ${primary.modelId}.`;
  }

  const fallbacks = (bot.modelFallbacks ?? []).map(normalizeModelSelection);
  if (primary.providerId === "openai-compatible") {
    const envFallback = openAICompatibleModelDefaults().fallback;
    if (envFallback !== primary.modelId && !fallbacks.some((candidate) => candidate.providerId === "openai-compatible" && candidate.modelId === envFallback)) {
      fallbacks.push({ providerId: "openai-compatible", modelId: envFallback });
    }
  }
  return { primary, fallbacks, notice };
}

export function defaultModelSelection(defaultNebiusModel = "MiniMaxAI/MiniMax-M3"): ModelSelection {
  return keys.openAICompatible() && !keys.nebius()
    ? { providerId: "openai-compatible", modelId: openAICompatibleModelDefaults().primary }
    : { providerId: "nebius", modelId: defaultNebiusModel };
}

export function defaultModelFallbacksFor(selection: ModelSelection): ModelSelection[] {
  if (selection.providerId === "openai-compatible") {
    const fallback = openAICompatibleModelDefaults().fallback;
    return fallback && fallback !== selection.modelId ? [{ providerId: selection.providerId, modelId: fallback }] : [];
  }
  return [];
}

function escapeRegExp(value: string): string { return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }

/** Convert upstream errors to safe, status-bearing messages for chat and task state. */
export function formatModelError(error: unknown): string {
  const candidate = error as { message?: unknown; statusCode?: unknown; status?: unknown; responseBody?: unknown; responseText?: unknown;
    response?: { status?: unknown; body?: unknown; responseBody?: unknown }; cause?: unknown } | null;
  const status = [candidate?.statusCode, candidate?.status, candidate?.response?.status].find((value) => Number.isInteger(Number(value)));
  let message = error instanceof Error ? error.message : String(error ?? "Unknown model provider error.");
  message = redactModelSecrets(message);
  const rawBody = candidate?.responseBody ?? candidate?.responseText ?? candidate?.response?.responseBody ?? candidate?.response?.body;
  if (rawBody !== undefined && rawBody !== null && rawBody !== "") {
    const bodyText = typeof rawBody === "string" ? rawBody : JSON.stringify(rawBody);
    message += ` Response body: ${redactModelSecrets(bodyText).slice(0, 500)}`;
  }
  return status
    ? `Model provider returned HTTP ${Number(status)}: ${message}`
    : `Model provider request failed: ${message}`;
}

export function redactModelSecrets(input: string): string {
  let message = input;
  const apiKey = process.env.OPENAI_COMPATIBLE_API_KEY;
  if (apiKey) message = message.replace(new RegExp(escapeRegExp(apiKey), "g"), "[REDACTED]");
  const googleApiKey = process.env.GOOGLE_GENERATIVE_AI_API_KEY;
  if (googleApiKey) message = message.replace(new RegExp(escapeRegExp(googleApiKey), "g"), "[REDACTED]");
  message = message
    .replace(/Bearer\s+\S+/gi, "Bearer [REDACTED]")
    .replace(/([?&](?:key|api[_-]?key|token)=)[^&\s]+/gi, "$1[REDACTED]")
    .replace(/\b(password|passwd|secret|api[_-]?key|token|authorization|credential)\s*[:=]\s*\S+/gi, "$1=[REDACTED]")
    .slice(0, 1200);
  return message;
}

type MarkedFetch = typeof fetch & { __opencrewbotGoogleFetchRedaction?: true };

/** Keep raw Google error bodies from Mastra/AI SDK loggers; successful streams pass through untouched. */
export function installGoogleErrorBodyRedaction(): void {
  const currentFetch = globalThis.fetch as MarkedFetch;
  if (currentFetch.__opencrewbotGoogleFetchRedaction) return;
  const wrapped: MarkedFetch = async (input, init) => {
    const response = await currentFetch(input, init);
    const url = input instanceof Request ? input.url : String(input);
    let isGoogleApi = false;
    try { isGoogleApi = new URL(url).hostname === "generativelanguage.googleapis.com"; } catch { /* non-URL fetch input */ }
    if (!isGoogleApi || response.ok) return response;
    const body = redactModelSecrets(await response.text());
    const headers = new Headers(response.headers);
    headers.delete("content-length");
    headers.delete("content-encoding");
    return new Response(body, { status: response.status, statusText: response.statusText, headers });
  };
  Object.defineProperty(wrapped, "__opencrewbotGoogleFetchRedaction", { value: true });
  globalThis.fetch = wrapped;
}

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
    const configured = openAICompatibleModelDefaults();
    const configuredOptions = [configured.primary, configured.fallback].filter(Boolean).map((id) => ({
      id, label: id, provider: "OpenAI-compatible", modelProvider: this.id, context: 0,
      tools: true, reasoning: false, vision: false, inputPerM: null, outputPerM: null, live: false,
    } satisfies ModelOption));
    const mergeConfigured = (models: ModelOption[]) => {
      const byId = new Map(models.map((model) => [model.id, model]));
      for (const option of configuredOptions) if (!byId.has(option.id)) byId.set(option.id, option);
      return [...byId.values()];
    };
    if (isGoogleGenerativeLanguageEndpoint()) return mergeConfigured([]);
    if (!fresh && cached && Date.now() - cached.at < 60_000) return mergeConfigured(cached.models);
    try {
      const response = await fetch(`${baseUrl}/models`, {
        headers: process.env.OPENAI_COMPATIBLE_API_KEY ? { Authorization: `Bearer ${process.env.OPENAI_COMPATIBLE_API_KEY}` } : {},
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) return mergeConfigured([]);
      const data = (await response.json()) as { data?: Array<{ id?: string }> };
      const models = (data.data ?? []).filter((item): item is { id: string } => Boolean(item.id)).map(({ id }) => {
        const normalizedId = normalizeOpenAICompatibleModelId(id);
        return {
        id: normalizedId, label: normalizedId, provider: "OpenAI-compatible", modelProvider: this.id, context: 0,
        tools: true, reasoning: false, vision: false, inputPerM: null, outputPerM: null, live: true,
      }; });
      compatibleModelCache.set(baseUrl, { at: Date.now(), models });
      return mergeConfigured(models);
    } catch { return mergeConfigured([]); }
  },
  buildModel(modelId) {
    const baseURL = process.env.OPENAI_COMPATIBLE_BASE_URL?.replace(/\/$/, "");
    if (!baseURL) throw new Error("OpenAI-compatible provider is not configured: set OPENAI_COMPATIBLE_BASE_URL.");
    if (isGoogleGenerativeLanguageEndpoint(baseURL)) {
      if (!keys.googleGenerativeAI()) throw new Error("Google Gemini endpoint detected. Set GOOGLE_GENERATIVE_AI_API_KEY to use Mastra's native Google model adapter.");
      installGoogleErrorBodyRedaction();
      return `google/${normalizeOpenAICompatibleModelId(modelId)}`;
    }
    const model: OpenAICompatibleConfig = {
      providerId: "openai-compatible",
      modelId: normalizeOpenAICompatibleModelId(modelId),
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
  const route = resolveModelRoute(bot);
  return buildModelFallbacks(route.primary, route.fallbacks);
}

export async function buildModelFallbacks(primary: ModelSelection, fallbacks: readonly ModelSelection[]): Promise<Array<{ id?: string; model: MastraModelConfig; maxRetries: number }>> {
  const candidates = [primary, ...fallbacks].map(normalizeModelSelection);
  const built: Array<{ id?: string; model: MastraModelConfig; maxRetries: number }> = [];
  const configurationErrors: string[] = [];
  for (const selection of candidates) {
    const provider = getModelProvider(selection.providerId);
    if (selection.providerId === "openai-compatible" && isGoogleGenerativeLanguageEndpoint() && !keys.googleGenerativeAI()) {
      configurationErrors.push("Google Gemini endpoint detected. Set GOOGLE_GENERATIVE_AI_API_KEY to use Mastra's native Google model adapter.");
      continue;
    }
    if (!provider.isConfigured()) {
      configurationErrors.push(`${provider.label} is not configured.`);
      continue;
    }
    try {
      built.push({
        model: await provider.buildModel(selection.modelId),
        id: `${selection.providerId}/${selection.modelId}`,
        // Keep Mastra's outer loop from multiplying the OpenAI SDK's two
        // transient HTTP retries (429/503) before advancing to fallback.
        maxRetries: 0,
      });
    }
    catch (error) { configurationErrors.push(error instanceof Error ? error.message : String(error)); }
  }
  if (!built.length) throw new Error(configurationErrors.join(" ") || "No configured model is available.");
  return built;
}
