import type { ToolsInput } from "@mastra/core/agent";
import { z } from "zod";

/**
 * Google function declarations do not accept Tavily's boolean literal inside
 * includeRawContent's enum. Keep the existing gated tool executor and replace
 * only the Google-facing validation/schema with its supported string options.
 */
export function toolsForModelProvider(tools: ToolsInput, googleNative: boolean): ToolsInput {
  if (!googleNative) return tools;
  const search = tools.web_search as (Record<string, unknown> & { inputSchema?: z.ZodType }) | undefined;
  const schema = search?.inputSchema as (z.ZodObject<any> & {
    omit?: (shape: Record<string, true>) => z.ZodObject<any>;
  }) | undefined;
  if (!search || !schema || typeof schema.omit !== "function" || !("includeRawContent" in schema.shape)) return tools;

  const googleSchema = schema
    .omit({ includeRawContent: true })
    .extend({ includeRawContent: z.enum(["markdown", "text"]).optional()
      .describe("Include cleaned HTML content of each result as markdown or text; omit to disable") });
  return { ...tools, web_search: { ...search, inputSchema: googleSchema } } as ToolsInput;
}
