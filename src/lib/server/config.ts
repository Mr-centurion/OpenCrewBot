import { existsSync, mkdirSync, renameSync } from "node:fs";
import { resolve } from "node:path";
import type { AppStatus } from "@/lib/shared/types";
import { normalizeOpenAICompatibleModelId } from "../shared/model-ids";

// The data folder is chosen at runtime, so keep the bundler from tracing it.
export const DATA_DIR = resolve(/*turbopackIgnore: true*/ process.env.OPENCREWBOT_DATA_DIR || "./data");
export const WORKSPACES_DIR = resolve(DATA_DIR, "workspaces");
mkdirSync(WORKSPACES_DIR, { recursive: true });

// The app was called CrewRoom before; carry an existing database over once.
const APP_DB_PATH = resolve(DATA_DIR, "opencrewbot.db");
const LEGACY_DB_PATH = resolve(DATA_DIR, "crewroom.db");
if (!existsSync(APP_DB_PATH) && existsSync(LEGACY_DB_PATH)) renameSync(LEGACY_DB_PATH, APP_DB_PATH);

export const APP_DB_URL = `file:${APP_DB_PATH}`;
export const MASTRA_DB_URL = `file:${resolve(DATA_DIR, "mastra.db")}`;

/** The single local owner every bot thread belongs to. */
export const OWNER_ID = "owner";

/** Detect Google's OpenAI-compatible URL; those calls use Mastra's native Google adapter. */
export function isGoogleGenerativeLanguageEndpoint(value = process.env.OPENAI_COMPATIBLE_BASE_URL || ""): boolean {
  try {
    const url = new URL(value);
    return url.hostname === "generativelanguage.googleapis.com" && /\/v\d+(?:beta\d*)?\/openai(?:\/|$)/i.test(url.pathname);
  } catch { return false; }
}

export const keys = {
  nebius: () => Boolean(process.env.NEBIUS_API_KEY),
  googleGenerativeAI: () => Boolean(process.env.GOOGLE_GENERATIVE_AI_API_KEY),
  openAICompatible: () => Boolean(process.env.OPENAI_COMPATIBLE_BASE_URL) && (!isGoogleGenerativeLanguageEndpoint() || Boolean(process.env.GOOGLE_GENERATIVE_AI_API_KEY)),
  tavily: () => Boolean(process.env.TAVILY_API_KEY),
  jev: () => Boolean(process.env.TYPESAFE_API_KEY),
  browserbase: () => Boolean(process.env.BROWSERBASE_API_KEY),
  composio: () => Boolean(process.env.COMPOSIO_API_KEY),
};

/** Without a Nebius key, bots run on a scripted local model so the UI still works. */
export const isMock = () => !keys.nebius() && !keys.openAICompatible();

export function appStatus(): AppStatus {
  return {
    mock: isMock(),
    keys: { nebius: keys.nebius(), openAICompatible: keys.openAICompatible(), googleGenerativeAI: keys.googleGenerativeAI(), tavily: keys.tavily(), jev: keys.jev(), browserbase: keys.browserbase(), composio: keys.composio() },
    modelDefaults: keys.openAICompatible() ? {
      providerId: "openai-compatible",
      modelId: normalizeOpenAICompatibleModelId(process.env.OPENAI_COMPATIBLE_MODEL || "gemini-3.5-flash"),
      fallbackModelId: normalizeOpenAICompatibleModelId(process.env.OPENAI_COMPATIBLE_FALLBACK_MODEL || "gemini-3.1-flash-lite"),
    } : undefined,
    dataDir: DATA_DIR,
  };
}
