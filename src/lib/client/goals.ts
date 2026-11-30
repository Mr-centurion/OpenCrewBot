import type { TaskRecord } from "@/lib/shared/types";

export function goalTaskDependencies(task: TaskRecord, tasks: TaskRecord[]): string[] {
  return task.dependsOn.map((id) => tasks.find((candidate) => candidate.id === id)?.title ?? id);
}
