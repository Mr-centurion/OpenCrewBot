import { describe, expect, it } from "vitest";
import { memoryToolPresentation } from "../lib/shared/memory-tool-presentation";

describe("memory tool chip", () => {
  it("shows an error and the tool message when memory_add fails", () => {
    expect(memoryToolPresentation({
      label: "Saved to memory",
      detail: "I like tea",
      preview: "reason is required",
      status: "error",
    })).toEqual({ label: "Memory save failed", detail: "reason is required" });
  });
});
