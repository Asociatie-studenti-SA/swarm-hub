import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import os from "node:os";
import path from "node:path";
import { configureClientMcpFiles, mapCodingAppToIde } from "./autoconfig.js";
import {
  buildCliInvocation,
  detectInstalledClis,
  detectInstalledCodingApps,
  launchCodingApp,
  mapCodingAppToCli
} from "./cli-adapters.js";
import type { LocalGitWorktreeHelper } from "./git-local.js";
import { DEFAULT_JUDGE_PERSONAS, parseJudgeResultOutput } from "./orchestrator.js";
import type { SwarmEngine } from "./swarm.js";
import type {
  CliAdapterId,
  CodingAppId,
  LocalCapabilitiesReport,
  LocalCapabilityApp,
  LocalSubagentRecord,
  LocalSubagentStatus,
  RunnerLogEntry,
  TaskDifficulty,
  TaskPriority
} from "./types.js";

export interface LocalPoolConfig {
  swarm: SwarmEngine;
  localGit: LocalGitWorktreeHelper;
  repoDir: string;
  hubUrl: string;
  authToken: string;
  coreEntryPath: string;
  enabledApps: CodingAppId[];
  enabledClis?: CliAdapterId[];
  reserveRamMb?: number;
  slotRamMb?: number;
  maxSubagents?: number | "auto";
  testCommand?: string;
}

export interface SpawnLocalSubagentInput {
  role: string;
  prompt: string;
  task_id?: string;
  difficulty?: TaskDifficulty;
  priority?: TaskPriority;
  coding_app?: CodingAppId;
  cli_adapter?: CliAdapterId;
  model?: string;
  custom_command?: string;
  scope_paths?: string[];
  mode?: "auto-cli" | "gui-only";
  open_gui?: boolean;
  force?: boolean;
}

interface InternalSubagentEntry {
  record: LocalSubagentRecord;
  child: ChildProcess | null;
  logs: RunnerLogEntry[];
}

function buildOfflineSubagentPrompt(opts: {
  agentId: string;
  role: string;
  taskId?: string;
  taskTitle?: string;
  difficulty: TaskDifficulty;
  priority: TaskPriority;
  scopePaths: string[];
  acceptanceCriteria?: string[];
  worktreePath: string;
  branchName: string;
  hubUrl: string;
  testCommand: string;
  customPrompt: string;
}): string {
  const lines = [
    `# SwarmHub Offline Local Subagent`,
    `- Agent ID: \`${opts.agentId}\``,
    `- Role: \`${opts.role}\``,
    `- Worktree Directory: \`${opts.worktreePath}\``,
    `- Branch: \`${opts.branchName}\``,
    opts.taskId ? `- Assigned Task ID: \`${opts.taskId}\`${opts.taskTitle ? ` — ${opts.taskTitle}` : ""}` : "",
    `- Difficulty: \`${opts.difficulty}\` · Priority: \`${opts.priority}\``,
    `- Allowed Scope Paths: ${JSON.stringify(opts.scopePaths)}`,
    `- Local MCP Endpoint: ${opts.hubUrl}/mcp`,
    ``,
    `## Instructions`,
    opts.customPrompt.trim(),
    ``
  ];

  if (opts.acceptanceCriteria && opts.acceptanceCriteria.length > 0) {
    lines.push(`## Acceptance Criteria`);
    for (const c of opts.acceptanceCriteria) {
      lines.push(`- ${c}`);
    }
    lines.push(``);
  }

  lines.push(
    `## Offline Execution Rules`,
    `1. Only inspect and modify files inside your worktree (${opts.worktreePath}) matching allowed paths: ${JSON.stringify(opts.scopePaths)}.`,
    `2. Use SwarmHub MCP tools (\`claim_task\`, \`acquire_lock\`, \`set_fact\`, \`ask_decision\`, \`submit_deliverable\`) to coordinate with sibling subagents and the Orchestrator.`,
    `3. Run verification tests before finishing (\`${opts.testCommand}\`).`,
    `4. Commit your verified changes locally on branch \`${opts.branchName}\`. NEVER run \`git push\` or create a GitHub PR in offline mode.`,
    `5. Call \`submit_deliverable\` with \`branch_name="${opts.branchName}"\` and real \`verification_proof\` so the Orchestrator or user can merge your worktree locally.`
  );

  return lines.filter(Boolean).join("\n");
}

export class LocalSubagentPool extends EventEmitter {
  private readonly swarm: SwarmEngine;
  private readonly localGit: LocalGitWorktreeHelper;
  private readonly repoDir: string;
  private readonly hubUrl: string;
  private readonly authToken: string;
  private readonly coreEntryPath: string;
  private enabledApps: Set<CodingAppId>;
  private enabledClis: Set<CliAdapterId>;
  private reserveRamMb: number;
  private slotRamMb: number;
  private maxSubagents: number | "auto";
  private testCommand: string;
  private entries = new Map<string, InternalSubagentEntry>();

  constructor(cfg: LocalPoolConfig) {
    super();
    this.swarm = cfg.swarm;
    this.localGit = cfg.localGit;
    this.repoDir = path.resolve(cfg.repoDir);
    this.hubUrl = cfg.hubUrl;
    this.authToken = cfg.authToken;
    this.coreEntryPath = cfg.coreEntryPath;
    this.enabledApps = new Set(cfg.enabledApps.length > 0 ? cfg.enabledApps : ["antigravity", "kiro-crew", "codex", "claude-code"]);
    this.enabledClis = new Set(cfg.enabledClis && cfg.enabledClis.length > 0 ? cfg.enabledClis : ["agy", "kiro-cli", "codex", "claude", "gemini", "cursor-agent", "opencode"]);
    this.reserveRamMb = Math.max(512, cfg.reserveRamMb ?? 1536);
    this.slotRamMb = Math.max(256, cfg.slotRamMb ?? 600);
    this.maxSubagents = cfg.maxSubagents ?? "auto";
    this.testCommand = cfg.testCommand?.trim() || "npm test";
  }

  private getActiveCount(): number {
    let count = 0;
    for (const entry of this.entries.values()) {
      if (entry.record.status === "STARTING" || entry.record.status === "RUNNING") {
        count += 1;
      }
    }
    return count;
  }

  public getEffectiveMaxSlots(): number {
    const autoCap = Math.min(12, Math.max(2, os.cpus().length));
    if (this.maxSubagents === "auto") return autoCap;
    return Math.max(1, Math.min(16, Number(this.maxSubagents) || autoCap));
  }

  public getAllowedSlotsNow(): number {
    const freeRamMb = Math.round(os.freemem() / 1048576);
    const active = this.getActiveCount();
    const headroom = freeRamMb - this.reserveRamMb;
    if (headroom < 0) return active;
    const extra = Math.floor(headroom / this.slotRamMb);
    const total = active === 0 ? Math.max(1, extra) : active + extra;
    return Math.min(this.getEffectiveMaxSlots(), total);
  }

  public updateLimits(opts: {
    maxSubagents?: number | "auto";
    reserveRamMb?: number;
    slotRamMb?: number;
    enabledApps?: CodingAppId[];
  }): void {
    if (opts.maxSubagents !== undefined) this.maxSubagents = opts.maxSubagents;
    if (opts.reserveRamMb !== undefined) this.reserveRamMb = Math.max(512, opts.reserveRamMb);
    if (opts.slotRamMb !== undefined) this.slotRamMb = Math.max(256, opts.slotRamMb);
    if (opts.enabledApps) this.enabledApps = new Set(opts.enabledApps);
    this.emit("change", { type: "limits_updated" });
  }

  public async getCapabilities(): Promise<LocalCapabilitiesReport> {
    const [detectedApps, detectedClis, gitInfo] = await Promise.all([
      Promise.resolve(detectInstalledCodingApps()),
      detectInstalledClis(false),
      this.localGit
        .ensureLocalGitRepo({ autoInit: false })
        .catch(() => ({ initialized: false, cloned: false, baseBranch: "main", headSha: "", remoteUrl: "" }))
    ]);

    const cliModelMap = new Map(detectedClis.map((c) => [c.id, c.models]));
    const apps: LocalCapabilityApp[] = detectedApps.map((app) => ({
      id: app.id,
      name: app.name,
      enabled: this.enabledApps.has(app.id),
      appInstalled: app.appInstalled,
      appPath: app.appPath,
      cliAdapter: app.cliAdapter,
      cliInstalled: app.cliInstalled,
      cliPath: app.cliPath,
      models: app.cliAdapter ? cliModelMap.get(app.cliAdapter) || [] : []
    }));

    return {
      repoDir: this.repoDir,
      baseBranch: gitInfo.baseBranch,
      headSha: gitInfo.headSha,
      remoteUrl: gitInfo.remoteUrl,
      freeRamMb: Math.round(os.freemem() / 1048576),
      totalRamMb: Math.round(os.totalmem() / 1048576),
      reserveRamMb: this.reserveRamMb,
      slotRamMb: this.slotRamMb,
      maxSubagents: this.maxSubagents,
      effectiveMaxSlots: this.getEffectiveMaxSlots(),
      activeCount: this.getActiveCount(),
      allowedSlotsNow: this.getAllowedSlotsNow(),
      apps,
      clis: detectedClis
    };
  }

  public listSubagents(): LocalSubagentRecord[] {
    return Array.from(this.entries.values())
      .map((entry) => ({
        ...entry.record,
        logs_tail: entry.logs.slice(-25)
      }))
      .sort((a, b) => b.started_at - a.started_at);
  }

  public getSubagent(subagentId: string): LocalSubagentRecord | null {
    const entry = this.entries.get(subagentId);
    if (!entry) return null;
    return {
      ...entry.record,
      logs_tail: entry.logs.slice(-50)
    };
  }

  private appendLog(entry: InternalSubagentEntry, stream: RunnerLogEntry["stream"], raw: string): void {
    const lines = raw.split(/\r?\n/).filter((l) => l.length > 0);
    for (const line of lines) {
      const logItem: RunnerLogEntry = {
        agent_id: entry.record.agent_id,
        slot: 0,
        job_id: entry.record.task_id || entry.record.subagent_id,
        stream,
        line,
        created_at: Date.now()
      };
      entry.logs.push(logItem);
      if (entry.logs.length > 300) entry.logs.shift();
      this.swarm.appendRunnerLog(logItem);
      this.emit("log", logItem);
    }
  }

  public async spawnSubagent(input: SpawnLocalSubagentInput): Promise<{ ok: true; subagent: LocalSubagentRecord } | { ok: false; error: string }> {
    const allowedNow = this.getAllowedSlotsNow();
    const activeCount = this.getActiveCount();
    if (!input.force && activeCount >= allowedNow) {
      return {
        ok: false,
        error: `RAM or slot limit reached (${activeCount}/${allowedNow} slots allowed with ${this.reserveRamMb} MB reserve).`
      };
    }

    const task = input.task_id ? this.swarm.getTask(input.task_id) : null;
    const difficulty: TaskDifficulty = input.difficulty || task?.difficulty || "MEDIUM";
    const priority: TaskPriority = input.priority || task?.priority || "MEDIUM";
    const scopePaths = input.scope_paths?.length ? input.scope_paths : task?.scope_paths?.length ? task.scope_paths : ["**"];

    const appList = detectInstalledCodingApps();
    const cliList = await detectInstalledClis(false);

    let chosenApp: CodingAppId | null = input.coding_app || task?.recommended_app || null;
    let chosenCli: CliAdapterId | null = input.cli_adapter || null;

    if (!chosenApp && !chosenCli) {
      const firstReadyApp =
        appList.find((a) => this.enabledApps.has(a.id) && a.cliInstalled) ||
        appList.find((a) => this.enabledApps.has(a.id) && a.appInstalled) ||
        appList.find((a) => a.cliInstalled);
      chosenApp = firstReadyApp?.id || "antigravity";
    }
    if (chosenApp && !chosenCli) {
      chosenCli = mapCodingAppToCli(chosenApp);
    }

    const tag = (chosenApp || chosenCli || "subagent").replace(/[^a-z0-9-]/gi, "");
    const suffix = crypto.randomBytes(3).toString("hex");
    const subagentId = `local-${tag}-${suffix}`;
    const agentId = subagentId;
    const branchKey = (input.task_id || subagentId).toLowerCase().replace(/[^a-z0-9._-]/g, "-");
    const branchName = `swarm/${branchKey}-${suffix}`;

    let wtResult: { worktree_path: string; branch_name: string; base_commit_sha: string };
    try {
      wtResult = await this.localGit.createTaskWorktree({
        task_id: `${branchKey}-${suffix}`,
        branch_name: branchName
      });
    } catch (err) {
      return {
        ok: false,
        error: `Failed to create isolated git worktree: ${err instanceof Error ? err.message : String(err)}`
      };
    }

    this.swarm.registerAgent({
      agent_id: agentId,
      laptop_id: "local-offline",
      role: input.role,
      allowed_paths: scopePaths,
      capabilities: [chosenApp || "local", chosenCli || "gui"],
      max_concurrent_tasks: 1
    });

    if (task && task.status === "OPEN") {
      this.swarm.claimTask({ agent_id: agentId, task_id: task.task_id });
    }

    // Configure MCP directly inside the isolated worktree so the coding app/CLI talks to Hub with its own agent identity
    const ides = chosenApp ? [mapCodingAppToIde(chosenApp)] : (["antigravity", "kiro", "codex", "claude"] as const);
    try {
      configureClientMcpFiles({
        repoDir: wtResult.worktree_path,
        hubUrl: this.hubUrl,
        token: this.authToken,
        assignment: {
          agent_id: agentId,
          laptop_id: "local-offline",
          role: input.role,
          allowed_paths: scopePaths
        },
        coreEntryPath: this.coreEntryPath,
        ides: [...ides]
      });
    } catch {
      // ignore non-critical MCP file failure
    }

    const cliInstalled = Boolean(
      chosenCli &&
        (chosenCli === "custom" ? Boolean(input.custom_command) : cliList.find((c) => c.id === chosenCli && c.installed))
    );
    const runMode: "auto-cli" | "gui-only" =
      input.mode === "gui-only" || !cliInstalled ? "gui-only" : "auto-cli";

    const record: LocalSubagentRecord = {
      subagent_id: subagentId,
      agent_id: agentId,
      role: input.role,
      task_id: task?.task_id || input.task_id || null,
      difficulty,
      priority,
      coding_app: chosenApp,
      cli_adapter: chosenCli,
      model: input.model || task?.recommended_model || null,
      mode: runMode,
      status: runMode === "gui-only" ? "AWAITING_GUI" : "STARTING",
      worktree_path: wtResult.worktree_path,
      branch_name: wtResult.branch_name,
      scope_paths: scopePaths,
      started_at: Date.now(),
      completed_at: null,
      exit_code: null,
      last_error: null
    };

    const entry: InternalSubagentEntry = { record, child: null, logs: [] };
    this.entries.set(subagentId, entry);

    if (runMode === "gui-only") {
      this.appendLog(
        entry,
        "system",
        `Worktree ready at ${wtResult.worktree_path} (branch ${wtResult.branch_name}). Waiting for interactive GUI app${chosenApp ? ` (${chosenApp})` : ""}.`
      );
      if (input.open_gui && chosenApp) {
        launchCodingApp(chosenApp, wtResult.worktree_path);
      }
      this.emit("change", { type: "subagent_spawned", subagent: record });
      return { ok: true, subagent: { ...record } };
    }

    const prompt = buildOfflineSubagentPrompt({
      agentId,
      role: input.role,
      taskId: task?.task_id || input.task_id,
      taskTitle: task?.title,
      difficulty,
      priority,
      scopePaths,
      acceptanceCriteria: task?.acceptance_criteria,
      worktreePath: wtResult.worktree_path,
      branchName: wtResult.branch_name,
      hubUrl: this.hubUrl,
      testCommand: this.testCommand,
      customPrompt: input.prompt
    });

    const inv = buildCliInvocation({
      adapter: chosenCli!,
      prompt,
      model: record.model || undefined,
      customCommand: input.custom_command
    });

    this.appendLog(entry, "system", `Spawning ${chosenApp || chosenCli} (${chosenCli}) in ${wtResult.worktree_path}...`);

    try {
      const child = spawn(inv.cmd, inv.args, {
        cwd: wtResult.worktree_path,
        env: {
          ...process.env,
          SWARMHUB_URL: this.hubUrl,
          SWARMHUB_TOKEN: this.authToken,
          SWARMHUB_AGENT_ID: agentId,
          SWARMHUB_ROLE: input.role,
          SWARMHUB_OFFLINE: "1"
        },
        windowsHide: true,
        shell: inv.shell
      });

      entry.child = child;
      record.status = "RUNNING";
      if (input.open_gui && chosenApp) {
        launchCodingApp(chosenApp, wtResult.worktree_path);
      }

      child.stdout?.on("data", (chunk: Buffer | string) => {
        this.appendLog(entry, "stdout", chunk.toString());
      });
      child.stderr?.on("data", (chunk: Buffer | string) => {
        this.appendLog(entry, "stderr", chunk.toString());
      });

      child.on("error", (err) => {
        record.status = "FAILED";
        record.last_error = err.message;
        record.completed_at = Date.now();
        entry.child = null;
        this.appendLog(entry, "stderr", `Process error: ${err.message}`);
        this.swarm.releaseAgentLocks(agentId);
        this.emit("change", { type: "subagent_updated", subagent: record });
      });

      child.on("exit", (code) => {
        entry.child = null;
        if (record.status !== "STOPPED") {
          record.status = code === 0 ? "COMPLETED" : "FAILED";
          if (code !== 0 && !record.last_error) {
            record.last_error = `Exited with code ${code ?? "null"}`;
          }
        }
        record.exit_code = code;
        record.completed_at = Date.now();
        this.appendLog(entry, "system", `Subagent finished with exit code ${code ?? "null"} (${record.status}).`);
        this.swarm.releaseAgentLocks(agentId);
        this.emit("change", { type: "subagent_updated", subagent: record });
      });

      this.emit("change", { type: "subagent_spawned", subagent: record });
      return { ok: true, subagent: { ...record } };
    } catch (err) {
      record.status = "FAILED";
      record.last_error = err instanceof Error ? err.message : String(err);
      record.completed_at = Date.now();
      this.appendLog(entry, "stderr", `Failed to start CLI: ${record.last_error}`);
      this.emit("change", { type: "subagent_updated", subagent: record });
      return { ok: false, error: record.last_error };
    }
  }

  public stopSubagent(subagentId: string): { ok: boolean; error?: string } {
    const entry = this.entries.get(subagentId);
    if (!entry) return { ok: false, error: `Subagent '${subagentId}' not found.` };

    entry.record.status = "STOPPED";
    entry.record.completed_at = Date.now();

    if (entry.child) {
      const child = entry.child;
      entry.child = null;
      try {
        child.kill("SIGTERM");
        setTimeout(() => {
          try {
            if (!child.killed) child.kill("SIGKILL");
          } catch {
            // ignore
          }
        }, 2500).unref();
      } catch {
        // ignore
      }
    }

    this.swarm.releaseAgentLocks(entry.record.agent_id);
    this.appendLog(entry, "system", "Subagent stopped.");
    this.emit("change", { type: "subagent_stopped", subagent: entry.record });
    return { ok: true };
  }

  public openSubagentInApp(subagentId: string, overrideApp?: CodingAppId): { ok: boolean; detail: string; launched: boolean } {
    const entry = this.entries.get(subagentId);
    if (!entry) {
      return { ok: false, detail: `Subagent '${subagentId}' not found.`, launched: false };
    }
    const appId: CodingAppId = overrideApp || entry.record.coding_app || "antigravity";
    const res = launchCodingApp(appId, entry.record.worktree_path);
    this.appendLog(entry, "system", `Open in GUI (${appId}): ${res.message}`);
    return { ok: res.ok, launched: res.launched !== "none", detail: res.message };
  }

  public async runLocalJudgePanel(params: {
    task_id: string;
    worktree_path: string;
    judge_count?: number;
    score_threshold?: number;
  }): Promise<{
    ok: boolean;
    round: string;
    average_score: number | null;
    passed: boolean;
    runs: Array<{ run_id: string; label: string; score: number | null; summary: string }>;
  }> {
    const diff = await this.localGit.getWorktreeDetailedDiff(params.worktree_path);
    const caps = await this.getCapabilities();
    const runnableApps = caps.apps.filter((a) => a.enabled && a.cliInstalled && a.cliAdapter);
    const judgeCount = Math.max(1, Math.min(DEFAULT_JUDGE_PERSONAS.length, params.judge_count ?? 3));
    const threshold = params.score_threshold ?? 8.0;
    const round = `LOCAL-${Date.now().toString(36)}`;

    if (runnableApps.length === 0) {
      return { ok: false, round, average_score: null, passed: false, runs: [] };
    }

    const personas = DEFAULT_JUDGE_PERSONAS.slice(0, judgeCount);
    const runPromises = personas.map((persona, idx) => {
      const app = runnableApps[idx % runnableApps.length];
      const judgeAgentId = `local-judge-${idx + 1}`;
      const judgeRun = this.swarm.createJudgeRun({
        round,
        pr_number: 0,
        task_id: params.task_id,
        label: persona.label,
        agent_id: judgeAgentId,
        model: app.models[0] || app.id
      });

      const prompt = [
        `${persona.persona}`,
        `Review ONLY the diff below for local task ${params.task_id} (${diff.changed_files.length} changed files: ${diff.changed_files.join(", ")}).`,
        `Output exact line: SCORE: <number>/10`,
        ``,
        `## Diff Stat`,
        diff.stat || "(none)",
        ``,
        `## Diff`,
        diff.diff_preview || "(no diff output)"
      ].join("\n");

      return new Promise<{ run_id: string; label: string; score: number | null; summary: string }>((resolve) => {
        const inv = buildCliInvocation({
          adapter: app.cliAdapter!,
          prompt,
          model: app.models[0]
        });
        let output = "";
        const child = spawn(inv.cmd, inv.args, {
          cwd: params.worktree_path,
          windowsHide: true,
          shell: inv.shell
        });
        child.stdout?.on("data", (d: Buffer | string) => {
          output += d.toString();
        });
        child.stderr?.on("data", (d: Buffer | string) => {
          output += d.toString();
        });
        const timer = setTimeout(() => {
          try {
            child.kill("SIGKILL");
          } catch {
            // ignore
          }
        }, 90_000);
        timer.unref();
        child.on("close", () => {
          clearTimeout(timer);
          const parsed = parseJudgeResultOutput(output);
          const score = parsed.score;
          const passed = score !== null && score >= threshold;
          this.swarm.completeJudgeRun({
            run_id: judgeRun.run_id,
            score,
            passed,
            summary: parsed.summary || output.slice(-800),
            deductions: parsed.deductions,
            status: score === null ? "FAILED" : "COMPLETED"
          });
          resolve({
            run_id: judgeRun.run_id,
            label: persona.label,
            score,
            summary: parsed.summary
          });
        });
      });
    });

    const runs = await Promise.all(runPromises);
    const validScores = runs.map((r) => r.score).filter((s): s is number => s !== null);
    const avg = validScores.length > 0 ? validScores.reduce((a, b) => a + b, 0) / validScores.length : null;
    const passed = avg !== null && avg >= threshold;
    return { ok: true, round, average_score: avg, passed, runs };
  }

  public stopAll(): void {
    for (const id of [...this.entries.keys()]) {
      const e = this.entries.get(id);
      if (e && (e.record.status === "STARTING" || e.record.status === "RUNNING")) {
        this.stopSubagent(id);
      }
    }
  }
}
