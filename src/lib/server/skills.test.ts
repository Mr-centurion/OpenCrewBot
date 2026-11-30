import { describe, expect, it, vi } from "vitest";
import type { Bot } from "@/lib/shared/types";
import { loadAgentProfiles } from "./agent-profiles";
import { executeGated } from "./permissions";
import { systemPrompt } from "./prompt";
import { chooseSkills, loadSkills } from "./skills";

describe("file-backed skills and agent profiles", () => {
  it("loads all eight Markdown skills and their tool metadata", () => {
    const skills = loadSkills();
    expect(skills).toHaveLength(8);
    expect(skills.map((skill) => skill.name)).toEqual(expect.arrayContaining([
      "Market Research", "Competitor Analysis", "Financial Modelling", "Presentation Creation",
      "Email Drafting", "Code Review", "Data Analysis", "Lead Generation",
    ]));
    expect(skills.find((skill) => skill.id === "market-research")?.tools).toEqual(["web_search", "read_page"]);
  });

  it("selects relevant skills from task keywords", () => {
    const chosen = chooseSkills([], "Research the MeetUniversity competitors", ["web_search", "read_page"]);
    expect(chosen.map((skill) => skill.id)).toContain("competitor-analysis");
    expect(chosen.map((skill) => skill.id)).toContain("market-research");
  });

  it("injects chosen skill instructions into the system prompt", () => {
    const bot = { id: "researcher", name: "Researcher", handle: "researcher", title: "Research", description: "", instructions: "", emoji: "🔎", color: "#fff",
      model: "model", tools: { webSearch: true, memory: false, codeMode: false, browser: false, askUser: false }, connections: [],
      approval: "ask", skills: [], pinned: false, createdAt: "2026-01-01" } as Bot;
    const prompt = systemPrompt(bot, [], [], "Research the market", ["web_search", "read_page"]);
    expect(prompt).toContain("## Relevant skills");
    expect(prompt).toContain("Market Research");
  });

  it("does not select a skill whose required tool the agent lacks", () => {
    const chosen = chooseSkills(["market-research"], "Research the market", []);
    expect(chosen).toEqual([]);
  });

  it("loads eight distinct seeded agent definitions with required configuration", () => {
    const agents = loadAgentProfiles();
    expect(agents).toHaveLength(8);
    expect(new Set(agents.map((agent) => agent.name)).size).toBe(8);
    expect(agents.map((agent) => agent.name)).toContain("Chief of Staff");
    expect(agents.every((agent) => agent.role && agent.persona && agent.model.providerId && agent.model.modelId
      && agent.skills.length && agent.permissionLevel && agent.expectedOutputFormat)).toBe(true);
    for (const name of ["Market Researcher", "Competitor Analyst"]) {
      const agent = agents.find((item) => item.name === name)!;
      expect(agent.permissionLevel).toBe("controlled");
      expect(agent.permissionPolicy).toEqual({ allowedToolIds: ["web_search", "read_page", "crawl_site"], maxActionsPerRun: 8 });
    }
  });

  it("keeps the central permission gate authoritative after skill selection", async () => {
    const selected = chooseSkills(["market-research"], "research competitors", ["web_search", "read_page"]);
    expect(selected.map((skill) => skill.id)).toContain("market-research");
    const executor = vi.fn();
    await expect(executeGated({ actor: "agent", botId: "bot", conversationId: "chat", toolId: "web_search",
      category: "mcp", argsSummary: "{}", external: true }, executor, {
      permissionLevel: "full", registeredToolIds: [], allowedToolIds: ["web_search"],
    }, { audit: async () => {} })).rejects.toThrow("Tool is not registered");
    expect(executor).not.toHaveBeenCalled();
  });
});
