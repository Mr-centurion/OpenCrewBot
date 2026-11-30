import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import type { BotTools, PermissionLevel, PermissionPolicyConfig } from "@/lib/shared/types";
import { defaultModelSelection } from "./model-provider";

export interface AgentProfile {
  name: string;
  role: string;
  persona: string;
  model: { providerId: string; modelId: string };
  skills: string[];
  permissionLevel: PermissionLevel;
  permissionPolicy?: PermissionPolicyConfig;
  expectedOutputFormat: string;
  tools: BotTools;
  emoji: string;
  color: string;
}

export function loadAgentProfiles(directory = resolve(process.cwd(), "agents")): AgentProfile[] {
  return readdirSync(directory).filter((file) => file.endsWith(".json")).sort().map((file) => {
    const value = JSON.parse(readFileSync(join(directory, file), "utf8")) as AgentProfile;
    if (!value.name || !value.role || !value.persona || !value.model?.providerId || !value.model?.modelId
      || !Array.isArray(value.skills) || !value.permissionLevel || !value.expectedOutputFormat || !value.tools) {
      throw new Error(`Invalid seeded agent profile: ${file}`);
    }
    const model = defaultModelSelection();
    if (model.providerId === "openai-compatible") value.model = model;
    return value;
  });
}
