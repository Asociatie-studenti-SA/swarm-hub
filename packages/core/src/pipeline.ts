import fs from "node:fs";
import path from "node:path";
import type { PipelineConfig, PipelinePreset, PipelineStageConfig, StoredPipelineSession } from "./types.js";

const DEFAULT_STAGE_DEFS: Record<PipelineStageConfig["id"], Omit<PipelineStageConfig, "enabled">> = {
  spec: {
    id: "spec",
    label: "Spec & Contract",
    rules: "Author docs/SPEC.md defining stack, file ownership table, module APIs, data shapes, and acceptance criteria before parallel builds."
  },
  plan: {
    id: "plan",
    label: "Task Breakdown",
    rules: "Split the project into small decoupled subtasks (1-5 files each) with disjoint scope_paths and test commands."
  },
  build: {
    id: "build",
    label: "Parallel Build",
    rules: "Dispatch subtasks to online workers with most free slots. Each worker isolates edits in a git worktree and passes tests before opening a PR."
  },
  review: {
    id: "review",
    label: "Multi-Judge Review",
    rules: "Run read-only remote judge panels across workers. Require average score >= threshold; otherwise trigger a redo with feedback."
  },
  merge: {
    id: "merge",
    label: "PR Merge & Sync",
    rules: "Merge passing PRs onto main, update canonical facts/main SHA, and broadcast MAIN_UPDATED to all workers."
  }
};

export function createDefaultPipeline(preset: PipelinePreset = "full-swarm"): PipelineConfig {
  const enabledByPreset: Record<PipelinePreset, Record<PipelineStageConfig["id"], boolean>> = {
    "full-swarm": { spec: true, plan: true, build: true, review: true, merge: true },
    "fast-mode": { spec: false, plan: true, build: true, review: false, merge: true },
    "review-only": { spec: false, plan: false, build: false, review: true, merge: false },
    custom: { spec: true, plan: true, build: true, review: true, merge: true }
  };

  const map = enabledByPreset[preset] ?? enabledByPreset["full-swarm"];
  const stages: PipelineStageConfig[] = (["spec", "plan", "build", "review", "merge"] as const).map((id) => ({
    ...DEFAULT_STAGE_DEFS[id],
    enabled: map[id]
  }));

  return {
    preset,
    stages,
    judgeCount: preset === "fast-mode" ? 0 : 5,
    scoreThreshold: 8.0,
    maxRetries: 3,
    autoMerge: preset !== "review-only",
    testCommand: "npm test",
    reserveRamMb: 1536,
    slotRamMb: 600
  };
}

export function normalizePipelineConfig(input: Partial<PipelineConfig>): PipelineConfig {
  const base = createDefaultPipeline(input.preset || "custom");
  const stages = base.stages.map((def) => {
    const incoming = input.stages?.find((s) => s.id === def.id);
    return incoming
      ? {
          id: def.id,
          label: incoming.label?.trim() || def.label,
          enabled: Boolean(incoming.enabled),
          rules: incoming.rules ?? def.rules
        }
      : def;
  });

  return {
    preset: input.preset || base.preset,
    stages,
    judgeCount: Math.max(0, Math.min(10, Number(input.judgeCount ?? base.judgeCount))),
    scoreThreshold: Math.max(1, Math.min(10, Number(input.scoreThreshold ?? base.scoreThreshold))),
    maxRetries: Math.max(0, Math.min(10, Number(input.maxRetries ?? base.maxRetries))),
    autoMerge: Boolean(input.autoMerge ?? base.autoMerge),
    testCommand: String(input.testCommand || base.testCommand).trim() || "npm test",
    reserveRamMb: Math.max(512, Number(input.reserveRamMb ?? base.reserveRamMb)),
    slotRamMb: Math.max(256, Number(input.slotRamMb ?? base.slotRamMb))
  };
}

export function buildOrchestratorBootstrapPrompt(session: {
  sessionName: string;
  repoUrl: string;
  readmeContent?: string;
  projectDescription?: string;
  pipeline: PipelineConfig;
  hubUrl?: string;
}): string {
  const activeStages = session.pipeline.stages.filter((s) => s.enabled);
  const stageLines = activeStages.map((s, idx) => `${idx + 1}. **${s.label}** (\`${s.id}\`): ${s.rules}`).join("\n");

  const sections = [
    `# SwarmHub Orchestrator Mission: ${session.sessionName}`,
    ``,
    `You are the **Lead Orchestrator** (\`role="orchestrator"\`, \`allowed_paths=["**"]\`).`,
    `Target repository: ${session.repoUrl || "(local repository)"}`,
    session.hubUrl ? `SwarmHub MCP endpoint: ${session.hubUrl}/mcp` : "",
    ``,
    `## Active Pipeline (${session.pipeline.preset})`,
    stageLines || "No stages enabled.",
    ``,
    `## Pipeline Parameters`,
    `- Test command: \`${session.pipeline.testCommand}\``,
    `- Remote Judges per PR: ${session.pipeline.judgeCount} (pass threshold: ${session.pipeline.scoreThreshold}/10, max retries: ${session.pipeline.maxRetries})`,
    `- Merge policy: ${session.pipeline.autoMerge ? "Auto-merge passing PRs" : "Require human approval in SwarmHub UI before merging"}`,
    `- Worker RAM reserve floor: ${session.pipeline.reserveRamMb} MB`,
    ``
  ];

  if (session.projectDescription?.trim()) {
    sections.push(`## Project Description / Brief`, session.projectDescription.trim(), ``);
  }

  if (session.readmeContent?.trim()) {
    const trimmedReadme =
      session.readmeContent.length > 6000
        ? `${session.readmeContent.slice(0, 6000)}\n\n...(truncated)`
        : session.readmeContent.trim();
    sections.push(`## README.md Context`, trimmedReadme, ``);
  }

  sections.push(
    `## Execution Rules`,
    `1. Call \`register_agent\` with role="orchestrator" and inspect \`get_swarm_status\`.`,
    `2. Create scoped tasks via \`create_task\` with disjoint \`scope_paths\` so connected workers never conflict.`,
    `3. Answer worker \`ask_decision\` tickets promptly via \`answer_decision\`, and keep \`set_fact\` updated when shared contracts change.`,
    `4. Never push unverified code directly to main. Coordinate builds through branches, PRs, and the configured review policy.`
  );

  return sections.filter((line) => line !== undefined).join("\n");
}

export function scaffoldRepoBriefFiles(repoDir: string, session: StoredPipelineSession): string[] {
  if (!repoDir || !fs.existsSync(repoDir)) return [];
  const written: string[] = [];

  if (session.readme_content.trim()) {
    const readmePath = path.join(repoDir, "README.md");
    if (!fs.existsSync(readmePath)) {
      fs.writeFileSync(readmePath, session.readme_content, "utf8");
      written.push(readmePath);
    }
  }

  const briefPath = path.join(repoDir, "ORCHESTRATOR_README.md");
  const prompt = buildOrchestratorBootstrapPrompt({
    sessionName: session.session_name,
    repoUrl: session.repo_url,
    readmeContent: session.readme_content,
    projectDescription: session.project_description,
    pipeline: session.config
  });
  fs.writeFileSync(briefPath, `${prompt}\n`, "utf8");
  written.push(briefPath);
  return written;
}
