/** Normalize IDs returned by OpenAI-compatible catalogs such as Gemini's. */
export function normalizeOpenAICompatibleModelId(modelId: string): string {
  return modelId.trim().replace(/^models\//i, "");
}
