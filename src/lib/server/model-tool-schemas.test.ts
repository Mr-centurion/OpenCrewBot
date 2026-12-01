import { createTavilySearchTool } from "@mastra/tavily";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { toolsForModelProvider } from "./model-tool-schemas";

function strictGoogleFunctionSchema(schema: z.ZodType): unknown {
  const json = z.toJSONSchema(schema);
  const visit = (value: unknown, path: string): void => {
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value)) {
      value.forEach((item, index) => visit(item, `${path}[${index}]`));
      return;
    }
    const object = value as Record<string, unknown>;
    if (typeof object.const === "boolean") throw new Error(`Google requires string enum values at ${path}.const`);
    if (Array.isArray(object.enum) && object.enum.some((item) => typeof item !== "string")) {
      throw new Error(`Google requires string enum values at ${path}.enum`);
    }
    for (const [key, child] of Object.entries(object)) visit(child, `${path}.${key}`);
  };
  visit(json, "parameters");
  return json;
}

const asZod = (schema: unknown) => schema as z.ZodType;

describe("provider-specific tool schemas", () => {
  it("sanitizes Tavily's boolean enum for strict Google function declarations", () => {
    const search = createTavilySearchTool({ apiKey: "test-only" });
    const original = { web_search: search };
    expect(() => strictGoogleFunctionSchema(asZod(search.inputSchema))).toThrow("string enum values");

    const sanitized = toolsForModelProvider(original, true).web_search as typeof search;
    expect(sanitized.execute).toBe(search.execute);
    expect(() => strictGoogleFunctionSchema(asZod(sanitized.inputSchema))).not.toThrow();
    expect(strictGoogleFunctionSchema(asZod(sanitized.inputSchema))).toMatchObject({
      properties: { includeRawContent: { type: "string", enum: ["markdown", "text"] } },
    });
  });

  it("passes the original schema and tool through unchanged for non-Google providers", () => {
    const search = createTavilySearchTool({ apiKey: "test-only" });
    const original = { web_search: search };
    const result = toolsForModelProvider(original, false);
    expect(result).toBe(original);
    expect(result.web_search).toBe(search);
    expect((result.web_search as typeof search).inputSchema).toBe(search.inputSchema);
    expect(() => strictGoogleFunctionSchema(asZod(search.inputSchema))).toThrow("string enum values");
  });
});
