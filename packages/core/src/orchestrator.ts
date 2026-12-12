import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import { buildCliInvocation } from "./cli-adapters.js";
import { signJobPayload } from "./pairing.js";
import { buildOrchestratorBootstrapPrompt } from "./pipeline.js";
import type { SwarmEngine } from "./swarm.js";
import type { CliAdapterId, CodingAppId, JudgeDeduction, RunnerLogEntry } from "./types.js";

export interface OrchestratorCliState {
  running: boolean;
  adapter: CliAdapterId | null;
  model: string | null;
  startedAt: number | null;
  exitCode: number | null;
  logs: RunnerLogEntry[];
}

export interface JudgePersona {
  label: string;
  persona: string;
  model?: string;
  agent?: string;
}

export const DEFAULT_JUDGE_PERSONAS: JudgePersona[] = [
  {
    label: "Correctness & Architecture",
    persona: "You are a Senior Systems Architect judging correctness, edge cases, and module boundaries."
  },
  {
    label: "Security & Guardrails",
    persona: "You are an Application Security Reviewer judging auth, input validation, secrets handling, and path safety."
  },
  {
    label: "Tests & Verification",
    persona: "You are a QA Lead judging test coverage, real assertions, build health, and reproducibility."
  },
  {
    label: "Code Quality & Conciseness",
    persona: "You are a Principal Engineer judging readability, DRYness, error handling, and adherence to repo conventions."
  },
  {
    label: "UX & Contract Fit",
    persona: "You are a Product Engineer judging whether the PR completely satisfies docs/SPEC.md and user requirements."
  }
];

export function parseJudgeResultOutput(text: string): {
  score: number | null;
  deductions: JudgeDeduction[];
  summary: string;
} {
  const scoreMatch = text.match(/SCORE:\s*(\d+(?:\.\d+)?)\s*\/\s*10/i);
  const score = scoreMatch ? Number(scoreMatch[1]) : null;
  const deductions: JudgeDeduction[] = [];

  const lines = text.split(/\r?\n/);
  for (const line of lines) {
    if (!line.trim().startsWith("|")) continue;
    const cols = line
      .split("|")
      .map((c) => c.trim())
      .filter(Boolean);
    if (cols.length >= 5 && /^\d+$/.test(cols[0])) {
      deductions.push({
        item: cols[0],
        points: Number(cols[1].replace(/[^0-9.-]/g, "")) || 0,
        where: cols[2],
        reason: cols[3],
        fix: cols[4]
      });
    }
  }

  return {
    score,
    deductions,
    summary: text.slice(-1500)
  };
}

export class OrchestratorController extends EventEmitter {
  private readonly swarm: SwarmEngine;
  private readonly orchestratorAgentId = "orchestrator-host";
  private proc: ChildProcess | null = null;
  private state: OrchestratorCliState = {
    running: false,
    adapter: null,
    model: null,
    startedAt: null,
    exitCode: null,
    logs: []
  };
  private judgeJobToRunId = new Map<string, string>();
  private processedJudgeMsgs = new Set<string>();

  constructor(swarm: SwarmEngine) {
    super();
    this.swarm = swarm;

    // Watch incoming messages for JUDGE_RESULT completions
    this.swarm.on("change", (ev: { type?: string }) => {
      if (ev?.type === "message_sent") {
        this.reconcileJudgeMessages();
      }
    });
  }

  public getCliState(): OrchestratorCliState {
    return {
      ...this.state,
      logs: [...this.state.logs]
    };
  }

  private pushLog(stream: RunnerLogEntry["stream"], raw: string): void {
    const lines = raw.split(/\r?\n/).filter((l) => l.length > 0);
    for (const line of lines) {
      const entry: RunnerLogEntry = {
        agent_id: this.orchestratorAgentId,
        slot: 0,
        job_id: "ORCHESTRATOR",
        stream,
        line,
        created_at: Date.now()
      };
      this.state.logs.push(entry);
      if (this.state.logs.length > 500) {
        this.state.logs.shift();
      }
      this.emit("log", entry);
    }
  }

  public startCli(opts: {
    adapter: CliAdapterId;
    model?: string;
    customCommand?: string;
    cwd: string;
    hubUrl: string;
    extraPrompt?: string;
    offlineMode?: boolean;
    enabledApps?: CodingAppId[];
  }): OrchestratorCliState {
    if (this.proc) {
      this.stopCli();
    }

    const session = this.swarm.getPipelineSession();
    const basePrompt = session
      ? buildOrchestratorBootstrapPrompt({
          sessionName: session.session_name,
          repoUrl: session.repo_url,
          readmeContent: session.readme_content,
          projectDescription: session.project_description,
          pipeline: session.config,
          hubUrl: opts.hubUrl,
          offlineMode: opts.offlineMode,
          enabledApps: opts.enabledApps
        })
      : "You are the SwarmHub Lead Orchestrator.";

    const prompt = opts.extraPrompt?.trim()
      ? `${basePrompt}\n\n## Immediate Instruction\n${opts.extraPrompt.trim()}`
      : basePrompt;

    const inv = buildCliInvocation({
      adapter: opts.adapter,
      prompt,
      model: opts.model,
      customCommand: opts.customCommand
    });

    this.state = {
      running: true,
      adapter: opts.adapter,
      model: opts.model || null,
      startedAt: Date.now(),
      exitCode: null,
      logs: this.state.logs
    };
    this.pushLog("system", `Launching Orchestrator CLI (${opts.adapter}) in ${opts.cwd}...`);

    const child = spawn(inv.cmd, inv.args, {
      cwd: opts.cwd,
      shell: inv.shell,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"]
    });
    this.proc = child;

    child.stdout?.on("data", (d: Buffer) => this.pushLog("stdout", d.toString("utf8")));
    child.stderr?.on("data", (d: Buffer) => this.pushLog("stderr", d.toString("utf8")));
    child.on("error", (err) => {
      this.pushLog("stderr", `Orchestrator CLI error: ${err.message}`);
    });
    child.on("exit", (code) => {
      this.state.running = false;
      this.state.exitCode = code ?? 0;
      this.proc = null;
      this.pushLog("system", `Orchestrator CLI exited with code ${code ?? 0}`);
      this.emit("status", this.getCliState());
    });

    this.emit("status", this.getCliState());
    return this.getCliState();
  }

  public stopCli(): OrchestratorCliState {
    if (this.proc) {
      try {
        this.proc.kill("SIGTERM");
      } catch {
        // ignore
      }
      this.proc = null;
    }
    this.state.running = false;
    this.emit("status", this.getCliState());
    return this.getCliState();
  }

  /**
   * Selects the best online approved worker with the most remaining free slots & RAM.
   */
  public pickBestOnlineWorker(preferredAgentId?: string): string {
    const snap = this.swarm.getSwarmStatus();
    const candidates = snap.agents.filter(
      (a) =>
        a.role !== "orchestrator" &&
        !a.agent_id.includes("--s") &&
        (a.status === "ONLINE" || a.status === "IDLE" || a.status === "BUSY") &&
        Boolean(this.swarm.getWorkerHmacSecret(a.agent_id))
    );

    if (candidates.length === 0) {
      throw new Error("No online approved worker runners available.");
    }

    if (preferredAgentId && preferredAgentId !== "auto") {
      const match = candidates.find((c) => c.agent_id === preferredAgentId);
      if (!match) {
        throw new Error(`Worker '${preferredAgentId}' is not online or has no HMAC pairing secret.`);
      }
      return match.agent_id;
    }

    candidates.sort((a, b) => {
      const freeA = (a.max_concurrent_tasks || 1) - (a.active_subagents || 0);
      const freeB = (b.max_concurrent_tasks || 1) - (b.active_subagents || 0);
      if (freeB !== freeA) return freeB - freeA;
      return (b.free_ram_mb ?? 0) - (a.free_ram_mb ?? 0);
    });
    return candidates[0].agent_id;
  }

  public dispatchSignedJob(opts: {
    targetAgentId?: string;
    prompt: string;
    model?: string;
    role?: string;
    paths?: string[];
  }): { jobId: string; targetAgentId: string } {
    const target = this.pickBestOnlineWorker(opts.targetAgentId);
    const hmacSecret = this.swarm.getWorkerHmacSecret(target);
    if (!hmacSecret) {
      throw new Error(`Missing HMAC secret for worker '${target}'.`);
    }

    const jobId = `JOB-${Date.now().toString(36)}-${crypto.randomBytes(2).toString("hex")}`;
    const sig = signJobPayload(hmacSecret, {
      jobId,
      agentId: target,
      model: opts.model,
      role: opts.role,
      paths: opts.paths,
      prompt: opts.prompt
    });

    const body = {
      prompt: opts.prompt,
      sig,
      ...(opts.model ? { model: opts.model } : {}),
      ...(opts.role ? { role: opts.role } : {}),
      ...(opts.paths ? { paths: opts.paths } : {})
    };

    this.swarm.sendMessage({
      from_agent_id: this.orchestratorAgentId,
      to: target,
      priority: "ACTION_REQUIRED",
      subject: `RUN_PROMPT ${jobId}`,
      body: JSON.stringify(body)
    });

    return { jobId, targetAgentId: target };
  }

  public dispatchTask(opts: {
    taskId: string;
    targetAgentId?: string;
    model?: string;
    redoFeedback?: string;
  }) {
    const task = this.swarm.getTask(opts.taskId);
    if (!task) {
      throw new Error(`Task '${opts.taskId}' not found.`);
    }
    const session = this.swarm.getPipelineSession();
    const testCmd = session?.config.testCommand || "npm test";

    const lines = [
      `TASK ${task.task_id}: ${task.title}`,
      `Owner role: ${task.owner_role} | Scope paths: ${JSON.stringify(task.scope_paths)}`,
      ``,
      `Description:`,
      task.description,
      ``,
      task.acceptance_criteria.length > 0
        ? `Acceptance Criteria:\n${task.acceptance_criteria.map((c) => `- ${c}`).join("\n")}`
        : "",
      opts.redoFeedback ? `\nREDO FEEDBACK (fix every point below):\n${opts.redoFeedback}` : "",
      ``,
      `Instructions:`,
      `1. Call claim_task(agent_id, "${task.task_id}").`,
      `2. Implement changes strictly within ${JSON.stringify(task.scope_paths)} on a new branch.`,
      `3. Run tests: ${testCmd}`,
      `4. Call get_facts(), validate_changes(...), push branch, create PR, and submit_deliverable(...).`
    ];

    return this.dispatchSignedJob({
      targetAgentId: opts.targetAgentId,
      prompt: lines.filter(Boolean).join("\n"),
      model: opts.model,
      role: task.owner_role,
      paths: task.scope_paths
    });
  }

  public launchRemoteJudgePanel(opts: {
    prNumber: number;
    taskId?: string;
    round?: string;
    judgeCount?: number;
    testCommand?: string;
    personas?: JudgePersona[];
  }) {
    const session = this.swarm.getPipelineSession();
    const count = Math.max(1, Math.min(10, opts.judgeCount ?? session?.config.judgeCount ?? 5));
    const round = opts.round || `R-${Date.now().toString(36)}`;
    const testCmd = opts.testCommand || session?.config.testCommand || "npm test";
    const repo = session?.repo_url || "";
    const personas = (opts.personas && opts.personas.length > 0 ? opts.personas : DEFAULT_JUDGE_PERSONAS).slice(
      0,
      count
    );

    const dispatched: Array<{ runId: string; jobId: string; label: string; agentId: string }> = [];

    for (let i = 0; i < personas.length; i++) {
      const p = personas[i] || DEFAULT_JUDGE_PERSONAS[i % DEFAULT_JUDGE_PERSONAS.length];
      const target = this.pickBestOnlineWorker(p.agent || "auto");
      const tempJobRun = this.swarm.createJudgeRun({
        round,
        pr_number: opts.prNumber,
        task_id: opts.taskId ?? null,
        label: p.label,
        agent_id: target,
        model: p.model || "default"
      });

      const prompt = [
        p.persona,
        `Review PR #${opts.prNumber} ${repo ? `in ${repo}` : ""}.`,
        `Fetch the PR head in your worktree: git fetch -q origin "pull/${opts.prNumber}/head" && git checkout -q --detach FETCH_HEAD`,
        `Run tests with: ${testCmd}`,
        ``,
        `RULES FOR JUDGE:`,
        `- Read-only review: do not edit files, commit, push, or claim tasks.`,
        `- Output a clear "SCORE: <n>/10" line and a Markdown deduction table (| # | Points | Where | Reason | Fix |).`,
        `- When finished, call send_message({ from_agent_id: <your agent_id>, to: "orchestrator", priority: "INFO", subject: "JUDGE_RESULT ${tempJobRun.run_id}", body: <your full SCORE block> }).`
      ].join("\n");

      const { jobId } = this.dispatchSignedJob({
        targetAgentId: target,
        prompt,
        model: p.model,
        role: "judge",
        paths: ["**"]
      });
      this.judgeJobToRunId.set(jobId, tempJobRun.run_id);
      dispatched.push({
        runId: tempJobRun.run_id,
        jobId,
        label: p.label,
        agentId: target
      });
    }

    return { round, prNumber: opts.prNumber, dispatched };
  }

  private reconcileJudgeMessages(): void {
    try {
      const inbox = this.swarm.getInbox({
        agent_id: "orchestrator",
        unread_only: false,
        mark_read: false
      });
      const session = this.swarm.getPipelineSession();
      const threshold = session?.config.scoreThreshold ?? 8.0;

      for (const m of inbox.messages) {
        if (this.processedJudgeMsgs.has(m.message_id)) continue;
        if (m.subject.startsWith("JUDGE_RESULT ")) {
          this.processedJudgeMsgs.add(m.message_id);
          const runId = m.subject.slice("JUDGE_RESULT ".length).trim();
          const parsed = parseJudgeResultOutput(m.body);
          this.swarm.completeJudgeRun({
            run_id: runId,
            score: parsed.score,
            passed: parsed.score !== null && parsed.score >= threshold,
            summary: parsed.summary,
            deductions: parsed.deductions,
            status: "COMPLETED"
          });
        }
      }
    } catch {
      // ignore transient errors
    }
  }
}
