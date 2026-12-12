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
import { createGitHubRepo, fetchGitHubReadme, listUserGitHubRepos } from "./github.js";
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
  RunnerLogEntry,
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

  const buildControlSnapshot = () => {
    const mode = hostHub ? "host" : workerState.state !== "IDLE" ? "worker" : "idle";
    return {
      mode,
      host: hostHub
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
          targetDir = targetDir || hostConfig?.localRepoPath || process.cwd();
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
