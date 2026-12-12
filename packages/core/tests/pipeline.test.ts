import { describe, expect, it } from "vitest";
import { buildOrchestratorBootstrapPrompt, createDefaultPipeline, normalizePipelineConfig } from "../src/pipeline.js";

describe("Pipeline Presets & Prompt Compilation", () => {
  it("builds distinct presets with accurate defaults", () => {
    const full = createDefaultPipeline("full-swarm");
    expect(full.stages.every((s) => s.enabled)).toBe(true);
    expect(full.judgeCount).toBe(5);
    expect(full.scoreThreshold).toBe(8.0);

    const fast = createDefaultPipeline("fast-mode");
    expect(fast.stages.find((s) => s.id === "review")?.enabled).toBe(false);
    expect(fast.judgeCount).toBe(0);

    const reviewOnly = createDefaultPipeline("review-only");
    expect(reviewOnly.stages.filter((s) => s.enabled).map((s) => s.id)).toEqual(["review"]);
    expect(reviewOnly.autoMerge).toBe(false);
  });

  it("compiles README.md and project description into orchestrator bootstrap prompt", () => {
    const cfg = normalizePipelineConfig({
      preset: "custom",
      scoreThreshold: 8.5,
      autoMerge: false,
      testCommand: "pnpm test"
    });
    const prompt = buildOrchestratorBootstrapPrompt({
      sessionName: "Campus Hackathon",
      repoUrl: "https://github.com/Asociatie-studenti-SA/swarm-hub",
      readmeContent: "# SwarmHub\nMulti-laptop orchestrator.",
      projectDescription: "Build Windows & Linux desktop app.",
      pipeline: cfg,
      hubUrl: "http://192.168.1.50:8787"
    });

    expect(prompt).toContain("Campus Hackathon");
    expect(prompt).toContain("pnpm test");
    expect(prompt).toContain("8.5/10");
    expect(prompt).toContain("Require human approval");
    expect(prompt).toContain("Build Windows & Linux desktop app.");
    expect(prompt).toContain("# SwarmHub");
  });
});
