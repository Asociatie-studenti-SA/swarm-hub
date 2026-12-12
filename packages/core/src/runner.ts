import { execFile, spawn, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { configureClientMcpFiles } from "./autoconfig.js";
import { buildCliInvocation } from "./cli-adapters.js";
import { verifyJobSignature } from "./pairing.js";
import { expandHomePath } from "./paths.js";
import type { CliAdapterId, CodingAppId, RunnerLogEntry, WorkerExecutionMode } from "./types.js";

const execFileAsync = promisify(execFile);

export interface WorkerRunnerConfig {
  hubUrl: string;
  workerToken: string;
  hmacSecret: string;
  agentId: string;
  laptopId: string;
  role: string;
  allowedPaths: string[];
  repoUrl: string;
  workDir: string;
  executionMode?: WorkerExecutionMode;
  codingApp?: CodingAppId;
  autoRunWithAppCli?: boolean;
  cliAdapter: CliAdapterId;
  customCliCommand?: string;
  defaultModel?: string;
  coreEntryPath: string;
  reserveRamMb?: number;
  slotRamMb?: number;
  maxSlots?: number | "auto";
  pollIntervalMs?: number;
}

export interface ActiveSlotInfo {
  slot: number;
  jobId: string;
  subAgentId: string;
  role: string;
  model: string;
  startedAt: number;
  worktreePath: string;
}

export interface WorkerRunnerSnapshot {
  running: boolean;
  paused: boolean;
  hubUrl: string;
  agentId: string;
  laptopId: string;
  role: string;
  repoDir: string;
  executionMode: WorkerExecutionMode;
  codingApp: CodingAppId | null;
  autoRunWithAppCli: boolean;
  cliAdapter: CliAdapterId;
  reserveRamMb: number;
  slotRamMb: number;
  maxSlots: number | "auto";
  effectiveMaxSlots: number;
  allowedSlotsNow: number;
  freeRamMb: number;
  totalRamMb: number;
  hubFrozen: boolean;
  lastError: string | null;
  activeSlots: ActiveSlotInfo[];
}

interface RunPromptPayload {
  prompt: string;
  sig: string;
  model?: string;
  role?: string;
  paths?: string[];
}

export class SwarmWorkerRunner extends EventEmitter {
  private cfg: WorkerRunnerConfig;
  private repoDir: string;
  private wtRoot: string;
  private stateFile: string;
  private handled = new Set<string>();
  private runningSlots = new Map<number, { info: ActiveSlotInfo; child: ChildProcess | null }>();
  private pollTimer: NodeJS.Timeout | null = null;
  private ticking = false;
  private running = false;
  private paused = false;
  private hubFrozen = false;
  private lastHb = 0;
  private lastError: string | null = null;
  private reserveRamMb: number;
  private slotRamMb: number;
  private maxSlots: number | "auto";
  private recentLogs: RunnerLogEntry[] = [];

  constructor(cfg: WorkerRunnerConfig) {
    super();
    this.cfg = cfg;
    const repoName = this.deriveRepoDirName(cfg.repoUrl);
    const workRoot = path.resolve(expandHomePath(cfg.workDir));
    fs.mkdirSync(workRoot, { recursive: true });
    this.repoDir = fs.existsSync(path.join(workRoot, ".git")) ? workRoot : path.join(workRoot, repoName);
    this.wtRoot = path.join(path.dirname(this.repoDir), `wt-${path.basename(this.repoDir)}`);
    this.stateFile = path.join(workRoot, `.swarmhub-runner-${cfg.agentId}.json`);
    this.reserveRamMb = Math.max(512, cfg.reserveRamMb ?? 1536);
    this.slotRamMb = Math.max(256, cfg.slotRamMb ?? 600);
    this.maxSlots = cfg.maxSlots ?? "auto";

    if (fs.existsSync(this.stateFile)) {
      try {
        const arr = JSON.parse(fs.readFileSync(this.stateFile, "utf8")) as string[];
        this.handled = new Set(arr);
      } catch {
        // ignore corrupt state
      }
    }
  }

  private deriveRepoDirName(repoUrl: string): string {
    const clean = (repoUrl || "workspace").trim().replace(/\.git$/i, "").replace(/\/+$/, "");
    const parts = clean.split(/[/:]/).filter(Boolean);
    return (parts[parts.length - 1] || "workspace").replace(/[^a-zA-Z0-9._-]/g, "-");
  }

  private saveHandled(): void {
    try {
      const trimmed = [...this.handled].slice(-500);
      fs.writeFileSync(this.stateFile, JSON.stringify(trimmed), "utf8");
    } catch {
      // ignore
    }
  }

  private freeMb(): number {
    return Math.round(os.freemem() / 1048576);
  }

  private totalMb(): number {
    return Math.round(os.totalmem() / 1048576);
  }

  public getEffectiveMaxSlots(): number {
    const autoCap = Math.min(16, Math.max(2, os.cpus().length));
    if (this.maxSlots === "auto") return autoCap;
    return Math.max(1, Math.min(16, Number(this.maxSlots) || autoCap));
  }

  public getAllowedSlotsNow(): number {
    const headroom = this.freeMb() - this.reserveRamMb;
    if (headroom < 0) return Math.max(0, this.runningSlots.size);
    const extra = Math.floor(headroom / this.slotRamMb);
    const cap = this.runningSlots.size === 0 ? Math.max(1, extra) : this.runningSlots.size + extra;
    return Math.min(this.getEffectiveMaxSlots(), cap);
  }

  public setReserveRamMb(val: number): void {
    this.reserveRamMb = Math.max(512, val);
    this.emitSnapshot();
  }

  public setMaxSlots(val: number | "auto"): void {
    this.maxSlots = val;
    this.emitSnapshot();
  }

  public setPaused(paused: boolean): void {
    this.paused = paused;
    this.emitSnapshot();
  }

  public getSnapshot(): WorkerRunnerSnapshot {
    return {
      running: this.running,
      paused: this.paused,
      hubUrl: this.cfg.hubUrl,
      agentId: this.cfg.agentId,
      laptopId: this.cfg.laptopId,
      role: this.cfg.role,
      repoDir: this.repoDir,
      executionMode: this.cfg.executionMode || "coding-app",
      codingApp: this.cfg.codingApp || null,
      autoRunWithAppCli: this.cfg.autoRunWithAppCli ?? true,
      cliAdapter: this.cfg.cliAdapter,
      reserveRamMb: this.reserveRamMb,
      slotRamMb: this.slotRamMb,
      maxSlots: this.maxSlots,
      effectiveMaxSlots: this.getEffectiveMaxSlots(),
      allowedSlotsNow: this.getAllowedSlotsNow(),
      freeRamMb: this.freeMb(),
      totalRamMb: this.totalMb(),
      hubFrozen: this.hubFrozen,
      lastError: this.lastError,
      activeSlots: Array.from(this.runningSlots.values()).map((s) => s.info)
    };
  }

  public getRecentLogs(): RunnerLogEntry[] {
    return [...this.recentLogs];
  }

  private emitSnapshot(): void {
    this.emit("status", this.getSnapshot());
  }

  private pushLog(slot: number, jobId: string, stream: RunnerLogEntry["stream"], rawLine: string): void {
    const lines = rawLine.split(/\r?\n/).filter((l) => l.length > 0);
    for (const line of lines) {
      const entry: RunnerLogEntry = {
        agent_id: this.cfg.agentId,
        slot,
        job_id: jobId,
        stream,
        line,
        created_at: Date.now()
      };
      this.recentLogs.push(entry);
      if (this.recentLogs.length > 500) {
        this.recentLogs.shift();
      }
      this.emit("log", entry);
      void this.postLogToHub(entry);
    }
  }

  private async postLogToHub(entry: RunnerLogEntry): Promise<void> {
    try {
      await fetch(`${this.cfg.hubUrl.replace(/\/+$/, "")}/api/logs`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${this.cfg.workerToken}`
        },
        body: JSON.stringify(entry),
        signal: AbortSignal.timeout(3000)
      });
    } catch {
      // Non-fatal
    }
  }

  private async git(args: string[], cwd = this.repoDir): Promise<string> {
    const { stdout } = await execFileAsync("git", args, {
      cwd,
      windowsHide: true,
      timeout: 120000,
      maxBuffer: 4 * 1024 * 1024,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" }
    });
    return stdout.trim();
  }

  public async ensureRepoSynced(): Promise<void> {
    if (!fs.existsSync(path.join(this.repoDir, ".git"))) {
      if (!this.cfg.repoUrl) {
        throw new Error("No repository URL provided by Hub and workDir is not a git repo.");
      }
      this.pushLog(0, "SYNC", "system", `Cloning ${this.cfg.repoUrl} into ${this.repoDir}...`);
      fs.mkdirSync(path.dirname(this.repoDir), { recursive: true });
      await execFileAsync("git", ["clone", this.cfg.repoUrl, this.repoDir], {
        windowsHide: true,
        timeout: 180000,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0" }
      });
    } else {
      try {
        await this.git(["fetch", "origin", "--prune"]);
      } catch (err) {
        this.pushLog(0, "SYNC", "system", `git fetch warning: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    fs.mkdirSync(this.wtRoot, { recursive: true });
  }

  private mcpHeaders(): Record<string, string> {
    return {
      Authorization: `Bearer ${this.cfg.workerToken}`,
      "X-Agent-Id": this.cfg.agentId,
      "X-Laptop-Id": this.cfg.laptopId,
      "X-Agent-Role": this.cfg.role,
      "X-Allowed-Paths": JSON.stringify(this.cfg.allowedPaths)
    };
  }

  private async withMcpClient<T>(
    fn: (call: (name: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>) => Promise<T>
  ): Promise<T> {
    const mcpUrl = `${this.cfg.hubUrl.replace(/\/+$/, "")}/mcp`;
    const client = new Client({ name: "swarmhub-worker", version: "0.1.0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(mcpUrl), {
        requestInit: { headers: this.mcpHeaders() }
      })
    );
    const call = async (name: string, args: Record<string, unknown>) => {
      const res = await client.callTool({ name, arguments: args });
      const content = Array.isArray(res.content) ? res.content : [];
      const firstText = content.find((c) => c.type === "text" && typeof c.text === "string");
      return firstText ? (JSON.parse(firstText.text as string) as Record<string, unknown>) : {};
    };
    try {
      return await fn(call);
    } finally {
      await client.close().catch(() => {});
    }
  }

  private callTool(name: string, args: Record<string, unknown>) {
    return this.withMcpClient((call) => call(name, args));
  }

  private async prepareWorktree(jobId: string, subAgentId: string, role: string, paths: string[]): Promise<string> {
    const wt = path.join(this.wtRoot, jobId);
    try {
      await this.git(["fetch", "-q", "origin", "--prune"]);
    } catch {
      // Allow offline/local repos
    }

    let baseRef = "origin/main";
    try {
      await this.git(["rev-parse", "--verify", baseRef]);
    } catch {
      try {
        await this.git(["rev-parse", "--verify", "origin/master"]);
        baseRef = "origin/master";
      } catch {
        baseRef = "HEAD";
      }
    }

    await this.git(["worktree", "add", "--detach", wt, baseRef]);

    configureClientMcpFiles({
      hubUrl: this.cfg.hubUrl,
      token: this.cfg.workerToken,
      assignment: {
        laptop_id: this.cfg.laptopId,
        agent_id: subAgentId,
        role,
        allowed_paths: paths
      },
      coreEntryPath: this.cfg.coreEntryPath,
      repoDir: wt,
      ides: ["kiro", "cursor", "claude"]
    });

    return wt;
  }

  private runCli(
    slot: number,
    jobId: string,
    prompt: string,
    model: string | undefined,
    cwd: string
  ): Promise<{ code: number; secs: number; out: string }> {
    return new Promise((resolve) => {
      let inv;
      try {
        inv = buildCliInvocation({
          adapter: this.cfg.cliAdapter,
          prompt,
          model: model || this.cfg.defaultModel,
          customCommand: this.cfg.customCliCommand
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.pushLog(slot, jobId, "stderr", msg);
        resolve({ code: -1, secs: 0, out: msg });
        return;
      }

      const t0 = Date.now();
      const child = spawn(inv.cmd, inv.args, {
        cwd,
        shell: inv.shell,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"]
      });

      const slotEntry = this.runningSlots.get(slot);
      if (slotEntry) {
        slotEntry.child = child;
      }

      let out = "";
      child.stdout?.on("data", (d: Buffer) => {
        const text = d.toString("utf8");
        out += text;
        this.pushLog(slot, jobId, "stdout", text);
      });
      child.stderr?.on("data", (d: Buffer) => {
        const text = d.toString("utf8");
        out += text;
        this.pushLog(slot, jobId, "stderr", text);
      });

      let done = false;
      const finish = (code: number) => {
        if (done) return;
        done = true;
        clearTimeout(killTimer);
        try {
          child.stdout?.destroy();
          child.stderr?.destroy();
        } catch {
          // ignore
        }
        resolve({ code, secs: Math.round((Date.now() - t0) / 1000), out });
      };

      const killTimer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          // ignore
        }
        finish(-2);
      }, 60 * 60 * 1000);
      killTimer.unref();

      child.on("exit", (code) => setTimeout(() => finish(code ?? 0), 500));
      child.on("close", (code) => finish(code ?? 0));
      child.on("error", (err) => {
        out += String(err);
        this.pushLog(slot, jobId, "stderr", String(err));
        finish(-1);
      });
    });
  }

  private async runJob(fromAgentId: string, job: RunPromptPayload, jobId: string, slot: number): Promise<void> {
    const subAgentId = `${this.cfg.agentId}--s${slot}`;
    const role = job.role || this.cfg.role;
    const paths = Array.isArray(job.paths) && job.paths.length > 0 ? job.paths : this.cfg.allowedPaths;
    const model = job.model || this.cfg.defaultModel || "default";

    const info: ActiveSlotInfo = {
      slot,
      jobId,
      subAgentId,
      role,
      model,
      startedAt: Date.now(),
      worktreePath: ""
    };
    this.runningSlots.set(slot, { info, child: null });
    this.emitSnapshot();

    let wt = "";
    try {
      await this.callTool("register_agent", {
        agent_id: subAgentId,
        laptop_id: this.cfg.laptopId,
        role,
        allowed_paths: paths,
        capabilities: [this.cfg.cliAdapter, "runner-slot"],
        max_concurrent_tasks: 1
      });
      wt = await this.prepareWorktree(jobId, subAgentId, role, paths);
      info.worktreePath = wt;
      this.emitSnapshot();

      await this.callTool("send_message", {
        from_agent_id: subAgentId,
        to: fromAgentId,
        priority: "INFO",
        subject: `RUN_STARTED ${jobId}`,
        body: `slot=${slot} agent=${subAgentId} role=${role} model=${model} free_ram_mb=${this.freeMb()}`
      });

      this.pushLog(slot, jobId, "system", `Started ${jobId} on slot ${slot} (${subAgentId}) model=${model}`);
      const fullPrompt = `${job.prompt}\n\nRUNNER CONTEXT: your agent_id is "${subAgentId}" (laptop ${this.cfg.laptopId}, role ${role}, allowed_paths ${JSON.stringify(paths)}). You are in an isolated git worktree at ${wt}. Never modify files outside this worktree.`;
      const res = await this.runCli(slot, jobId, fullPrompt, job.model, wt);

      await this.callTool("send_message", {
        from_agent_id: subAgentId,
        to: fromAgentId,
        priority: "ACTION_REQUIRED",
        subject: `RUN_RESULT ${jobId} exit=${res.code} ${res.secs}s agent=${subAgentId}`,
        body: res.out.slice(-4000) || "(no output)"
      });
      this.pushLog(slot, jobId, "system", `Finished ${jobId} (exit=${res.code}, ${res.secs}s)`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.pushLog(slot, jobId, "stderr", `Runner error: ${msg}`);
      await this.callTool("send_message", {
        from_agent_id: subAgentId,
        to: fromAgentId,
        priority: "ACTION_REQUIRED",
        subject: `RUN_RESULT ${jobId} exit=-1 RUNNER_ERROR agent=${subAgentId}`,
        body: msg.slice(0, 2000)
      }).catch(() => {});
    } finally {
      if (wt) {
        await this.git(["worktree", "remove", "--force", wt]).catch(() => {});
      }
      this.runningSlots.delete(slot);
      this.emitSnapshot();
      if (this.running) {
        setImmediate(() => {
          void this.tick();
        });
      }
    }
  }

  public async tick(): Promise<void> {
    if (!this.running || this.ticking) return;
    this.ticking = true;
    try {
      await this.withMcpClient(async (call) => {
        if (Date.now() - this.lastHb > 25000) {
          this.lastHb = Date.now();
          const hbRes = await call("heartbeat", {
            agent_id: this.cfg.agentId,
            status: this.runningSlots.size > 0 ? "BUSY" : "ONLINE",
            free_ram_mb: this.freeMb(),
            active_subagents: this.runningSlots.size
          });
          const cs = hbRes.contest_state as { is_frozen?: boolean } | undefined;
          if (cs && typeof cs.is_frozen === "boolean") {
            this.hubFrozen = cs.is_frozen;
          }
          for (let n = 1; n <= this.getEffectiveMaxSlots(); n++) {
            const subId = `${this.cfg.agentId}--s${n}`;
            if (this.runningSlots.has(n) || this.handled.has(`seen-${subId}`)) {
              await call("heartbeat", {
                agent_id: subId,
                status: this.runningSlots.has(n) ? "BUSY" : "IDLE",
                free_ram_mb: this.freeMb()
              }).catch(() => {});
            }
          }
        }

        if (this.paused) return;

        const inbox = (await call("get_inbox", {
          agent_id: this.cfg.agentId,
          unread_only: false,
          mark_read: false
        })) as {
          messages?: Array<{
            message_id: string;
            from_agent_id: string;
            subject: string;
            body: string;
            created_at: number;
          }>;
        };

        const jobs = (inbox.messages || [])
          .filter((m) => m.subject.startsWith("RUN_PROMPT ") && !this.handled.has(m.message_id))
          .sort((a, b) => a.created_at - b.created_at);

        for (const m of jobs) {
          const allowed = this.getAllowedSlotsNow();
          let freeSlot: number | undefined;
          for (let s = 1; s <= allowed; s++) {
            if (!this.runningSlots.has(s)) {
              freeSlot = s;
              break;
            }
          }
          if (!freeSlot) break;

          const jobId = m.subject.slice("RUN_PROMPT ".length).trim();
          let job: RunPromptPayload;
          try {
            job = JSON.parse(m.body) as RunPromptPayload;
          } catch {
            this.handled.add(m.message_id);
            this.saveHandled();
            continue;
          }

          if (this.hubFrozen && job.role !== "judge") continue;

          this.handled.add(m.message_id);
          this.saveHandled();

          const validSender = m.from_agent_id.startsWith("orchestrator");
          const validSig = verifyJobSignature(
            this.cfg.hmacSecret,
            {
              jobId,
              agentId: this.cfg.agentId,
              model: job.model,
              role: job.role,
              paths: job.paths,
              prompt: job.prompt
            },
            job.sig
          );

          if (!validSender || !validSig) {
            this.pushLog(0, jobId, "stderr", `REJECTED ${jobId} (invalid sender or HMAC signature)`);
            continue;
          }

          if (this.cfg.executionMode === "coding-app" && this.cfg.autoRunWithAppCli === false) {
            this.pushLog(
              0,
              jobId,
              "system",
              `New task prompt queued for ${this.cfg.codingApp || "Coding App"} (interactive MCP mode): ${job.prompt.split(/\r?\n/)[0]}`
            );
            continue;
          }

          this.handled.add(`seen-${this.cfg.agentId}--s${freeSlot}`);
          this.saveHandled();
          void this.runJob(m.from_agent_id, job, jobId, freeSlot);
        }
      });

      this.lastError = null;
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
      this.pushLog(0, "HUB", "stderr", `Hub sync error: ${this.lastError}`);
    } finally {
      this.ticking = false;
      this.emitSnapshot();
    }
  }

  public async start(): Promise<void> {
    if (this.running) return;
    await this.ensureRepoSynced();

    // Always configure MCP for Antigravity, Kiro Crew, Codex, and Claude Code in the worker repo
    configureClientMcpFiles({
      hubUrl: this.cfg.hubUrl,
      token: this.cfg.workerToken,
      assignment: {
        laptop_id: this.cfg.laptopId,
        agent_id: this.cfg.agentId,
        role: this.cfg.role,
        allowed_paths: this.cfg.allowedPaths
      },
      coreEntryPath: this.cfg.coreEntryPath,
      repoDir: this.repoDir,
      ides: ["antigravity", "kiro", "codex", "claude", "cursor"]
    });

    await this.callTool("register_agent", {
      agent_id: this.cfg.agentId,
      laptop_id: this.cfg.laptopId,
      role: this.cfg.role,
      allowed_paths: this.cfg.allowedPaths,
      capabilities: [
        ...(this.cfg.codingApp ? [this.cfg.codingApp] : []),
        this.cfg.cliAdapter,
        "swarm-runner-v2"
      ],
      max_concurrent_tasks: this.getEffectiveMaxSlots()
    });

    this.running = true;
    this.pushLog(
      0,
      "RUNNER",
      "system",
      `Worker online: ${this.cfg.agentId}, up to ${this.getEffectiveMaxSlots()} slots (${this.reserveRamMb} MB RAM reserved).`
    );
    this.emitSnapshot();

    void this.tick();
    this.pollTimer = setInterval(() => {
      void this.tick();
    }, this.cfg.pollIntervalMs ?? 5000);
    this.pollTimer.unref();
  }

  public async stop(): Promise<void> {
    this.running = false;
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    for (const entry of this.runningSlots.values()) {
      try {
        entry.child?.kill("SIGTERM");
      } catch {
        // ignore
      }
    }
    await this.callTool("heartbeat", {
      agent_id: this.cfg.agentId,
      status: "OFFLINE",
      active_subagents: 0
    }).catch(() => {});
    this.emitSnapshot();
  }
}
