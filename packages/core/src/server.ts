import crypto from "node:crypto";
import http from "node:http";
import path from "node:path";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { configureClientMcpFiles, parseGitHubRemoteUrl, sanitizeLaptopId } from "./autoconfig.js";
import { SwarmDatabase } from "./db.js";
import { LocalGitWorktreeHelper } from "./git-local.js";
import { LocalSubagentPool } from "./local-pool.js";
import {
  checkGitHubCollaboratorPushAccess,
  GitHubService,
  listOpenPullRequests,
  resolveGitHubToken,
  verifyGitHubWebhookSignature,
  type GitHubApiAdapter
} from "./github.js";
import { createSwarmMcpServer } from "./mcp.js";
import { OrchestratorController } from "./orchestrator.js";
import { encodeInviteCode, generatePin, generateSecret, timingSafeMatch } from "./pairing.js";
import { buildOrchestratorBootstrapPrompt, scaffoldRepoBriefFiles } from "./pipeline.js";
import { SwarmEngine } from "./swarm.js";
import type { DefaultAgentContext } from "./tools/agents.js";
import { detectNetworkInterfaces } from "./tunnels.js";
import type {
  ApprovalPolicy,
  CliAdapterId,
  CodingAppId,
  ConnectivityMode,
  ExternalIdeId,
  PipelineConfig,
  RunnerLogEntry,
  TaskDifficulty,
  TaskPriority
} from "./types.js";

export interface HubServerConfig {
  port: number;
  host?: string;
  dbPath: string;
  sessionName: string;
  repoUrl: string;
  localRepoPath?: string;
  readmeContent?: string;
  projectDescription?: string;
  pipeline: PipelineConfig;
  connectivityMode: ConnectivityMode;
  approvalPolicy: ApprovalPolicy;
  pin?: string;
  adminToken?: string;
  pairingCode?: string;
  githubToken?: string;
  githubWebhookSecret?: string;
  coreEntryPath: string;
  scaffoldBrief?: boolean;
  enabledApps?: CodingAppId[];
  enabledClis?: CliAdapterId[];
  maxSubagents?: number | "auto";
}

export interface RunningHubServer {
  httpServer: http.Server;
  db: SwarmDatabase;
  swarm: SwarmEngine;
  github: GitHubService;
  orchestrator: OrchestratorController;
  localGit?: LocalGitWorktreeHelper;
  localPool?: LocalSubagentPool;
  port: number;
  localUrl: string;
  reachableUrl: string;
  adminToken: string;
  pairingCode: string;
  pin: string | null;
  inviteCode: string;
  setReachableUrl: (url: string) => void;
  close: () => Promise<void>;
}

function readRawBody(req: http.IncomingMessage, maxBytes = 2 * 1024 * 1024): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error("Payload too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function readJsonBody<T = Record<string, unknown>>(req: http.IncomingMessage): Promise<T> {
  const raw = await readRawBody(req);
  if (!raw.length) return {} as T;
  return JSON.parse(raw.toString("utf8")) as T;
}

function extractBearer(req: http.IncomingMessage, urlObj: URL): string {
  const auth = req.headers.authorization || "";
  if (auth.startsWith("Bearer ")) {
    return auth.slice("Bearer ".length).trim();
  }
  return urlObj.searchParams.get("token") || "";
}

function extractAgentContext(req: http.IncomingMessage): DefaultAgentContext {
  const ctx: DefaultAgentContext = {};
  const agentId = req.headers["x-agent-id"];
  const laptopId = req.headers["x-laptop-id"];
  const role = req.headers["x-agent-role"];
  const allowedRaw = req.headers["x-allowed-paths"];

  if (typeof agentId === "string" && agentId.trim()) ctx.agent_id = agentId.trim();
  if (typeof laptopId === "string" && laptopId.trim()) ctx.laptop_id = laptopId.trim();
  if (typeof role === "string" && role.trim()) ctx.role = role.trim();
  if (typeof allowedRaw === "string" && allowedRaw.trim()) {
    try {
      const parsed = JSON.parse(allowedRaw);
      if (Array.isArray(parsed)) {
        ctx.allowed_paths = parsed.map(String);
      }
    } catch {
      ctx.allowed_paths = allowedRaw
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    }
  }
  return ctx;
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload));
}

export async function startHubServer(
  cfg: HubServerConfig,
  overrides?: { githubAdapter?: GitHubApiAdapter; localGit?: LocalGitWorktreeHelper }
): Promise<RunningHubServer> {
  const db = new SwarmDatabase(cfg.dbPath);
  const swarm = new SwarmEngine(db, {
    minFreeRamMb: cfg.pipeline.reserveRamMb
  });
  swarm.startSweeper(15);

  const parsedRepo = parseGitHubRemoteUrl(cfg.repoUrl || "");
  const session = swarm.savePipelineSession({
    session_name: cfg.sessionName,
    repo_url: cfg.repoUrl,
    repo_owner: parsedRepo?.owner || "",
    repo_name: parsedRepo?.repo || "",
    local_repo_path: cfg.localRepoPath || "",
    readme_content: cfg.readmeContent || "",
    project_description: cfg.projectDescription || "",
    config: cfg.pipeline
  });

  if (cfg.scaffoldBrief && cfg.localRepoPath) {
    try {
      scaffoldRepoBriefFiles(cfg.localRepoPath, session);
    } catch {
      // Non-fatal
    }
  }

  const ghToken = await resolveGitHubToken(cfg.githubToken);
  const github = new GitHubService(
    {
      token: ghToken,
      owner: parsedRepo?.owner || "",
      repo: parsedRepo?.repo || "",
      defaultBranch: "main",
      webhookSecret: cfg.githubWebhookSecret || "",
      pollIntervalSeconds: 30
    },
    overrides?.githubAdapter
  );
  if (github.isConfigured() && !overrides?.githubAdapter) {
    github.startPolling(swarm);
  }

  const orchestrator = new OrchestratorController(swarm);
  const localGit =
    overrides?.localGit ||
    (cfg.connectivityMode === "offline" && cfg.localRepoPath
      ? new LocalGitWorktreeHelper(
          cfg.localRepoPath,
          path.join(cfg.localRepoPath, ".swarmhub-worktrees")
        )
      : undefined);
  let localPool: LocalSubagentPool | undefined;

  const adminToken = cfg.adminToken || generateSecret("swadm", 24);
  const pairingCode = cfg.pairingCode || generateSecret("pair", 12);
  const pin = cfg.approvalPolicy === "pin" ? (cfg.pin || generatePin()) : null;

  let reachableUrl = "";
  let inviteCode = "";

  const sseClients = new Set<http.ServerResponse>();
  let broadcastTimer: NodeJS.Timeout | null = null;

  const pushSseEvent = (eventName: string, data: unknown) => {
    if (sseClients.size === 0) return;
    const payload = `event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of sseClients) {
      try {
        res.write(payload);
      } catch {
        sseClients.delete(res);
      }
    }
  };

  const pushSnapshot = () => {
    pushSseEvent("snapshot", {
      ...swarm.getSwarmStatus(),
      orchestrator_cli: orchestrator.getCliState()
    });
  };

  swarm.on("change", () => {
    if (sseClients.size === 0 || broadcastTimer) return;
    broadcastTimer = setTimeout(() => {
      broadcastTimer = null;
      pushSnapshot();
    }, 150);
    broadcastTimer.unref();
  });

  swarm.on("pairing_request", (reqRec) => pushSseEvent("pairing_request", reqRec));
  swarm.on("log", (logEntry) => pushSseEvent("log", logEntry));
  orchestrator.on("log", (logEntry) => pushSseEvent("orchestrator_log", logEntry));
  orchestrator.on("status", (st) => pushSseEvent("orchestrator_status", st));

  const sseKeepAlive = setInterval(() => {
    for (const res of sseClients) {
      try {
        res.write(": ping\n\n");
      } catch {
        sseClients.delete(res);
      }
    }
  }, 15000);
  sseKeepAlive.unref();

  swarm.setContestState({
    agent_id: "orchestrator-host",
    auto_merge_enabled: cfg.pipeline.autoMerge,
    force_takeover: true
  });

  const isAdmin = (req: http.IncomingMessage, urlObj: URL): boolean => {
    const tok = extractBearer(req, urlObj);
    return Boolean(tok) && timingSafeMatch(tok, adminToken);
  };

  const isAuthorizedClient = (req: http.IncomingMessage, urlObj: URL): boolean => {
    if (isAdmin(req, urlObj)) return true;
    const tok = extractBearer(req, urlObj);
    if (!tok) return false;
    return Boolean(swarm.findApprovedWorkerByToken(tok));
  };

  const httpServer = http.createServer(async (req, res) => {
    const urlObj = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    const pathname = urlObj.pathname;

    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader(
      "Access-Control-Allow-Headers",
      "Authorization, Content-Type, X-Agent-Id, X-Laptop-Id, X-Agent-Role, X-Allowed-Paths, X-Pairing-Code, Mcp-Session-Id"
    );
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    try {
      // 1. Public Health
      if (pathname === "/health" && req.method === "GET") {
        const snap = swarm.getSwarmStatus();
        sendJson(res, 200, {
          ok: true,
          service: "swarmhub",
          version: "0.1.0",
          session_name: snap.pipeline?.session_name || cfg.sessionName,
          repo_url: snap.pipeline?.repo_url || cfg.repoUrl,
          connectivity_mode: cfg.connectivityMode,
          approval_policy: cfg.approvalPolicy,
          workers_online: snap.agents.filter((a) => a.status !== "STALE" && a.status !== "OFFLINE").length,
          is_frozen: snap.contest_state.is_frozen
        });
        return;
      }

      // 2. Public Pairing Request (guarded by pairingCode)
      if (pathname === "/api/pair/request" && req.method === "POST") {
        const body = await readJsonBody<{
          pairing_code?: string;
          laptop_id?: string;
          hostname?: string;
          os?: string;
          cpus?: number;
          total_ram_mb?: number;
          free_ram_mb?: number;
          detected_clis?: string[];
          github_login?: string;
          preferred_role?: string;
          pin?: string;
        }>(req);

        if (!body.pairing_code || !timingSafeMatch(body.pairing_code, pairingCode)) {
          sendJson(res, 403, { ok: false, error: "Invalid pairing code." });
          return;
        }

        let autoApprove = false;
        if (cfg.approvalPolicy === "pin") {
          if (pin && body.pin && timingSafeMatch(String(body.pin).trim(), pin)) {
            autoApprove = true;
          } else {
            sendJson(res, 403, { ok: false, error: "Invalid or missing 6-digit PIN." });
            return;
          }
        } else if (cfg.approvalPolicy === "github-collaborator" && body.github_login && cfg.repoUrl) {
          autoApprove = await checkGitHubCollaboratorPushAccess(cfg.repoUrl, body.github_login);
        }

        const record = swarm.createPairingRequest({
          laptop_id: body.laptop_id || body.hostname || "worker",
          hostname: body.hostname || body.laptop_id || "worker",
          os: body.os || "unknown",
          cpus: Number(body.cpus || 1),
          total_ram_mb: Number(body.total_ram_mb || 0),
          free_ram_mb: Number(body.free_ram_mb || 0),
          detected_clis: Array.isArray(body.detected_clis) ? body.detected_clis.map(String) : [],
          github_login: body.github_login || null,
          preferred_role: body.preferred_role || null,
          autoApprove
        });

        const pipeline = swarm.getPipelineSession();
        sendJson(res, 200, {
          ok: true,
          request_id: record.request_id,
          status: record.status,
          ...(record.status === "APPROVED"
            ? {
                worker_token: record.worker_token,
                hmac_secret: record.hmac_secret,
                assigned_agent_id: record.assigned_agent_id,
                assigned_role: record.assigned_role,
                allowed_paths: record.allowed_paths,
                repo_url: pipeline?.repo_url || cfg.repoUrl
              }
            : {})
        });
        return;
      }

      if (pathname.startsWith("/api/pair/status/") && req.method === "GET") {
        const requestId = pathname.slice("/api/pair/status/".length).trim();
        const code = (req.headers["x-pairing-code"] as string | undefined) || urlObj.searchParams.get("pairing_code") || "";
        if (!code || !timingSafeMatch(code, pairingCode)) {
          sendJson(res, 403, { ok: false, error: "Invalid pairing code." });
          return;
        }
        const rec = swarm.getPairingRequest(requestId);
        if (!rec) {
          sendJson(res, 404, { ok: false, error: "Pairing request not found." });
          return;
        }
        const pipeline = swarm.getPipelineSession();
        sendJson(res, 200, {
          ok: true,
          request_id: rec.request_id,
          status: rec.status,
          rejection_reason: rec.rejection_reason,
          ...(rec.status === "APPROVED"
            ? {
                worker_token: rec.worker_token,
                hmac_secret: rec.hmac_secret,
                assigned_agent_id: rec.assigned_agent_id,
                assigned_role: rec.assigned_role,
                allowed_paths: rec.allowed_paths,
                repo_url: pipeline?.repo_url || cfg.repoUrl
              }
            : {})
        });
        return;
      }

      // 3. GitHub Webhook
      if (pathname === "/webhooks/github" && req.method === "POST") {
        const raw = await readRawBody(req);
        const sig = req.headers["x-hub-signature-256"] as string | undefined;
        if (!verifyGitHubWebhookSignature(raw, sig, cfg.githubWebhookSecret || "")) {
          sendJson(res, 401, { ok: false, error: "Invalid GitHub webhook signature." });
          return;
        }
        const eventName = String(req.headers["x-github-event"] || "");
        const payload = JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
        const result = github.handleWebhookEvent(swarm, eventName, payload);
        sendJson(res, 200, { ok: true, ...result });
        return;
      }

      // Everything below requires Admin or Approved Worker token
      if (!isAuthorizedClient(req, urlObj)) {
        sendJson(res, 401, { ok: false, error: "Unauthorized. Missing or invalid Bearer token." });
        return;
      }

      // 4. MCP StreamableHTTP Endpoint (stateless per request)
      if (pathname === "/mcp") {
        if (req.method === "POST") {
          const parsedBody = await readJsonBody(req);
          const defaultCtx = extractAgentContext(req);
          const mcpServer = createSwarmMcpServer({
            swarm,
            github,
            localGit,
            localPool,
            defaultAgentContext: defaultCtx
          });
          const transport = new StreamableHTTPServerTransport({
            sessionIdGenerator: undefined
          });
          res.on("close", () => {
            void transport.close();
            void mcpServer.close();
          });
          await mcpServer.connect(transport);
          await transport.handleRequest(req, res, parsedBody);
          return;
        }
        sendJson(res, 405, {
          jsonrpc: "2.0",
          error: { code: -32000, message: "Stateless MCP endpoint accepts POST requests." },
          id: null
        });
        return;
      }

      // 5. Status & SSE
      if (pathname === "/api/status" && req.method === "GET") {
        sendJson(res, 200, {
          ...swarm.getSwarmStatus(),
          orchestrator_cli: orchestrator.getCliState(),
          invite_code: inviteCode,
          reachable_url: reachableUrl,
          pin
        });
        return;
      }

      if (pathname === "/events" && req.method === "GET") {
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          Connection: "keep-alive"
        });
        sseClients.add(res);
        res.write(
          `event: snapshot\ndata: ${JSON.stringify({
            ...swarm.getSwarmStatus(),
            orchestrator_cli: orchestrator.getCliState()
          })}\n\n`
        );
        req.on("close", () => sseClients.delete(res));
        return;
      }

      // 6. Worker Log Streaming
      if (pathname === "/api/logs" && req.method === "POST") {
        const body = await readJsonBody<RunnerLogEntry>(req);
        const saved = swarm.appendRunnerLog({
          agent_id: String(body.agent_id || "worker"),
          slot: Number(body.slot || 0),
          job_id: String(body.job_id || "JOB"),
          stream: body.stream || "stdout",
          line: String(body.line || "")
        });
        sendJson(res, 200, { ok: true, entry: saved });
        return;
      }

      if (pathname === "/api/logs" && req.method === "GET") {
        const jobId = urlObj.searchParams.get("jobId") || undefined;
        const agentId = urlObj.searchParams.get("agentId") || undefined;
        const limit = Number(urlObj.searchParams.get("limit") || 200);
        sendJson(res, 200, { ok: true, logs: swarm.listRunnerLogs({ jobId, agentId, limit }) });
        return;
      }

      // Admin-only routes below
      if (!isAdmin(req, urlObj)) {
        sendJson(res, 403, { ok: false, error: "Host admin privileges required." });
        return;
      }

      if (pathname === "/api/pair/pending" && req.method === "GET") {
        sendJson(res, 200, { ok: true, pending: swarm.listPairings("PENDING") });
        return;
      }

      if (pathname.startsWith("/api/pair/") && pathname.endsWith("/approve") && req.method === "POST") {
        const id = pathname.slice("/api/pair/".length, -"/approve".length);
        const body = await readJsonBody<{ role?: string }>(req);
        const rec = swarm.approvePairingRequest(id, body.role);
        sendJson(res, 200, { ok: true, pairing: rec });
        return;
      }

      if (pathname.startsWith("/api/pair/") && pathname.endsWith("/reject") && req.method === "POST") {
        const id = pathname.slice("/api/pair/".length, -"/reject".length);
        const body = await readJsonBody<{ reason?: string }>(req);
        const rec = swarm.rejectPairingRequest(id, body.reason);
        sendJson(res, 200, { ok: true, pairing: rec });
        return;
      }

      if (pathname === "/api/pipeline" && req.method === "GET") {
        sendJson(res, 200, { ok: true, pipeline: swarm.getPipelineSession() });
        return;
      }

      if (pathname === "/api/pipeline" && req.method === "PUT") {
        const body = await readJsonBody<{
          session_name?: string;
          repo_url?: string;
          readme_content?: string;
          project_description?: string;
          config?: Partial<PipelineConfig>;
        }>(req);
        const updated = swarm.savePipelineSession(body);
        sendJson(res, 200, { ok: true, pipeline: updated });
        return;
      }

      if (pathname === "/api/tasks" && req.method === "POST") {
        const body = await readJsonBody<{
          title: string;
          description: string;
          owner_role?: string;
          scope_paths?: string[];
          priority?: TaskPriority;
          difficulty?: TaskDifficulty;
          recommended_app?: CodingAppId;
          recommended_model?: string;
          depends_on?: string[];
          acceptance_criteria?: string[];
        }>(req);
        const created = swarm.createTask({
          title: body.title,
          description: body.description,
          owner_role: body.owner_role || "worker",
          scope_paths: body.scope_paths && body.scope_paths.length > 0 ? body.scope_paths : ["**"],
          priority: body.priority || "MEDIUM",
          difficulty: body.difficulty,
          recommended_app: body.recommended_app,
          recommended_model: body.recommended_model,
          depends_on: body.depends_on,
          acceptance_criteria: body.acceptance_criteria || []
        });
        sendJson(res, 200, created);
        return;
      }

      if (pathname === "/api/dispatch" && req.method === "POST") {
        const body = await readJsonBody<{
          taskId?: string;
          targetAgentId?: string;
          model?: string;
          prompt?: string;
          role?: string;
          paths?: string[];
        }>(req);
        const out = body.taskId
          ? orchestrator.dispatchTask({
              taskId: body.taskId,
              targetAgentId: body.targetAgentId,
              model: body.model
            })
          : orchestrator.dispatchSignedJob({
              targetAgentId: body.targetAgentId,
              prompt: body.prompt || "",
              model: body.model,
              role: body.role,
              paths: body.paths
            });
        sendJson(res, 200, { ok: true, ...out });
        return;
      }

      if (pathname.startsWith("/api/tasks/") && pathname.endsWith("/redo") && req.method === "POST") {
        const taskId = pathname.slice("/api/tasks/".length, -"/redo".length);
        const body = await readJsonBody<{ feedback?: string; model?: string; targetAgentId?: string }>(req);
        swarm.releaseTask({
          agent_id: "orchestrator-host",
          task_id: taskId,
          reason: "Redo requested by Host",
          handoff_notes: body.feedback
        });
        const out = orchestrator.dispatchTask({
          taskId,
          targetAgentId: body.targetAgentId,
          model: body.model,
          redoFeedback: body.feedback || "Fix issues raised during review."
        });
        sendJson(res, 200, { ok: true, ...out });
        return;
      }

      if (pathname.startsWith("/api/tasks/") && pathname.endsWith("/kill") && req.method === "POST") {
        const taskId = pathname.slice("/api/tasks/".length, -"/kill".length);
        const body = await readJsonBody<{ reason?: string; affected_paths?: string[] }>(req);
        const out = swarm.killFeature({
          agent_id: "orchestrator-host",
          feature_or_task_id: taskId,
          reason: body.reason || "Killed from Host Mission Control",
          affected_paths: body.affected_paths || []
        });
        sendJson(res, 200, out);
        return;
      }

      if (pathname === "/api/judge/launch" && req.method === "POST") {
        const body = await readJsonBody<{
          prNumber: number;
          taskId?: string;
          judgeCount?: number;
          testCommand?: string;
        }>(req);
        const out = orchestrator.launchRemoteJudgePanel(body);
        sendJson(res, 200, { ok: true, ...out });
        return;
      }

      if (pathname === "/api/judge/runs" && req.method === "GET") {
        const prParam = urlObj.searchParams.get("prNumber");
        const runs = swarm.listJudgeRuns(prParam ? Number(prParam) : undefined);
        sendJson(res, 200, { ok: true, runs });
        return;
      }

      if (pathname.startsWith("/api/decisions/") && pathname.endsWith("/answer") && req.method === "POST") {
        const decisionId = pathname.slice("/api/decisions/".length, -"/answer".length);
        const body = await readJsonBody<{ compact_answer: string; responder_id?: string }>(req);
        const out = swarm.answerDecision({
          responder_id: body.responder_id || "orchestrator-host",
          decision_id: decisionId,
          compact_answer: body.compact_answer
        });
        sendJson(res, 200, out);
        return;
      }

      if (pathname === "/api/freeze" && req.method === "POST") {
        const body = await readJsonBody<{ is_frozen: boolean; announcement?: string }>(req);
        const out = swarm.setContestState({
          agent_id: "orchestrator-host",
          is_frozen: body.is_frozen,
          announcement: body.announcement
        });
        sendJson(res, 200, out);
        return;
      }

      if (pathname === "/api/facts" && req.method === "POST") {
        const body = await readJsonBody<{
          namespace: string;
          key: string;
          value: unknown;
          rationale: string;
          source_file?: string;
        }>(req);
        const out = swarm.setFact({
          agent_id: "orchestrator-host",
          namespace: body.namespace,
          key: body.key,
          value: body.value,
          rationale: body.rationale,
          source_file: body.source_file
        });
        sendJson(res, 200, out);
        return;
      }

      if (pathname === "/api/github/prs" && req.method === "GET") {
        const prs = await listOpenPullRequests(cfg.repoUrl);
        sendJson(res, 200, { ok: true, prs });
        return;
      }

      if (pathname === "/api/github/merge" && req.method === "POST") {
        const body = await readJsonBody<{
          pr_number: number;
          task_id?: string;
          merge_method?: "squash" | "merge";
          override_freeze?: boolean;
        }>(req);
        const out = await github.mergePr(swarm, {
          agent_id: "orchestrator-host",
          pr_number: body.pr_number,
          task_id: body.task_id || `PR-${body.pr_number}`,
          merge_method: body.merge_method,
          override_freeze: body.override_freeze
        });
        sendJson(res, 200, out);
        return;
      }

      if (pathname === "/api/orchestrator/status" && req.method === "GET") {
        sendJson(res, 200, { ok: true, orchestrator_cli: orchestrator.getCliState() });
        return;
      }

      if (pathname === "/api/orchestrator/prompt" && req.method === "GET") {
        const stored = swarm.getPipelineSession();
        const prompt = stored
          ? buildOrchestratorBootstrapPrompt({
              sessionName: stored.session_name,
              repoUrl: stored.repo_url,
              readmeContent: stored.readme_content,
              projectDescription: stored.project_description,
              pipeline: stored.config,
              hubUrl: reachableUrl,
              offlineMode: cfg.connectivityMode === "offline",
              enabledApps: cfg.enabledApps
            })
          : "You are the SwarmHub Lead Orchestrator. Call register_agent(role='orchestrator') and get_swarm_status().";
        sendJson(res, 200, { ok: true, prompt });
        return;
      }

      if (pathname === "/api/orchestrator/start" && req.method === "POST") {
        const body = await readJsonBody<{
          adapter: CliAdapterId;
          model?: string;
          customCommand?: string;
          extraPrompt?: string;
        }>(req);
        const cwd = cfg.localRepoPath || process.cwd();
        const st = orchestrator.startCli({
          adapter: body.adapter,
          model: body.model,
          customCommand: body.customCommand,
          cwd,
          hubUrl: reachableUrl,
          extraPrompt: body.extraPrompt,
          offlineMode: cfg.connectivityMode === "offline",
          enabledApps: cfg.enabledApps
        });
        sendJson(res, 200, { ok: true, orchestrator_cli: st });
        return;
      }

      if (pathname === "/api/orchestrator/stop" && req.method === "POST") {
        const st = orchestrator.stopCli();
        sendJson(res, 200, { ok: true, orchestrator_cli: st });
        return;
      }

      if (pathname === "/api/orchestrator/mcp-config" && req.method === "POST") {
        const body = await readJsonBody<{ ides?: ExternalIdeId[]; repoDir?: string }>(req);
        const written = configureClientMcpFiles({
          hubUrl: reachableUrl,
          token: adminToken,
          assignment: {
            laptop_id: sanitizeLaptopId("host"),
            agent_id: "orchestrator-host",
            role: "orchestrator",
            allowed_paths: ["**"]
          },
          coreEntryPath: cfg.coreEntryPath,
          repoDir: body.repoDir || cfg.localRepoPath || process.cwd(),
          ides: body.ides
        });
        sendJson(res, 200, { ok: true, written });
        return;
      }

      sendJson(res, 404, { ok: false, error: `Route '${pathname}' not found.` });
    } catch (err) {
      sendJson(res, 500, { ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  const listenHost = cfg.connectivityMode === "offline" ? "127.0.0.1" : cfg.host || "0.0.0.0";
  await new Promise<void>((resolve, reject) => {
    httpServer.once("error", reject);
    httpServer.listen(cfg.port, listenHost, () => resolve());
  });

  const addr = httpServer.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : cfg.port;
  const nets = detectNetworkInterfaces();
  const localUrl = `http://127.0.0.1:${actualPort}`;
  const defaultIp = cfg.connectivityMode === "tailscale" && nets.tailscale ? nets.tailscale : nets.preferred;
  reachableUrl = cfg.connectivityMode === "offline" ? localUrl : `http://${defaultIp}:${actualPort}`;
  inviteCode = encodeInviteCode({
    hubUrl: reachableUrl,
    pairingCode,
    sessionName: cfg.sessionName,
    repo: cfg.repoUrl,
    mode: cfg.connectivityMode
  });

  if (cfg.connectivityMode === "offline" && localGit) {
    localPool = new LocalSubagentPool({
      swarm,
      localGit,
      repoDir: localGit.repoPath,
      hubUrl: localUrl,
      authToken: adminToken,
      coreEntryPath: cfg.coreEntryPath,
      enabledApps: cfg.enabledApps || ["antigravity", "kiro-crew", "codex", "claude-code"],
      enabledClis: cfg.enabledClis,
      reserveRamMb: cfg.pipeline.reserveRamMb,
      slotRamMb: cfg.pipeline.slotRamMb,
      maxSubagents: cfg.maxSubagents ?? "auto",
      testCommand: cfg.pipeline.testCommand
    });
    localPool.on("change", () => {
      pushSnapshot();
    });
    localPool.on("log", (logEntry) => pushSseEvent("log", logEntry));
  }

  return {
    httpServer,
    db,
    swarm,
    github,
    orchestrator,
    localGit,
    localPool,
    port: actualPort,
    localUrl,
    get reachableUrl() {
      return reachableUrl;
    },
    adminToken,
    pairingCode,
    pin,
    get inviteCode() {
      return inviteCode;
    },
    setReachableUrl(url: string) {
      reachableUrl = url.replace(/\/+$/, "");
      inviteCode = encodeInviteCode({
        hubUrl: reachableUrl,
        pairingCode,
        sessionName: cfg.sessionName,
        repo: cfg.repoUrl,
        mode: cfg.connectivityMode
      });
    },
    async close() {
      clearInterval(sseKeepAlive);
      if (broadcastTimer) clearTimeout(broadcastTimer);
      for (const res of sseClients) {
        try {
          res.end();
        } catch {
          // ignore
        }
      }
      sseClients.clear();
      orchestrator.stopCli();
      localPool?.stopAll();
      github.stopPolling();
      swarm.stopSweeper();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
      db.close();
    }
  };
}
