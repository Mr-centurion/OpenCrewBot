export type MemoryToolState = "running" | "awaiting-approval" | "done" | "error" | "denied";

export function memoryToolPresentation(input: {
  label: string;
  detail?: string;
  preview?: string;
  status: MemoryToolState;
}) {
  if (input.status === "error") {
    return { label: "Memory save failed", detail: input.preview || input.detail || "The memory tool returned an error." };
  }
  if (input.status === "done") return { label: "Saved to memory", detail: input.detail };
  return { label: "Saving to memory", detail: input.detail };
}
