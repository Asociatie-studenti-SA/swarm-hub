import { execFile } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { configureClientMcpFiles, mapCodingAppToIde, sanitizeLaptopId } from "./autoconfig.js";
import { detectInstalledClis, detectInstalledCodingApps, launchCodingApp, mapCodingAppToCli } from "./cli-adapters.js";
import { startDiscoveryResponder, scanLanHubs, type DiscoveryHandle } from "./discovery.js";
import { detectGhUser, runDoctor } from "./doctor.js";
import { LocalGitWorktreeHelper } from "./git-local.js";
import { fetchGitHubReadme, createGitHubRepo, listUserGitHubRepos } from "./github.js";
import { decodeInviteCode, timingSafeMatch } from "./pairing.js";
import { expandHomePath } from "./paths.js";
import { SwarmWorkerRunner } from "./runner.js";
import { startHubServer, type RunningHubServer } from "./server.js";
import {
  detectNetworkInterfaces,
  startCloudflareTunnel,
  startSshLocalTunnel,
  startSshReverseTunnel,
  type ActiveTunnel
} from "./tunnels.js";
import type {
  CodingAppId,
  ExternalIdeId,
  HostStartOptions,
  LocalCapabilitiesReport,
  LocalWorktreeSummary,
  OfflineStartOptions,
  RunnerLogEntry,
  TaskDifficulty,
  TaskPriority,
  WorkerJoinOptions
} from "./types.js";

const execFileAsync = promisify(execFile);

export interface ControlServerConfig {
  port: number;
  token: string;
  dataDir: string;
  coreEntryPath: string;
}

interface WorkerPairingState {
  state: "IDLE" | "PAIRING" | "AWAITING_APPROVAL" | "RUNNING" | "REJECTED" | "ERROR";
  hubUrl: string;
  requestId: string | null;
  error: string | null;
  assignedAgentId: string | null;
  assignedRole: string | null;
  repoUrl: string | null;
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload));
}

async function readJsonBody<T = Record<string, unknown>>(req: http.IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks);
  if (!raw.length) return {} as T;
  return JSON.parse(raw.toString("utf8")) as T;
}

export async function startControlServer(cfg: ControlServerConfig) {
  fs.mkdirSync(cfg.dataDir, { recursive: true });

  let hostHub: RunningHubServer | null = null;
  let hostDiscovery: DiscoveryHandle | null = null;
  let hostTunnel: ActiveTunnel | null = null;
  let hostConfig: HostStartOptions | null = null;
  let offlineConfig: OfflineStartOptions | null = null;
  let offlineCapabilities: LocalCapabilitiesReport | null = null;
  let offlineWorktrees: LocalWorktreeSummary[] = [];
  let offlineBaseBranch = "main";
  let offlineHeadSha = "";
  let offlineRemoteUrl = "";

  let workerRunner: SwarmWorkerRunner | null = null;
  let workerTunnel: ActiveTunnel | null = null;
  let workerPairPoll: NodeJS.Timeout | null = null;
  let workerState: WorkerPairingState = {
    state: "IDLE",
    hubUrl: "",
    requestId: null,
    error: null,
    assignedAgentId: null,
    assignedRole: null,
    repoUrl: null
  };

  const sseClients = new Set<http.ServerResponse>();
  let pushTimer: NodeJS.Timeout | null = null;

  const buildOfflineWorktrees = async (): Promise<LocalWorktreeSummary[]> => {
    if (!hostHub?.localGit || !hostHub.localPool) return [];
    const { worktrees } = await hostHub.localGit.listWorktrees().catch(() => ({ worktrees: [] }));
    const subagents = hostHub.localPool.listSubagents();
    const tasks = hostHub.swarm.listTasks({ include_killed: false }).tasks;
    const taskById = new Map(tasks.map((t) => [t.task_id, t]));
    const taskByBranch = new Map(tasks.filter((t) => t.branch_name).map((t) => [t.branch_name!, t]));
    const subByPath = new Map(subagents.map((s) => [path.resolve(s.worktree_path), s]));

    const resolvedRepo = path.resolve(hostHub.localGit.repoPath);
    const out: LocalWorktreeSummary[] = [];
    for (const wt of worktrees) {
      const absWt = path.resolve(wt.path);
      const isMain = absWt === resolvedRepo;
      const sub = subByPath.get(absWt);
      const linkedTask =
        (sub?.task_id ? taskById.get(sub.task_id) : undefined) ||
        (wt.branch ? taskByBranch.get(wt.branch) : undefined) ||
        null;
      let changedFiles: string[] = [];
      if (!isMain) {
        const diff = await hostHub.localGit.inspectWorktreeDiff(absWt).catch(() => null);
        if (diff) changedFiles = diff.changed_files;
      }
      out.push({
        path: absWt,
        branch: wt.branch || "(detached)",
        head: wt.head,
        isMain,
        taskId: linkedTask?.task_id || sub?.task_id || null,
        taskTitle: linkedTask?.title || null,
        taskStatus: linkedTask?.status || null,
        changedFilesCount: changedFiles.length,
        changedFiles
      });
    }
    return out;
  };

  const refreshOfflineState = async () => {
    if (!hostHub?.localPool || !offlineConfig) return;
    try {
      offlineCapabilities = await hostHub.localPool.getCapabilities();
      offlineBaseBranch = offlineCapabilities.baseBranch || offlineBaseBranch;
      offlineHeadSha = offlineCapabilities.headSha || offlineHeadSha;
      offlineRemoteUrl = offlineCapabilities.remoteUrl || offlineRemoteUrl;
      offlineWorktrees = await buildOfflineWorktrees();
    } catch {
      // ignore background refresh error
    }
  };

  const buildControlSnapshot = () => {
    const mode = hostHub ? (offlineConfig ? "offline" : "host") : workerState.state !== "IDLE" ? "worker" : "idle";
    return {
      mode,
      offline:
        hostHub && offlineConfig
          ? {
              sessionName: offlineConfig.sessionName || "Offline Swarm",
              localRepoPath: offlineConfig.localRepoPath,
              repoUrl: offlineConfig.repoUrl || "",
              baseBranch: offlineBaseBranch,
              headSha: offlineHeadSha,
              remoteUrl: offlineRemoteUrl,
              localUrl: hostHub.localUrl,
              primaryCodingApp: offlineConfig.primaryCodingApp || "antigravity",
              enabledApps: offlineConfig.enabledApps || ["antigravity", "kiro-crew", "codex", "claude-code"],
              autoMerge: Boolean(hostHub.swarm.getSwarmStatus().contest_state.auto_merge_enabled),
              snapshot: hostHub.swarm.getSwarmStatus(),
              orchestratorCli: hostHub.orchestrator.getCliState(),
              capabilities: offlineCapabilities,
              subagents: hostHub.localPool ? hostHub.localPool.listSubagents() : [],
              worktrees: offlineWorktrees,
              logs: hostHub.swarm.listRunnerLogs({ limit: 200 })
            }
          : null,
      host:
        hostHub && !offlineConfig
          ? {
              sessionName: hostConfig?.sessionName || "SwarmHub",
              connectivityMode: hostConfig?.connectivityMode || "lan",
              approvalPolicy: hostConfig?.approvalPolicy || "manual",
              localUrl: hostHub.localUrl,
              reachableUrl: hostHub.reachableUrl,
              inviteCode: hostHub.inviteCode,
              pairingCode: hostHub.pairingCode,
              pin: hostHub.pin,
              tunnelActive: Boolean(hostTunnel),
              snapshot: hostHub.swarm.getSwarmStatus(),
              orchestratorCli: hostHub.orchestrator.getCliState(),
              logs: hostHub.swarm.listRunnerLogs({ limit: 150 })
            }
          : null,
      worker:
        workerState.state !== "IDLE"
          ? {
              pairing: workerState,
              runner: workerRunner ? workerRunner.getSnapshot() : null,
              logs: workerRunner ? workerRunner.getRecentLogs() : []
            }
          : null
    };
  };

  const broadcastState = () => {
    if (sseClients.size === 0) return;
    if (pushTimer) return;
    pushTimer = setTimeout(() => {
      pushTimer = null;
      const payload = `event: state\ndata: ${JSON.stringify(buildControlSnapshot())}\n\n`;
      for (const res of sseClients) {
        try {
          res.write(payload);
        } catch {
          sseClients.delete(res);
        }
      }
    }, 120);
    pushTimer.unref();
  };

  const pushLogEvent = (target: "host" | "worker" | "orchestrator", entry: RunnerLogEntry) => {
    if (sseClients.size === 0) return;
    const payload = `event: log\ndata: ${JSON.stringify({ target, entry })}\n\n`;
    for (const res of sseClients) {
      try {
        res.write(payload);
      } catch {
        sseClients.delete(res);
      }
    }
  };

  const stopHost = async () => {
    if (hostDiscovery) {
      await hostDiscovery.close().catch(() => {});
      hostDiscovery = null;
    }
    if (hostTunnel) {
      await hostTunnel.close().catch(() => {});
      hostTunnel = null;
    }
    if (hostHub) {
      await hostHub.close().catch(() => {});
      hostHub = null;
    }
    hostConfig = null;
    offlineConfig = null;
    offlineCapabilities = null;
    offlineWorktrees = [];
    offlineBaseBranch = "main";
    offlineHeadSha = "";
    offlineRemoteUrl = "";
    broadcastState();
  };

  const stopWorker = async () => {
    if (workerPairPoll) {
      clearInterval(workerPairPoll);
      workerPairPoll = null;
    }
    if (workerRunner) {
      await workerRunner.stop().catch(() => {});
      workerRunner = null;
    }
    if (workerTunnel) {
      await workerTunnel.close().catch(() => {});
      workerTunnel = null;
    }
    workerState = {
      state: "IDLE",
      hubUrl: "",
      requestId: null,
      error: null,
      assignedAgentId: null,
      assignedRole: null,
      repoUrl: null
    };
    broadcastState();
  };

  const isAuthed = (req: http.IncomingMessage, urlObj: URL): boolean => {
    const hdr = req.headers["x-control-token"];
    const q = urlObj.searchParams.get("token");
    const provided = typeof hdr === "string" ? hdr : q || "";
    return Boolean(provided) && timingSafeMatch(provided, cfg.token);
  };

  const server = http.createServer(async (req, res) => {
    const urlObj = new URL(req.url || "/", `http://127.0.0.1:${cfg.port}`);
    const pathname = urlObj.pathname;

    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-Control-Token, Authorization");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    if (pathname === "/control/health" && req.method === "GET") {
      sendJson(res, 200, { ok: true, service: "swarmhub-control", pid: process.pid });
      return;
    }

    if (!isAuthed(req, urlObj)) {
      sendJson(res, 401, { ok: false, error: "Invalid X-Control-Token." });
      return;
    }

    try {
      if (pathname === "/control/state" && req.method === "GET") {
        sendJson(res, 200, buildControlSnapshot());
        return;
      }

      if (pathname === "/control/events" && req.method === "GET") {
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          Connection: "keep-alive"
        });
        sseClients.add(res);
        res.write(`event: state\ndata: ${JSON.stringify(buildControlSnapshot())}\n\n`);
        req.on("close", () => sseClients.delete(res));
        return;
      }

      if (pathname === "/control/doctor" && req.method === "GET") {
        sendJson(res, 200, await runDoctor());
        return;
      }

      if (pathname === "/control/networks" && req.method === "GET") {
        sendJson(res, 200, detectNetworkInterfaces());
        return;
      }

      if (pathname === "/control/lan/scan" && req.method === "GET") {
        const hubs = await scanLanHubs({ timeoutMs: 1200 });
        sendJson(res, 200, { ok: true, hubs });
        return;
      }

      if (pathname === "/control/github/repos" && req.method === "GET") {
        sendJson(res, 200, { ok: true, repos: await listUserGitHubRepos() });
        return;
      }

      if (pathname === "/control/github/repos" && req.method === "POST") {
        const body = await readJsonBody<{ name: string; description?: string; isPrivate?: boolean }>(req);
        const created = await createGitHubRepo(body);
        sendJson(res, 200, { ok: true, repo: created });
        return;
      }

      if (pathname === "/control/github/readme" && req.method === "POST") {
        const body = await readJsonBody<{ repoUrl?: string; localPath?: string }>(req);
        let content = "";
        if (body.localPath) {
          const p = path.join(expandHomePath(body.localPath), "README.md");
          if (fs.existsSync(p)) {
            content = fs.readFileSync(p, "utf8");
          }
        }
        if (!content && body.repoUrl) {
          content = await fetchGitHubReadme(body.repoUrl);
        }
        sendJson(res, 200, { ok: true, content });
        return;
      }

      if (pathname === "/control/local/git-info" && req.method === "POST") {
        const body = await readJsonBody<{ localPath: string }>(req);
        const resolvedLocal = expandHomePath(body.localPath);
        let remoteUrl = "";
        let readmeContent = "";
        try {
          const { stdout } = await execFileAsync("git", ["remote", "get-url", "origin"], {
            cwd: resolvedLocal,
            windowsHide: true,
            timeout: 3000
          });
          remoteUrl = stdout.trim();
        } catch {
          // ignore
        }
        const readmeFile = path.join(resolvedLocal, "README.md");
        if (fs.existsSync(readmeFile)) {
          readmeContent = fs.readFileSync(readmeFile, "utf8");
        }
        sendJson(res, 200, { ok: true, remoteUrl, readmeContent });
        return;
      }

      // ---- Host Lifecycle ----
      if (pathname === "/control/host/start" && req.method === "POST") {
        const rawOpts = await readJsonBody<HostStartOptions>(req);
        const opts: HostStartOptions = {
          ...rawOpts,
          localRepoPath: rawOpts.localRepoPath ? expandHomePath(rawOpts.localRepoPath) : undefined
        };
        await stopWorker();
        await stopHost();

        const slug = (opts.sessionName || "default").toLowerCase().replace(/[^a-z0-9-]+/g, "-").slice(0, 32) || "default";
        const dbPath = path.join(cfg.dataDir, "sessions", `${slug}.db`);

        hostConfig = opts;
        hostHub = await startHubServer({
          port: opts.port ?? 8787,
          dbPath,
          sessionName: opts.sessionName || "SwarmHub",
          repoUrl: opts.repoUrl || "",
          localRepoPath: opts.localRepoPath,
          readmeContent: opts.readmeContent,
          projectDescription: opts.projectDescription,
          pipeline: opts.pipeline,
          connectivityMode: opts.connectivityMode,
          approvalPolicy: opts.approvalPolicy,
          pin: opts.pin,
          githubToken: opts.githubToken,
          coreEntryPath: cfg.coreEntryPath,
          scaffoldBrief: opts.scaffoldBrief
        });

        hostHub.swarm.on("change", broadcastState);
        hostHub.swarm.on("pairing_request", broadcastState);
        hostHub.swarm.on("log", (entry) => pushLogEvent("host", entry));
        hostHub.orchestrator.on("log", (entry) => pushLogEvent("orchestrator", entry));
        hostHub.orchestrator.on("status", broadcastState);

        // Configure Connectivity Mode
        if (opts.connectivityMode === "cloudflare") {
          hostTunnel = await startCloudflareTunnel(hostHub.port);
          hostHub.setReachableUrl(hostTunnel.url);
        } else if (opts.connectivityMode === "ssh-reverse" && opts.sshConfig) {
          hostTunnel = await startSshReverseTunnel(opts.sshConfig, hostHub.port);
          hostHub.setReachableUrl(hostTunnel.url);
        } else if (opts.connectivityMode === "tailscale" && opts.tailscaleIp) {
          hostHub.setReachableUrl(`http://${opts.tailscaleIp}:${hostHub.port}`);
        }

        // Start UDP LAN responder in LAN mode (or always as local fallback)
        hostDiscovery = await startDiscoveryResponder(() => ({
          sessionName: opts.sessionName || "SwarmHub",
          hubUrl: hostHub!.reachableUrl,
          inviteCode: hostHub!.inviteCode,
          repo: opts.repoUrl || "",
          connectivityMode: opts.connectivityMode,
          workersOnline: hostHub!.swarm.getSwarmStatus().agents.filter((a) => a.status !== "STALE").length,
          port: hostHub!.port
        }));

        // Hybrid Orchestrator Setup (Antigravity, Kiro Crew, Codex, Claude Code, Cursor)
        const ides = new Set<ExternalIdeId>(opts.externalIdes ?? ["antigravity", "kiro", "codex", "claude"]);
        if (opts.primaryCodingApp) {
          ides.add(mapCodingAppToIde(opts.primaryCodingApp));
        }
        const hostWorkspace = opts.localRepoPath || process.cwd();
        if (ides.size > 0) {
          configureClientMcpFiles({
            hubUrl: hostHub.reachableUrl,
            token: hostHub.adminToken,
            assignment: {
              laptop_id: sanitizeLaptopId("host"),
              agent_id: "orchestrator-host",
              role: "orchestrator",
              allowed_paths: ["**"]
            },
            coreEntryPath: cfg.coreEntryPath,
            repoDir: hostWorkspace,
            ides: Array.from(ides)
          });
        }

        if (opts.openCodingAppOnLaunch && opts.primaryCodingApp) {
          launchCodingApp(opts.primaryCodingApp, hostWorkspace);
        }

        if (opts.orchestratorCli?.enabled && opts.orchestratorCli.autoStart) {
          hostHub.orchestrator.startCli({
            adapter: opts.orchestratorCli.adapter,
            model: opts.orchestratorCli.model,
            customCommand: opts.orchestratorCli.customCommand,
            cwd: opts.localRepoPath || process.cwd(),
            hubUrl: hostHub.reachableUrl
          });
        }

        broadcastState();
        sendJson(res, 200, { ok: true, state: buildControlSnapshot() });
        return;
      }

      if (pathname === "/control/host/stop" && req.method === "POST") {
        await stopHost();
        sendJson(res, 200, { ok: true, state: buildControlSnapshot() });
        return;
      }

      // ---- Offline (Local Multi-App) Lifecycle ----
      if (pathname === "/control/offline/start" && req.method === "POST") {
        const rawOpts = await readJsonBody<OfflineStartOptions>(req);
        await stopWorker();
        await stopHost();

        const rawUrl = rawOpts.repoUrl?.trim() || "";
        const derivedRepoName = rawUrl
          ? rawUrl.replace(/\.git$/i, "").split(/[/:]/).filter(Boolean).pop() || "offline-project"
          : (rawOpts.sessionName || "offline-project").toLowerCase().replace(/[^a-z0-9-]+/g, "-") || "offline-project";

        const resolvedLocalPath = rawOpts.localRepoPath?.trim()
          ? expandHomePath(rawOpts.localRepoPath.trim())
          : path.join(os.homedir(), "swarmhub-projects", derivedRepoName);

        const gitHelper = new LocalGitWorktreeHelper(
          resolvedLocalPath,
          path.join(resolvedLocalPath, ".swarmhub-worktrees")
        );
        const gitState = await gitHelper.ensureLocalGitRepo({
          autoInit: rawOpts.autoInitGit !== false,
          repoUrl: rawOpts.projectSource === "github" || rawUrl ? rawUrl : undefined
        });

        let readmeContent = rawOpts.readmeContent || "";
        if (!readmeContent.trim()) {
          const localReadme = path.join(resolvedLocalPath, "README.md");
          if (fs.existsSync(localReadme)) {
            readmeContent = fs.readFileSync(localReadme, "utf8");
          }
        }

        const enabledApps: CodingAppId[] =
          rawOpts.enabledApps && rawOpts.enabledApps.length > 0
            ? rawOpts.enabledApps
            : ["antigravity", "kiro-crew", "codex", "claude-code"];

        const slug =
          (rawOpts.sessionName || path.basename(resolvedLocalPath) || "offline")
            .toLowerCase()
            .replace(/[^a-z0-9-]+/g, "-")
            .slice(0, 32) || "offline";
        const dbPath = path.join(cfg.dataDir, "offline-sessions", `${slug}.db`);

        offlineConfig = {
          ...rawOpts,
          localRepoPath: resolvedLocalPath,
          repoUrl: rawUrl || gitState.remoteUrl || "",
          enabledApps
        };
        offlineBaseBranch = gitState.baseBranch;
        offlineHeadSha = gitState.headSha;
        offlineRemoteUrl = gitState.remoteUrl;

        hostHub = await startHubServer(
          {
            port: rawOpts.port ?? 8797,
            dbPath,
            sessionName: rawOpts.sessionName || path.basename(resolvedLocalPath) || "Offline Swarm",
            repoUrl: offlineConfig.repoUrl || "",
            localRepoPath: resolvedLocalPath,
            readmeContent,
            projectDescription: rawOpts.projectDescription,
            pipeline: rawOpts.pipeline,
            connectivityMode: "offline",
            approvalPolicy: "manual",
            coreEntryPath: cfg.coreEntryPath,
            enabledApps,
            enabledClis: rawOpts.enabledClis,
            maxSubagents: rawOpts.maxSubagents ?? "auto"
          },
          { localGit: gitHelper }
        );

        hostHub.swarm.on("change", () => {
          void refreshOfflineState().then(() => broadcastState());
        });
        hostHub.swarm.on("log", (entry) => pushLogEvent("host", entry));
        hostHub.orchestrator.on("log", (entry) => pushLogEvent("orchestrator", entry));
        hostHub.orchestrator.on("status", broadcastState);
        hostHub.localPool?.on("change", () => {
          void refreshOfflineState().then(() => broadcastState());
        });
        hostHub.localPool?.on("log", (entry) => pushLogEvent("host", entry));

        const ides = new Set<ExternalIdeId>(enabledApps.map((a) => mapCodingAppToIde(a)));
        if (rawOpts.primaryCodingApp) {
          ides.add(mapCodingAppToIde(rawOpts.primaryCodingApp));
        }
        if (ides.size > 0) {
          configureClientMcpFiles({
            hubUrl: hostHub.localUrl,
            token: hostHub.adminToken,
            assignment: {
              laptop_id: sanitizeLaptopId("local-offline"),
              agent_id: "orchestrator-host",
              role: "orchestrator",
              allowed_paths: ["**"]
            },
            coreEntryPath: cfg.coreEntryPath,
            repoDir: resolvedLocalPath,
            ides: Array.from(ides)
          });
        }

        if (rawOpts.openCodingAppOnLaunch && rawOpts.primaryCodingApp) {
          launchCodingApp(rawOpts.primaryCodingApp, resolvedLocalPath);
        }

        if (rawOpts.autoLaunchOrchestratorCli) {
          const adapter =
            rawOpts.orchestratorCliAdapter ||
            (rawOpts.primaryCodingApp ? mapCodingAppToCli(rawOpts.primaryCodingApp) : null) ||
            "claude";
          hostHub.orchestrator.startCli({
            adapter,
            model: rawOpts.orchestratorCliModel,
            customCommand: rawOpts.orchestratorCustomCommand,
            cwd: resolvedLocalPath,
            hubUrl: hostHub.localUrl,
            offlineMode: true,
            enabledApps
          });
        }

        await refreshOfflineState();
        broadcastState();
        sendJson(res, 200, { ok: true, state: buildControlSnapshot() });
        return;
      }

      if (pathname === "/control/offline/stop" && req.method === "POST") {
        await stopHost();
        sendJson(res, 200, { ok: true, state: buildControlSnapshot() });
        return;
      }

      if (pathname === "/control/offline/subagents/spawn" && req.method === "POST") {
        if (!hostHub?.localPool || !offlineConfig) {
          sendJson(res, 400, { ok: false, error: "Offline swarm session is not active." });
          return;
        }
        const body = await readJsonBody<{
          role: string;
          prompt: string;
          task_id?: string;
          difficulty?: TaskDifficulty;
          priority?: TaskPriority;
          coding_app?: CodingAppId;
          model?: string;
          mode?: "auto-cli" | "gui-only";
          open_gui?: boolean;
          force?: boolean;
        }>(req);
        const result = await hostHub.localPool.spawnSubagent(body);
        await refreshOfflineState();
        broadcastState();
        sendJson(res, result.ok ? 200 : 400, { ...result, state: buildControlSnapshot() });
        return;
      }

      if (pathname.startsWith("/control/offline/subagents/") && pathname.endsWith("/stop") && req.method === "POST") {
        if (!hostHub?.localPool) {
          sendJson(res, 400, { ok: false, error: "Offline swarm session is not active." });
          return;
        }
        const id = decodeURIComponent(pathname.slice("/control/offline/subagents/".length, -"/stop".length));
        const resStop = hostHub.localPool.stopSubagent(id);
        await refreshOfflineState();
        broadcastState();
        sendJson(res, resStop.ok ? 200 : 404, { ...resStop, state: buildControlSnapshot() });
        return;
      }

      if (pathname.startsWith("/control/offline/subagents/") && pathname.endsWith("/open-app") && req.method === "POST") {
        if (!hostHub?.localPool) {
          sendJson(res, 400, { ok: false, error: "Offline swarm session is not active." });
          return;
        }
        const id = decodeURIComponent(pathname.slice("/control/offline/subagents/".length, -"/open-app".length));
        const body = await readJsonBody<{ appId?: CodingAppId }>(req);
        const out = hostHub.localPool.openSubagentInApp(id, body.appId);
        sendJson(res, out.ok ? 200 : 404, out);
        return;
      }

      if (pathname === "/control/offline/worktrees" && req.method === "GET") {
        await refreshOfflineState();
        sendJson(res, 200, { ok: true, worktrees: offlineWorktrees, baseBranch: offlineBaseBranch, headSha: offlineHeadSha });
        return;
      }

      if (pathname === "/control/offline/worktrees/diff" && req.method === "POST") {
        if (!hostHub?.localGit) {
          sendJson(res, 400, { ok: false, error: "Offline swarm session is not active." });
          return;
        }
        const body = await readJsonBody<{ worktreePath: string }>(req);
        const diff = await hostHub.localGit.getWorktreeDetailedDiff(body.worktreePath);
        sendJson(res, 200, { ok: true, diff });
        return;
      }

      if (pathname === "/control/offline/worktrees/merge" && req.method === "POST") {
        if (!hostHub?.localGit) {
          sendJson(res, 400, { ok: false, error: "Offline swarm session is not active." });
          return;
        }
        const body = await readJsonBody<{
          branchName: string;
          taskId?: string;
          worktreePath?: string;
          method?: "squash" | "merge";
          commitMessage?: string;
        }>(req);
        const mergeRes = await hostHub.localGit.mergeLocalBranch({
          branch_name: body.branchName,
          method: body.method || "squash",
          commit_message: body.commitMessage,
          worktree_path: body.worktreePath
        });
        if (!mergeRes.ok) {
          sendJson(res, 400, mergeRes);
          return;
        }
        if (body.taskId) {
          hostHub.swarm.markTaskMergedLocally({
            agent_id: "orchestrator-host",
            task_id: body.taskId,
            head_sha: mergeRes.head_sha || "",
            changed_paths: mergeRes.changed_files || [],
            summary: body.commitMessage || `Merged ${body.branchName} into ${mergeRes.target_branch}`,
            branch_name: body.branchName
          });
        }
        await hostHub.localGit
          .discardTaskWorktree({
            task_id: body.taskId || body.branchName,
            worktree_path: body.worktreePath,
            branch_name: body.branchName
          })
          .catch(() => {});
        await refreshOfflineState();
        broadcastState();
        sendJson(res, 200, { ...mergeRes, ok: true, state: buildControlSnapshot() });
        return;
      }

      if (pathname === "/control/offline/worktrees/discard" && req.method === "POST") {
        if (!hostHub?.localGit) {
          sendJson(res, 400, { ok: false, error: "Offline swarm session is not active." });
          return;
        }
        const body = await readJsonBody<{ taskId?: string; worktreePath: string; branchName?: string }>(req);
        await hostHub.localGit.discardTaskWorktree({
          task_id: body.taskId || path.basename(body.worktreePath),
          worktree_path: body.worktreePath,
          branch_name: body.branchName
        });
        await refreshOfflineState();
        broadcastState();
        sendJson(res, 200, { ok: true, state: buildControlSnapshot() });
        return;
      }

      if (pathname === "/control/offline/git/push" && req.method === "POST") {
        if (!hostHub?.localGit) {
          sendJson(res, 400, { ok: false, error: "Offline swarm session is not active." });
          return;
        }
        const body = await readJsonBody<{ remote?: string; branch?: string }>(req);
        const pushRes = await hostHub.localGit.pushToRemote(body.remote || "origin", body.branch);
        await refreshOfflineState();
        broadcastState();
        sendJson(res, 200, pushRes);
        return;
      }

      if (pathname === "/control/offline/limits" && req.method === "PATCH") {
        if (!hostHub?.localPool) {
          sendJson(res, 400, { ok: false, error: "Offline swarm session is not active." });
          return;
        }
        const body = await readJsonBody<{
          maxSubagents?: number | "auto";
          reserveRamMb?: number;
          autoMerge?: boolean;
          enabledApps?: CodingAppId[];
        }>(req);
        hostHub.localPool.updateLimits({
          maxSubagents: body.maxSubagents,
          reserveRamMb: body.reserveRamMb,
          enabledApps: body.enabledApps
        });
        if (body.autoMerge !== undefined) {
          hostHub.swarm.setContestState({
            agent_id: "orchestrator-host",
            auto_merge_enabled: body.autoMerge,
            force_takeover: true
          });
        }
        await refreshOfflineState();
        broadcastState();
        sendJson(res, 200, { ok: true, state: buildControlSnapshot() });
        return;
      }

      // Proxy authenticated Host calls to running Hub API
      if (pathname.startsWith("/control/host/api/")) {
        if (!hostHub) {
          sendJson(res, 400, { ok: false, error: "Host Hub is not running." });
          return;
        }
        const subPath = "/api/" + pathname.slice("/control/host/api/".length) + urlObj.search;
        const bodyRaw = req.method === "GET" || req.method === "DELETE" ? undefined : JSON.stringify(await readJsonBody(req));
        const upstream = await fetch(`${hostHub.localUrl}${subPath}`, {
          method: req.method,
          headers: {
            Authorization: `Bearer ${hostHub.adminToken}`,
            ...(bodyRaw ? { "Content-Type": "application/json" } : {})
          },
          body: bodyRaw
        });
        const text = await upstream.text();
        res.writeHead(upstream.status, { "Content-Type": "application/json; charset=utf-8" });
        res.end(text);
        broadcastState();
        return;
      }

      // ---- Worker Lifecycle ----
      if (pathname === "/control/worker/join" && req.method === "POST") {
        const opts = await readJsonBody<WorkerJoinOptions>(req);
        await stopHost();
        await stopWorker();

        if (!opts.inviteCode) {
          sendJson(res, 400, { ok: false, error: "Invite code is required." });
          return;
        }

        const decoded = decodeInviteCode(opts.inviteCode);
        let effectiveHubUrl = decoded.hubUrl;

        workerState = {
          state: "PAIRING",
          hubUrl: effectiveHubUrl,
          requestId: null,
          error: null,
          assignedAgentId: null,
          assignedRole: null,
          repoUrl: decoded.repo || null
        };
        broadcastState();

        if (opts.sshLocalConfig && (opts.sshLocalConfig.host || opts.sshLocalConfig.sshConfigHost)) {
          workerTunnel = await startSshLocalTunnel(opts.sshLocalConfig);
          effectiveHubUrl = workerTunnel.url;
          workerState.hubUrl = effectiveHubUrl;
        }

        const [apps, clis, gh] = await Promise.all([
          Promise.resolve(detectInstalledCodingApps()),
          detectInstalledClis(false),
          detectGhUser()
        ]);
        const detectedTools = Array.from(
          new Set([
            ...apps.filter((a) => a.appInstalled || a.cliInstalled).map((a) => a.id),
            ...clis.filter((c) => c.installed).map((c) => c.id)
          ])
        );
        const laptopId = sanitizeLaptopId(os.hostname());

        const pairResp = await fetch(`${effectiveHubUrl}/api/pair/request`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            pairing_code: decoded.pairingCode,
            laptop_id: laptopId,
            hostname: os.hostname(),
            os: `${os.platform()} ${os.release()}`,
            cpus: os.cpus().length,
            total_ram_mb: Math.round(os.totalmem() / 1048576),
            free_ram_mb: Math.round(os.freemem() / 1048576),
            detected_clis: detectedTools,
            github_login: gh.user,
            preferred_role: opts.preferredRole,
            pin: opts.pin
          }),
          signal: AbortSignal.timeout(8000)
        });

        const pairJson = (await pairResp.json()) as {
          ok: boolean;
          error?: string;
          request_id?: string;
          status?: "PENDING" | "APPROVED" | "REJECTED";
          worker_token?: string;
          hmac_secret?: string;
          assigned_agent_id?: string;
          assigned_role?: string;
          allowed_paths?: string[];
          repo_url?: string;
        };

        if (!pairResp.ok || !pairJson.ok) {
          workerState.state = "ERROR";
          workerState.error = pairJson.error || `Pairing rejected (HTTP ${pairResp.status})`;
          broadcastState();
          sendJson(res, 400, { ok: false, error: workerState.error });
          return;
        }

        const startRunnerWithGrant = async (grant: {
          worker_token: string;
          hmac_secret: string;
          assigned_agent_id: string;
          assigned_role: string;
          allowed_paths: string[];
          repo_url?: string;
        }) => {
          workerState = {
            state: "RUNNING",
            hubUrl: effectiveHubUrl,
            requestId: pairJson.request_id || null,
            error: null,
            assignedAgentId: grant.assigned_agent_id,
            assignedRole: grant.assigned_role,
            repoUrl: grant.repo_url || decoded.repo || null
          };

          const executionMode = opts.executionMode || "coding-app";
          const mappedAppCli = opts.codingApp ? mapCodingAppToCli(opts.codingApp) : null;
          const resolvedAdapter =
            executionMode === "coding-app" && mappedAppCli ? mappedAppCli : opts.cliAdapter;

          workerRunner = new SwarmWorkerRunner({
            hubUrl: effectiveHubUrl,
            workerToken: grant.worker_token,
            hmacSecret: grant.hmac_secret,
            agentId: grant.assigned_agent_id,
            laptopId,
            role: grant.assigned_role,
            allowedPaths: grant.allowed_paths,
            repoUrl: grant.repo_url || decoded.repo || "",
            workDir: expandHomePath(opts.workDir),
            executionMode,
            codingApp: opts.codingApp,
            autoRunWithAppCli: opts.autoRunWithAppCli ?? true,
            cliAdapter: resolvedAdapter,
            customCliCommand: opts.customCliCommand,
            defaultModel: opts.model,
            coreEntryPath: cfg.coreEntryPath,
            reserveRamMb: opts.reserveRamMb ?? 1536,
            slotRamMb: opts.slotRamMb ?? 600,
            maxSlots: opts.maxSlots ?? "auto"
          });

          workerRunner.on("status", broadcastState);
          workerRunner.on("log", (entry) => pushLogEvent("worker", entry));

          try {
            await workerRunner.start();
          } catch (err) {
            workerState.state = "ERROR";
            workerState.error = err instanceof Error ? err.message : String(err);
          }
          broadcastState();
        };

        if (pairJson.status === "APPROVED" && pairJson.worker_token && pairJson.hmac_secret && pairJson.assigned_agent_id) {
          await startRunnerWithGrant({
            worker_token: pairJson.worker_token,
            hmac_secret: pairJson.hmac_secret,
            assigned_agent_id: pairJson.assigned_agent_id,
            assigned_role: pairJson.assigned_role || "worker",
            allowed_paths: pairJson.allowed_paths || ["**"],
            repo_url: pairJson.repo_url
          });
        } else {
          workerState.state = "AWAITING_APPROVAL";
          workerState.requestId = pairJson.request_id || null;
          broadcastState();

          workerPairPoll = setInterval(async () => {
            if (!workerState.requestId) return;
            try {
              const stResp = await fetch(
                `${effectiveHubUrl}/api/pair/status/${encodeURIComponent(workerState.requestId)}?pairing_code=${encodeURIComponent(decoded.pairingCode)}`,
                { signal: AbortSignal.timeout(4000) }
              );
              const stJson = (await stResp.json()) as {
                ok: boolean;
                status?: "PENDING" | "APPROVED" | "REJECTED";
                rejection_reason?: string;
                worker_token?: string;
                hmac_secret?: string;
                assigned_agent_id?: string;
                assigned_role?: string;
                allowed_paths?: string[];
                repo_url?: string;
              };
              if (stJson.status === "APPROVED" && stJson.worker_token && stJson.hmac_secret && stJson.assigned_agent_id) {
                if (workerPairPoll) {
                  clearInterval(workerPairPoll);
                  workerPairPoll = null;
                }
                await startRunnerWithGrant({
                  worker_token: stJson.worker_token,
                  hmac_secret: stJson.hmac_secret,
                  assigned_agent_id: stJson.assigned_agent_id,
                  assigned_role: stJson.assigned_role || "worker",
                  allowed_paths: stJson.allowed_paths || ["**"],
                  repo_url: stJson.repo_url
                });
              } else if (stJson.status === "REJECTED") {
                if (workerPairPoll) {
                  clearInterval(workerPairPoll);
                  workerPairPoll = null;
                }
                workerState.state = "REJECTED";
                workerState.error = stJson.rejection_reason || "Host rejected the join request.";
                broadcastState();
              }
            } catch {
              // Retry on next tick
            }
          }, 2000);
          workerPairPoll.unref();
        }

        sendJson(res, 200, { ok: true, state: buildControlSnapshot() });
        return;
      }

      if (pathname === "/control/worker/settings" && req.method === "POST") {
        const body = await readJsonBody<{
          reserveRamMb?: number;
          maxSlots?: number | "auto";
          paused?: boolean;
        }>(req);
        if (!workerRunner) {
          sendJson(res, 400, { ok: false, error: "Worker runner is not active." });
          return;
        }
        if (body.reserveRamMb !== undefined) workerRunner.setReserveRamMb(body.reserveRamMb);
        if (body.maxSlots !== undefined) workerRunner.setMaxSlots(body.maxSlots);
        if (body.paused !== undefined) workerRunner.setPaused(body.paused);
        broadcastState();
        sendJson(res, 200, { ok: true, runner: workerRunner.getSnapshot() });
        return;
      }

      if (pathname === "/control/worker/stop" && req.method === "POST") {
        await stopWorker();
        sendJson(res, 200, { ok: true, state: buildControlSnapshot() });
        return;
      }

      if (pathname === "/control/app/launch" && req.method === "POST") {
        const body = await readJsonBody<{ appId: CodingAppId; workspaceDir?: string }>(req);
        const ide = mapCodingAppToIde(body.appId);
        let targetDir = body.workspaceDir ? expandHomePath(body.workspaceDir) : "";

        if (hostHub) {
          targetDir = targetDir || offlineConfig?.localRepoPath || hostConfig?.localRepoPath || process.cwd();
          configureClientMcpFiles({
            hubUrl: hostHub.localUrl,
            token: hostHub.adminToken,
            assignment: {
              laptop_id: sanitizeLaptopId("host"),
              agent_id: "orchestrator-host",
              role: "orchestrator",
              allowed_paths: ["**"]
            },
            coreEntryPath: cfg.coreEntryPath,
            repoDir: targetDir,
            ides: [ide]
          });
        } else if (workerRunner) {
          const wSnap = workerRunner.getSnapshot();
          targetDir = targetDir || wSnap.repoDir;
        } else {
          targetDir = targetDir || process.cwd();
        }

        const result = launchCodingApp(body.appId, targetDir);
        sendJson(res, 200, { ...result, ok: true, appLaunched: result.ok, workspaceDir: targetDir });
        return;
      }

      sendJson(res, 404, { ok: false, error: `Unknown control endpoint '${pathname}'.` });
    } catch (err) {
      sendJson(res, 500, { ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(cfg.port, "127.0.0.1", () => resolve());
  });

  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : cfg.port;

  return {
    port: actualPort,
    async close() {
      await stopWorker();
      await stopHost();
      for (const res of sseClients) {
        try {
          res.end();
        } catch {
          // ignore
        }
      }
      sseClients.clear();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  };
}
