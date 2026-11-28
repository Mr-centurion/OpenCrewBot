import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Bot } from "@/lib/shared/types";

export interface Skill {
  id: string;
  name: string;
  description: string;
  tools: string[];
  keywords: string[];
  instructions: string;
}

function listField(frontmatter: string, key: string): string[] {
  const match = frontmatter.match(new RegExp(`^${key}:\\s*\\n((?:[ \\t]+-\\s+[^\\n]+\\n?)*)`, "m"));
  return match?.[1].split("\n").map((line) => line.replace(/^\s*-\s*/, "").trim()).filter(Boolean) ?? [];
}

function parseSkill(file: string): Skill {
  const raw = readFileSync(file, "utf8");
  const match = raw.match(/^---\s*\n([\s\S]*?)\n---\s*\n([\s\S]*)$/);
  if (!match) throw new Error(`Skill file is missing frontmatter: ${file}`);
  const frontmatter = match[1];
  const name = frontmatter.match(/^name:\s*(.+)$/m)?.[1]?.trim();
  const description = frontmatter.match(/^description:\s*(.+)$/m)?.[1]?.trim();
  if (!name || !description) throw new Error(`Skill file must define name and description: ${file}`);
  const id = file.split(/[\\/]/).pop()!.replace(/\.md$/, "");
  return { id, name, description, tools: listField(frontmatter, "tools"), keywords: listField(frontmatter, "keywords"), instructions: match[2].trim() };
}

export function loadSkills(directory = resolve(process.cwd(), "skills")): Skill[] {
  return readdirSync(directory).filter((file) => file.endsWith(".md")).sort().map((file) => parseSkill(join(directory, file)));
}

/** Tools only constrain whether a skill is suitable; a skill never adds tools. */
export function chooseSkills(declared: readonly string[] = [], taskText = "", availableToolIds: readonly string[] = [], skills = loadSkills()): Skill[] {
  const normalizedTask = taskText.toLowerCase();
  const available = new Set(availableToolIds);
  return skills.filter((skill) => {
    const explicitlyDeclared = declared.includes(skill.id);
    const keywordMatch = skill.keywords.some((keyword) => normalizedTask.includes(keyword.toLowerCase()));
    return (explicitlyDeclared || keywordMatch) && skill.tools.every((tool) => available.has(tool));
  });
}

export function skillInstructions(bot: Bot, taskText: string, availableToolIds: readonly string[]): string {
  const chosen = chooseSkills(bot.skills ?? [], taskText, availableToolIds);
  if (!chosen.length) return "";
  return `## Relevant skills\n${chosen.map((skill) => `### ${skill.name}\n${skill.instructions}`).join("\n\n")}`;
}
