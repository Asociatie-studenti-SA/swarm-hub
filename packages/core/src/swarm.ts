import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import { DEFAULT_ROLE_SLOTS, sanitizeLaptopId, type RoleAssignment } from "./autoconfig.js";
import { SwarmDatabase } from "./db.js";
import { generateSecret } from "./pairing.js";
import { globsOverlap, isCoveredByAllowedPaths, normalizePaths, normalizePosixPath } from "./paths.js";
import { createDefaultPipeline, normalizePipelineConfig } from "./pipeline.js";
import type {
  AgentRecord,
  AgentStatus,
  CodingAppId,
  ContestStateRecord,
  DecisionQuestion,
  DecisionRecord,
  FactRecord,
  JudgeDeduction,
  JudgeRunRecord,
  KilledFeatureRecord,
  LockRecord,
  MessagePriority,
  MessageRecord,
  PairingRequestRecord,
  PipelineConfig,
  RunnerLogEntry,
  StoredPipelineSession,
  SwarmStatusSnapshot,
  TaskDifficulty,
  TaskPriority,
  TaskRecord,
  TaskStatus,
  ValidateChangesResult,
  ValidationIssue,
  VerificationProof
} from "./types.js";

export interface SwarmEngineOptions {
  agentTtlSeconds?: number;
  defaultLockTtlSeconds?: number;
  minFreeRamMb?: number;
}

function shortId(prefix: string): string {
  return `${prefix}-${crypto.randomBytes(4).toString("hex")}`;
}

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function parseCompactAnswer(compactAnswer: string): Record<string, string> {
  const trimmed = compactAnswer.trim();
  if (!trimmed) return {};

  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(parsed)) {
        out[String(k).trim()] = typeof v === "string" ? v : JSON.stringify(v);
      }
      return out;
    } catch {
      // Fall through
    }
  }

  const parts = trimmed
    .split(/\s*(?:\/|;|\n)\s*/)
    .map((p) => p.trim())
    .filter(Boolean);

  const result: Record<string, string> = {};
  for (const part of parts) {
    const match = part.match(/^#?(\d+)\s*(?:[:=.)-]|\s)\s*(.+)$/);
    if (match) {
      result[match[1]] = match[2].trim();
    }
  }

  if (Object.keys(result).length === 0) {
    result["raw"] = trimmed;
  }
  return result;
}

const PRIORITY_ORDER: Record<MessagePriority, number> = {
  KILL_SIGNAL: 0,
  FREEZE: 1,
  ACTION_REQUIRED: 2,
  INFO: 3
};

export class SwarmEngine extends EventEmitter {
  public readonly db: SwarmDatabase;
  public readonly agentTtlMs: number;
  public readonly defaultLockTtlMs: number;
  public readonly minFreeRamMb: number;
  private sweeperTimer: NodeJS.Timeout | null = null;

  constructor(db: SwarmDatabase, opts: SwarmEngineOptions = {}) {
    super();
    this.db = db;
    this.agentTtlMs = (opts.agentTtlSeconds ?? 180) * 1000;
    this.defaultLockTtlMs = (opts.defaultLockTtlSeconds ?? 300) * 1000;
    this.minFreeRamMb = opts.minFreeRamMb ?? 1536;
  }

  private emitChange(eventType: string, payload?: unknown): void {
    this.emit("change", { type: eventType, at: Date.now(), payload });
  }

  public startSweeper(intervalSeconds = 15): void {
    if (this.sweeperTimer) return;
    this.sweeperTimer = setInterval(() => {
      try {
        this.sweepStale();
      } catch {
        // Keep alive
      }
    }, Math.max(1, intervalSeconds) * 1000);
    this.sweeperTimer.unref();
  }

  public stopSweeper(): void {
    if (this.sweeperTimer) {
      clearInterval(this.sweeperTimer);
      this.sweeperTimer = null;
    }
  }

  // ---- Row Mappers ----

  private mapAgent(row: Record<string, unknown>): AgentRecord {
    return {
      agent_id: String(row.agent_id),
      laptop_id: String(row.laptop_id),
      role: String(row.role),
      allowed_paths: parseJson<string[]>(String(row.allowed_paths), []),
      capabilities: parseJson<string[]>(String(row.capabilities), []),
      max_concurrent_tasks: Number(row.max_concurrent_tasks),
      status: String(row.status) as AgentStatus,
      current_task_id: row.current_task_id ? String(row.current_task_id) : null,
      free_ram_mb: row.free_ram_mb !== null && row.free_ram_mb !== undefined ? Number(row.free_ram_mb) : null,
      active_subagents: Number(row.active_subagents ?? 0),
      last_heartbeat_at: Number(row.last_heartbeat_at),
      registered_at: Number(row.registered_at)
    };
  }

  private mapTask(row: Record<string, unknown>): TaskRecord {
    return {
      task_id: String(row.task_id),
      title: String(row.title),
      description: String(row.description),
      owner_role: String(row.owner_role),
      scope_paths: parseJson<string[]>(String(row.scope_paths), []),
      priority: String(row.priority) as TaskPriority,
      difficulty: (row.difficulty ? String(row.difficulty) : "MEDIUM") as TaskDifficulty,
      recommended_app: row.recommended_app ? (String(row.recommended_app) as CodingAppId) : null,
      recommended_model: row.recommended_model ? String(row.recommended_model) : null,
      status: String(row.status) as TaskStatus,
      depends_on: parseJson<string[]>(String(row.depends_on), []),
      acceptance_criteria: parseJson<string[]>(String(row.acceptance_criteria), []),
      claimed_by: row.claimed_by ? String(row.claimed_by) : null,
      claimed_at: row.claimed_at ? Number(row.claimed_at) : null,
      branch_name: row.branch_name ? String(row.branch_name) : null,
      pr_number: row.pr_number !== null && row.pr_number !== undefined ? Number(row.pr_number) : null,
      pr_url: row.pr_url ? String(row.pr_url) : null,
      base_commit_sha: row.base_commit_sha ? String(row.base_commit_sha) : null,
      verification_proof: parseJson<VerificationProof | null>(
        row.verification_proof ? String(row.verification_proof) : null,
        null
      ),
      facts_version_checked:
        row.facts_version_checked !== null && row.facts_version_checked !== undefined
          ? Number(row.facts_version_checked)
          : null,
      handoff_notes: row.handoff_notes ? String(row.handoff_notes) : null,
      kill_reason: row.kill_reason ? String(row.kill_reason) : null,
      created_at: Number(row.created_at),
      updated_at: Number(row.updated_at)
    };
  }

  private mapLock(row: Record<string, unknown>): LockRecord {
    return {
      lock_id: String(row.lock_id),
      agent_id: String(row.agent_id),
      laptop_id: String(row.laptop_id),
      task_id: row.task_id ? String(row.task_id) : null,
      path_pattern: String(row.path_pattern),
      reason: String(row.reason),
      acquired_at: Number(row.acquired_at),
      expires_at: Number(row.expires_at)
    };
  }

  private mapDecision(row: Record<string, unknown>): DecisionRecord {
    return {
      decision_id: String(row.decision_id),
      from_agent_id: String(row.from_agent_id),
      target: String(row.target),
      questions: parseJson<DecisionQuestion[]>(String(row.questions), []),
      blocking_task_id: row.blocking_task_id ? String(row.blocking_task_id) : null,
      status: String(row.status) as "OPEN" | "ANSWERED",
      responder_id: row.responder_id ? String(row.responder_id) : null,
      compact_answer: row.compact_answer ? String(row.compact_answer) : null,
      parsed_answers: parseJson<Record<string, string> | null>(
        row.parsed_answers ? String(row.parsed_answers) : null,
        null
      ),
      created_at: Number(row.created_at),
      answered_at: row.answered_at ? Number(row.answered_at) : null
    };
  }

  private mapFact(row: Record<string, unknown>): FactRecord {
    return {
      namespace: String(row.namespace),
      key: String(row.key),
      value: parseJson<unknown>(String(row.value), null),
      source_file: row.source_file ? String(row.source_file) : null,
      rationale: String(row.rationale),
      updated_by: String(row.updated_by),
      version: Number(row.version),
      updated_at: Number(row.updated_at)
    };
  }

  private mapKilled(row: Record<string, unknown>): KilledFeatureRecord {
    return {
      id: String(row.id),
      feature_or_task_id: String(row.feature_or_task_id),
      killed_by: String(row.killed_by),
      reason: String(row.reason),
      affected_paths: parseJson<string[]>(String(row.affected_paths), []),
      killed_at: Number(row.killed_at)
    };
  }

  private mapPairing(row: Record<string, unknown>): PairingRequestRecord {
    return {
      request_id: String(row.request_id),
      laptop_id: String(row.laptop_id),
      hostname: String(row.hostname),
      os: String(row.os),
      cpus: Number(row.cpus),
      total_ram_mb: Number(row.total_ram_mb),
      free_ram_mb: Number(row.free_ram_mb),
      detected_clis: parseJson<string[]>(String(row.detected_clis), []),
      github_login: row.github_login ? String(row.github_login) : null,
      preferred_role: row.preferred_role ? String(row.preferred_role) : null,
      status: String(row.status) as "PENDING" | "APPROVED" | "REJECTED",
      worker_token: row.worker_token ? String(row.worker_token) : null,
      hmac_secret: row.hmac_secret ? String(row.hmac_secret) : null,
      assigned_agent_id: row.assigned_agent_id ? String(row.assigned_agent_id) : null,
      assigned_role: row.assigned_role ? String(row.assigned_role) : null,
      allowed_paths: parseJson<string[]>(String(row.allowed_paths || '["**"]'), ["**"]),
      rejection_reason: row.rejection_reason ? String(row.rejection_reason) : null,
      created_at: Number(row.created_at),
      decided_at: row.decided_at ? Number(row.decided_at) : null
    };
  }

  private mapJudgeRun(row: Record<string, unknown>): JudgeRunRecord {
    return {
      run_id: String(row.run_id),
      round: String(row.round),
      pr_number: Number(row.pr_number),
      task_id: row.task_id ? String(row.task_id) : null,
      label: String(row.label),
      agent_id: String(row.agent_id),
      model: String(row.model),
      score: row.score !== null && row.score !== undefined ? Number(row.score) : null,
      passed: row.passed !== null && row.passed !== undefined ? Number(row.passed) === 1 : null,
      summary: String(row.summary || ""),
      deductions: parseJson<JudgeDeduction[]>(String(row.deductions_json || "[]"), []),
      status: String(row.status) as JudgeRunRecord["status"],
      created_at: Number(row.created_at),
      completed_at: row.completed_at ? Number(row.completed_at) : null
    };
  }

  // ---- Contest State & Pipeline ----

  public getContestState(): ContestStateRecord {
    const row = this.db.db.prepare("SELECT * FROM contest_state WHERE id = 1").get() as Record<string, unknown>;
    return {
      phase: String(row.phase),
      merge_freeze_at: row.merge_freeze_at ? String(row.merge_freeze_at) : null,
      is_frozen: Number(row.is_frozen) === 1,
      auto_merge_enabled: Number(row.auto_merge_enabled) === 1,
      latest_main_sha: String(row.latest_main_sha || ""),
      latest_main_summary: String(row.latest_main_summary || ""),
      latest_main_changed_paths: parseJson<string[]>(String(row.latest_main_changed_paths || "[]"), []),
      facts_version: Number(row.facts_version || 0),
      announcement: String(row.announcement || ""),
      orchestrator_id: String(row.orchestrator_id || ""),
      orchestrator_lease_until: Number(row.orchestrator_lease_until || 0),
      updated_at: Number(row.updated_at)
    };
  }

  public getPipelineSession(): StoredPipelineSession | null {
    const row = this.db.db.prepare("SELECT * FROM pipeline_config WHERE id = 1").get() as
      | Record<string, unknown>
      | undefined;
    if (!row) return null;
    const rawCfg = parseJson<Partial<PipelineConfig>>(String(row.config_json), {});
    return {
      session_name: String(row.session_name),
      repo_url: String(row.repo_url),
      repo_owner: String(row.repo_owner),
      repo_name: String(row.repo_name),
      local_repo_path: String(row.local_repo_path),
      readme_content: String(row.readme_content),
      project_description: String(row.project_description),
      config: normalizePipelineConfig(rawCfg),
      updated_at: Number(row.updated_at)
    };
  }

  public savePipelineSession(input: {
    session_name?: string;
    repo_url?: string;
    repo_owner?: string;
    repo_name?: string;
    local_repo_path?: string;
    readme_content?: string;
    project_description?: string;
    config?: Partial<PipelineConfig>;
  }): StoredPipelineSession {
    const now = Date.now();
    const saved = this.db.immediate(() => {
      const prev = this.getPipelineSession();
      const session_name = input.session_name ?? prev?.session_name ?? "SwarmHub Session";
      const repo_url = input.repo_url ?? prev?.repo_url ?? "";
      const repo_owner = input.repo_owner ?? prev?.repo_owner ?? "";
      const repo_name = input.repo_name ?? prev?.repo_name ?? "";
      const local_repo_path = input.local_repo_path ?? prev?.local_repo_path ?? "";
      const readme_content = input.readme_content ?? prev?.readme_content ?? "";
      const project_description = input.project_description ?? prev?.project_description ?? "";
      const config = input.config
        ? normalizePipelineConfig(input.config)
        : prev?.config ?? createDefaultPipeline("full-swarm");

      this.db.db
        .prepare(
          `INSERT INTO pipeline_config (
            id, session_name, repo_url, repo_owner, repo_name, local_repo_path,
            readme_content, project_description, config_json, updated_at
          ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            session_name = excluded.session_name,
            repo_url = excluded.repo_url,
            repo_owner = excluded.repo_owner,
            repo_name = excluded.repo_name,
            local_repo_path = excluded.local_repo_path,
            readme_content = excluded.readme_content,
            project_description = excluded.project_description,
            config_json = excluded.config_json,
            updated_at = excluded.updated_at`
        )
        .run(
          session_name,
          repo_url,
          repo_owner,
          repo_name,
          local_repo_path,
          readme_content,
          project_description,
          JSON.stringify(config),
          now
        );

      this.db.db
        .prepare(`UPDATE contest_state SET auto_merge_enabled = ?, updated_at = ? WHERE id = 1`)
        .run(config.autoMerge ? 1 : 0, now);

      return this.getPipelineSession()!;
    });

    this.emitChange("pipeline_updated", saved);
    return saved;
  }

  private renewOrchestratorLeaseInternal(agentId: string, now: number, force = false): {
    tookOverFrom: string | null;
    leaseGranted: boolean;
  } {
    const prev = this.getContestState();
    const expired = prev.orchestrator_lease_until <= now || !prev.orchestrator_id;
    const sameHolder = prev.orchestrator_id === agentId;
    if (!force && !expired && !sameHolder) {
      return { tookOverFrom: null, leaseGranted: false };
    }
    const newLeaseUntil = now + this.agentTtlMs;
    this.db.db
      .prepare(`UPDATE contest_state SET orchestrator_id = ?, orchestrator_lease_until = ?, updated_at = ? WHERE id = 1`)
      .run(agentId, newLeaseUntil, now);
    const tookOverFrom = prev.orchestrator_id && !sameHolder ? prev.orchestrator_id : null;
    return { tookOverFrom, leaseGranted: true };
  }

  private getAgentRaw(agentId: string): AgentRecord | null {
    const row = this.db.db.prepare("SELECT * FROM agents WHERE agent_id = ?").get(agentId) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapAgent(row) : null;
  }

  public getTask(taskId: string): TaskRecord | null {
    const row = this.db.db.prepare("SELECT * FROM tasks WHERE task_id = ?").get(taskId) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapTask(row) : null;
  }

  private insertMessageInternal(input: {
    from_agent_id: string;
    to: string;
    priority: MessagePriority;
    subject: string;
    body: string;
    now?: number;
  }): MessageRecord {
    const now = input.now ?? Date.now();
    const message_id = shortId("MSG");
    this.db.db
      .prepare(
        `INSERT INTO messages (message_id, from_agent_id, target, priority, subject, body, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(message_id, input.from_agent_id, input.to, input.priority, input.subject, input.body, now);
    return {
      message_id,
      from_agent_id: input.from_agent_id,
      target: input.to,
      priority: input.priority,
      subject: input.subject,
      body: input.body,
      created_at: now
    };
  }

  // ---- Pairing & Per-Worker Credentials ----

  public createPairingRequest(input: {
    laptop_id: string;
    hostname: string;
    os: string;
    cpus: number;
    total_ram_mb: number;
    free_ram_mb: number;
    detected_clis: string[];
    github_login?: string | null;
    preferred_role?: string | null;
    autoApprove?: boolean;
  }): PairingRequestRecord {
    const now = Date.now();
    const laptopId = sanitizeLaptopId(input.laptop_id || input.hostname);
    const request_id = shortId("PAIR");

    const record = this.db.immediate(() => {
      this.db.db
        .prepare(
          `INSERT INTO pairing_requests (
            request_id, laptop_id, hostname, os, cpus, total_ram_mb, free_ram_mb,
            detected_clis, github_login, preferred_role, status, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?)`
        )
        .run(
          request_id,
          laptopId,
          input.hostname,
          input.os,
          input.cpus,
          input.total_ram_mb,
          input.free_ram_mb,
          JSON.stringify(input.detected_clis),
          input.github_login ?? null,
          input.preferred_role ?? null,
          now
        );

      if (input.autoApprove) {
        return this.approvePairingInternal(request_id, input.preferred_role ?? undefined);
      }

      const row = this.db.db.prepare("SELECT * FROM pairing_requests WHERE request_id = ?").get(request_id) as Record<
        string,
        unknown
      >;
      return this.mapPairing(row);
    });

    this.emit("pairing_request", record);
    this.emitChange("pairing_request", { request_id, status: record.status, laptop_id: laptopId });
    return record;
  }

  private approvePairingInternal(requestId: string, overrideRole?: string): PairingRequestRecord {
    const now = Date.now();
    const row = this.db.db.prepare("SELECT * FROM pairing_requests WHERE request_id = ?").get(requestId) as
      | Record<string, unknown>
      | undefined;
    if (!row) {
      throw new Error(`Pairing request '${requestId}' not found.`);
    }
    const existing = this.mapPairing(row);
    if (existing.status === "APPROVED" && existing.worker_token && existing.hmac_secret) {
      return existing;
    }

    const assigned = this.autoAssignRole({
      laptop_id: existing.laptop_id,
      preferred_role: overrideRole || existing.preferred_role || undefined,
      force_full_scope: true
    });
    const workerToken = generateSecret("swk", 24);
    const hmacSecret = generateSecret("shmac", 32);

    this.db.db
      .prepare(
        `UPDATE pairing_requests
         SET status = 'APPROVED',
             worker_token = ?,
             hmac_secret = ?,
             assigned_agent_id = ?,
             assigned_role = ?,
             allowed_paths = ?,
             decided_at = ?
         WHERE request_id = ?`
      )
      .run(
        workerToken,
        hmacSecret,
        assigned.agent_id,
        assigned.role,
        JSON.stringify(assigned.allowed_paths),
        now,
        requestId
      );

    const updated = this.db.db.prepare("SELECT * FROM pairing_requests WHERE request_id = ?").get(requestId) as Record<
      string,
      unknown
    >;
    return this.mapPairing(updated);
  }

  public approvePairingRequest(requestId: string, overrideRole?: string): PairingRequestRecord {
    const rec = this.db.immediate(() => this.approvePairingInternal(requestId, overrideRole));
    this.emitChange("pairing_approved", { request_id: requestId, agent_id: rec.assigned_agent_id });
    return rec;
  }

  public rejectPairingRequest(requestId: string, reason = "Rejected by host"): PairingRequestRecord {
    const now = Date.now();
    const rec = this.db.immediate(() => {
      const row = this.db.db.prepare("SELECT * FROM pairing_requests WHERE request_id = ?").get(requestId) as
        | Record<string, unknown>
        | undefined;
      if (!row) throw new Error(`Pairing request '${requestId}' not found.`);
      this.db.db
        .prepare(
          `UPDATE pairing_requests SET status = 'REJECTED', rejection_reason = ?, decided_at = ? WHERE request_id = ?`
        )
        .run(reason, now, requestId);
      const updated = this.db.db.prepare("SELECT * FROM pairing_requests WHERE request_id = ?").get(requestId) as Record<
        string,
        unknown
      >;
      return this.mapPairing(updated);
    });
    this.emitChange("pairing_rejected", { request_id: requestId });
    return rec;
  }

  public getPairingRequest(requestId: string): PairingRequestRecord | null {
    const row = this.db.db.prepare("SELECT * FROM pairing_requests WHERE request_id = ?").get(requestId) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapPairing(row) : null;
  }

  public listPairings(status?: "PENDING" | "APPROVED" | "REJECTED"): PairingRequestRecord[] {
    const rows = (
      status
        ? this.db.db
            .prepare("SELECT * FROM pairing_requests WHERE status = ? ORDER BY created_at DESC")
            .all(status)
        : this.db.db.prepare("SELECT * FROM pairing_requests ORDER BY created_at DESC").all()
    ) as Record<string, unknown>[];
    return rows.map((r) => this.mapPairing(r));
  }

  public findApprovedWorkerByToken(token: string): PairingRequestRecord | null {
    if (!token) return null;
    const row = this.db.db
      .prepare("SELECT * FROM pairing_requests WHERE status = 'APPROVED' AND worker_token = ? LIMIT 1")
      .get(token) as Record<string, unknown> | undefined;
    return row ? this.mapPairing(row) : null;
  }

  public getWorkerHmacSecret(agentId: string): string | null {
    const row = this.db.db
      .prepare(
        `SELECT hmac_secret FROM pairing_requests
         WHERE status = 'APPROVED' AND (assigned_agent_id = ? OR ? LIKE assigned_agent_id || '--s%')
         ORDER BY decided_at DESC LIMIT 1`
      )
      .get(agentId, agentId) as { hmac_secret?: string } | undefined;
    return row?.hmac_secret || null;
  }

  // ---- Judge Runs & Runner Logs ----

  public createJudgeRun(input: {
    round: string;
    pr_number: number;
    task_id?: string | null;
    label: string;
    agent_id: string;
    model?: string;
  }): JudgeRunRecord {
    const now = Date.now();
    const run_id = shortId("JDG");
    const rec = this.db.immediate(() => {
      this.db.db
        .prepare(
          `INSERT INTO judge_runs (run_id, round, pr_number, task_id, label, agent_id, model, status, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'QUEUED', ?)`
        )
        .run(
          run_id,
          input.round,
          input.pr_number,
          input.task_id ?? null,
          input.label,
          input.agent_id,
          input.model || "default",
          now
        );
      const row = this.db.db.prepare("SELECT * FROM judge_runs WHERE run_id = ?").get(run_id) as Record<
        string,
        unknown
      >;
      return this.mapJudgeRun(row);
    });
    this.emit("judge_update", rec);
    this.emitChange("judge_created", rec);
    return rec;
  }

  public completeJudgeRun(input: {
    run_id: string;
    score: number | null;
    passed: boolean;
    summary: string;
    deductions?: JudgeDeduction[];
    status?: "COMPLETED" | "FAILED";
  }): JudgeRunRecord | null {
    const now = Date.now();
    const rec = this.db.immediate(() => {
      const row = this.db.db.prepare("SELECT * FROM judge_runs WHERE run_id = ?").get(input.run_id) as
        | Record<string, unknown>
        | undefined;
      if (!row) return null;
      this.db.db
        .prepare(
          `UPDATE judge_runs
           SET score = ?, passed = ?, summary = ?, deductions_json = ?, status = ?, completed_at = ?
           WHERE run_id = ?`
        )
        .run(
          input.score ?? null,
          input.passed ? 1 : 0,
          input.summary,
          JSON.stringify(input.deductions ?? []),
          input.status || "COMPLETED",
          now,
          input.run_id
        );
      const updated = this.db.db.prepare("SELECT * FROM judge_runs WHERE run_id = ?").get(input.run_id) as Record<
        string,
        unknown
      >;
      return this.mapJudgeRun(updated);
    });
    if (rec) {
      this.emit("judge_update", rec);
      this.emitChange("judge_completed", rec);
    }
    return rec;
  }

  public listJudgeRuns(prNumber?: number): JudgeRunRecord[] {
    const rows = (
      prNumber !== undefined
        ? this.db.db
            .prepare("SELECT * FROM judge_runs WHERE pr_number = ? ORDER BY created_at DESC")
            .all(prNumber)
        : this.db.db.prepare("SELECT * FROM judge_runs ORDER BY created_at DESC LIMIT 100").all()
    ) as Record<string, unknown>[];
    return rows.map((r) => this.mapJudgeRun(r));
  }

  public appendRunnerLog(entry: Omit<RunnerLogEntry, "id" | "created_at"> & { created_at?: number }): RunnerLogEntry {
    const created_at = entry.created_at ?? Date.now();
    const full = this.db.immediate(() => {
      const res = this.db.db
        .prepare(
          `INSERT INTO runner_logs (agent_id, slot, job_id, stream, line, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`
        )
        .run(entry.agent_id, entry.slot, entry.job_id, entry.stream, entry.line, created_at);

      // Ring buffer cap at 2000 rows
      const countRow = this.db.db.prepare("SELECT COUNT(*) AS cnt FROM runner_logs").get() as { cnt: number };
      if (countRow.cnt > 2200) {
        this.db.db.exec(
          `DELETE FROM runner_logs WHERE id NOT IN (SELECT id FROM runner_logs ORDER BY id DESC LIMIT 2000)`
        );
      }

      return {
        id: Number(res.lastInsertRowid),
        agent_id: entry.agent_id,
        slot: entry.slot,
        job_id: entry.job_id,
        stream: entry.stream,
        line: entry.line,
        created_at
      };
    });
    this.emit("log", full);
    return full;
  }

  public listRunnerLogs(opts: { jobId?: string; agentId?: string; limit?: number } = {}): RunnerLogEntry[] {
    const limit = Math.max(1, Math.min(500, opts.limit ?? 200));
    const clauses: string[] = [];
    const params: (string | number)[] = [];
    if (opts.jobId) {
      clauses.push("job_id = ?");
      params.push(opts.jobId);
    }
    if (opts.agentId) {
      clauses.push("agent_id = ?");
      params.push(opts.agentId);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db.db
      .prepare(`SELECT * FROM runner_logs ${where} ORDER BY id DESC LIMIT ?`)
      .all(...params, limit) as Record<string, unknown>[];
    return rows
      .map((r) => ({
        id: Number(r.id),
        agent_id: String(r.agent_id),
        slot: Number(r.slot),
        job_id: String(r.job_id),
        stream: String(r.stream) as RunnerLogEntry["stream"],
        line: String(r.line),
        created_at: Number(r.created_at)
      }))
      .reverse();
  }

  // ---- 1. Agent Lifecycle & Resource Awareness ----

  public registerAgent(input: {
    agent_id: string;
    laptop_id: string;
    role: string;
    allowed_paths: string[];
    capabilities: string[];
    max_concurrent_tasks: number;
  }) {
    const now = Date.now();
    const normalizedPaths = normalizePaths(input.allowed_paths);
    const result = this.db.immediate(() => {
      this.db.db
        .prepare(
          `INSERT INTO agents (
            agent_id, laptop_id, role, allowed_paths, capabilities,
            max_concurrent_tasks, status, last_heartbeat_at, registered_at
          ) VALUES (?, ?, ?, ?, ?, ?, 'ONLINE', ?, ?)
          ON CONFLICT(agent_id) DO UPDATE SET
            laptop_id = excluded.laptop_id,
            role = excluded.role,
            allowed_paths = excluded.allowed_paths,
            capabilities = excluded.capabilities,
            max_concurrent_tasks = excluded.max_concurrent_tasks,
            status = 'ONLINE',
            last_heartbeat_at = excluded.last_heartbeat_at`
        )
        .run(
          input.agent_id,
          input.laptop_id,
          input.role,
          JSON.stringify(normalizedPaths),
          JSON.stringify(input.capabilities),
          input.max_concurrent_tasks,
          now,
          now
        );

      if (input.role === "orchestrator") {
        this.renewOrchestratorLeaseInternal(input.agent_id, now, false);
      }

      const agent = this.getAgentRaw(input.agent_id)!;
      const contest_state = this.getContestState();
      const unread_alerts = this.queryInboxInternal(input.agent_id, true, false).filter(
        (m) => m.priority === "KILL_SIGNAL" || m.priority === "FREEZE" || m.priority === "ACTION_REQUIRED"
      );
      return {
        ok: true,
        agent,
        contest_state,
        facts_version: contest_state.facts_version,
        unread_high_priority_alerts: unread_alerts
      };
    });

    this.emitChange("agent_registered", { agent_id: input.agent_id, role: input.role });
    return result;
  }

  public heartbeat(input: {
    agent_id: string;
    status: AgentStatus;
    current_task_id?: string;
    free_ram_mb?: number;
    active_subagents?: number;
  }) {
    const now = Date.now();
    const result = this.db.immediate(() => {
      const existing = this.getAgentRaw(input.agent_id);
      if (!existing) {
        return {
          ok: false,
          error: `Agent '${input.agent_id}' is not registered. Call register_agent first.`
        };
      }

      this.db.db
        .prepare(
          `UPDATE agents
           SET status = ?,
               current_task_id = COALESCE(?, current_task_id),
               free_ram_mb = COALESCE(?, free_ram_mb),
               active_subagents = COALESCE(?, active_subagents),
               last_heartbeat_at = ?
           WHERE agent_id = ?`
        )
        .run(
          input.status,
          input.current_task_id ?? null,
          input.free_ram_mb ?? null,
          input.active_subagents ?? null,
          now,
          input.agent_id
        );

      const newExpiry = now + this.defaultLockTtlMs;
      const renewed = this.db.db
        .prepare(`UPDATE locks SET expires_at = ? WHERE agent_id = ? AND expires_at > ?`)
        .run(newExpiry, input.agent_id, now);

      if (existing.role === "orchestrator") {
        this.renewOrchestratorLeaseInternal(input.agent_id, now, false);
      }

      const lowRamWarning =
        input.free_ram_mb !== undefined && input.free_ram_mb < this.minFreeRamMb
          ? `LOW_RAM (${input.free_ram_mb} MB free < ${this.minFreeRamMb} MB reserve): hold new parallel slots on ${existing.laptop_id}.`
          : null;

      return {
        ok: true,
        agent_id: input.agent_id,
        status: input.status,
        renewed_locks: Number(renewed.changes),
        ram_warning: lowRamWarning,
        contest_state: this.getContestState()
      };
    });

    this.emitChange("heartbeat", { agent_id: input.agent_id });
    return result;
  }

  public sweepStale(now = Date.now()): {
    expired_locks_removed: number;
    stale_agents: string[];
    reopened_tasks: string[];
  } {
    const cutoff = now - this.agentTtlMs;
    const outcome = this.db.immediate(() => {
      const expired = this.db.db.prepare("DELETE FROM locks WHERE expires_at <= ?").run(now);

      const staleRows = this.db.db
        .prepare(
          `SELECT agent_id, laptop_id, role FROM agents
           WHERE status IN ('ONLINE', 'BUSY', 'IDLE') AND last_heartbeat_at < ?`
        )
        .all(cutoff) as Array<{ agent_id: string; laptop_id: string; role: string }>;

      const staleAgents: string[] = [];
      const reopenedTasks: string[] = [];

      for (const a of staleRows) {
        staleAgents.push(a.agent_id);
        this.db.db
          .prepare(`UPDATE agents SET status = 'STALE', current_task_id = NULL WHERE agent_id = ?`)
          .run(a.agent_id);
        this.db.db.prepare(`DELETE FROM locks WHERE agent_id = ?`).run(a.agent_id);

        const heldTasks = this.db.db
          .prepare(`SELECT task_id FROM tasks WHERE claimed_by = ? AND status = 'CLAIMED'`)
          .all(a.agent_id) as Array<{ task_id: string }>;

        for (const t of heldTasks) {
          reopenedTasks.push(t.task_id);
          this.db.db
            .prepare(
              `UPDATE tasks
               SET status = 'OPEN',
                   claimed_by = NULL,
                   claimed_at = NULL,
                   handoff_notes = COALESCE(handoff_notes || ' | ', '') || ?,
                   updated_at = ?
               WHERE task_id = ?`
            )
            .run(`Auto-reopened after ${a.agent_id} missed heartbeat TTL`, now, t.task_id);
        }
      }

      if (staleAgents.length > 0) {
        this.insertMessageInternal({
          from_agent_id: "swarm-sweeper",
          to: "ALL",
          priority: "INFO",
          subject: `Stale agents swept: ${staleAgents.join(", ")}`,
          body: `Released locks and reopened tasks [${reopenedTasks.join(", ") || "none"}] after heartbeat TTL expiry.`,
          now
        });
      }

      return {
        expired_locks_removed: Number(expired.changes),
        stale_agents: staleAgents,
        reopened_tasks: reopenedTasks
      };
    });

    if (
      outcome.expired_locks_removed > 0 ||
      outcome.stale_agents.length > 0 ||
      outcome.reopened_tasks.length > 0
    ) {
      this.emitChange("sweep", outcome);
    }
    return outcome;
  }

  public getSwarmStatus(): SwarmStatusSnapshot {
    this.sweepStale();
    const now = Date.now();
    const agents = (
      this.db.db.prepare("SELECT * FROM agents ORDER BY laptop_id, agent_id").all() as Record<string, unknown>[]
    ).map((r) => this.mapAgent(r));

    const tasks = (
      this.db.db.prepare("SELECT * FROM tasks ORDER BY updated_at DESC").all() as Record<string, unknown>[]
    ).map((r) => this.mapTask(r));

    const locks = (
      this.db.db
        .prepare("SELECT * FROM locks WHERE expires_at > ? ORDER BY acquired_at DESC")
        .all(now) as Record<string, unknown>[]
    ).map((r) => this.mapLock(r));

    const openDecisions = (
      this.db.db
        .prepare("SELECT * FROM decisions WHERE status = 'OPEN' ORDER BY created_at DESC")
        .all() as Record<string, unknown>[]
    ).map((r) => this.mapDecision(r));

    const killedFeatures = (
      this.db.db
        .prepare("SELECT * FROM killed_features ORDER BY killed_at DESC LIMIT 20")
        .all() as Record<string, unknown>[]
    ).map((r) => this.mapKilled(r));

    const allPairings = this.listPairings();
    const pending_pairings = allPairings.filter((p) => p.status === "PENDING");
    const approved_workers = allPairings.filter((p) => p.status === "APPROVED");

    const pairingByLaptop = new Map<string, PairingRequestRecord>();
    for (const p of approved_workers) {
      if (!pairingByLaptop.has(p.laptop_id)) {
        pairingByLaptop.set(p.laptop_id, p);
      }
    }

    const laptops: Record<string, SwarmStatusSnapshot["laptops"][number]> = {};
    for (const a of agents) {
      const pairing = pairingByLaptop.get(a.laptop_id);
      if (!laptops[a.laptop_id]) {
        laptops[a.laptop_id] = {
          laptop_id: a.laptop_id,
          free_ram_mb: a.free_ram_mb,
          online_agents: 0,
          active_subagents: 0,
          os: pairing?.os,
          cpus: pairing?.cpus,
          total_ram_mb: pairing?.total_ram_mb,
          detected_clis: pairing?.detected_clis,
          github_login: pairing?.github_login ?? null
        };
      }
      if (a.status !== "STALE" && a.status !== "OFFLINE") {
        laptops[a.laptop_id].online_agents += 1;
        laptops[a.laptop_id].active_subagents += a.active_subagents;
      }
      if (a.free_ram_mb !== null) {
        const prev = laptops[a.laptop_id].free_ram_mb;
        laptops[a.laptop_id].free_ram_mb = prev === null ? a.free_ram_mb : Math.min(prev, a.free_ram_mb);
      }
    }

    const contest = this.getContestState();

    return {
      contest_state: contest,
      laptops: Object.values(laptops),
      agents,
      active_tasks: tasks.filter(
        (t) => t.status === "OPEN" || t.status === "CLAIMED" || t.status === "READY_FOR_MERGE"
      ),
      recent_merged_or_killed: tasks.filter((t) => t.status === "MERGED" || t.status === "KILLED").slice(0, 20),
      active_locks: locks,
      open_decisions: openDecisions,
      killed_features: killedFeatures,
      pending_pairings,
      approved_workers: approved_workers.map((w) => ({
        ...w,
        worker_token: null,
        hmac_secret: null
      })),
      judge_runs: this.listJudgeRuns(),
      pipeline: this.getPipelineSession(),
      server_memory_mb: Math.round((process.memoryUsage().rss / (1024 * 1024)) * 10) / 10
    };
  }

  // ---- 2. Atomic Task Board & Duplicate-Work Prevention ----

  public createTask(input: {
    title: string;
    description: string;
    owner_role: string;
    scope_paths: string[];
    priority: TaskPriority;
    difficulty?: TaskDifficulty;
    recommended_app?: CodingAppId | null;
    recommended_model?: string | null;
    depends_on?: string[];
    acceptance_criteria: string[];
  }) {
    const now = Date.now();
    const task_id = shortId("TASK");
    const normScopes = normalizePaths(input.scope_paths);
    const deps = input.depends_on ?? [];
    const difficulty: TaskDifficulty = input.difficulty ?? "MEDIUM";
    const recommendedApp = input.recommended_app ?? null;
    const recommendedModel = input.recommended_model ?? null;

    const task = this.db.immediate(() => {
      this.db.db
        .prepare(
          `INSERT INTO tasks (
            task_id, title, description, owner_role, scope_paths,
            priority, difficulty, recommended_app, recommended_model,
            status, depends_on, acceptance_criteria, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'OPEN', ?, ?, ?, ?)`
        )
        .run(
          task_id,
          input.title,
          input.description,
          input.owner_role,
          JSON.stringify(normScopes),
          input.priority,
          difficulty,
          recommendedApp,
          recommendedModel,
          JSON.stringify(deps),
          JSON.stringify(input.acceptance_criteria),
          now,
          now
        );
      return this.getTask(task_id)!;
    });

    this.emitChange("task_created", { task_id, title: input.title, difficulty, priority: input.priority });
    return { ok: true, task };
  }

  public listTasks(input: { status?: TaskStatus; role?: string; difficulty?: TaskDifficulty; include_killed?: boolean } = {}) {
    const clauses: string[] = [];
    const params: (string | number | null)[] = [];

    if (input.status) {
      clauses.push("status = ?");
      params.push(input.status);
    } else if (!input.include_killed) {
      clauses.push("status != 'KILLED'");
    }
    if (input.role) {
      clauses.push("owner_role = ?");
      params.push(input.role);
    }
    if (input.difficulty) {
      clauses.push("difficulty = ?");
      params.push(input.difficulty);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db.db
      .prepare(
        `SELECT * FROM tasks ${where}
         ORDER BY CASE priority WHEN 'CRITICAL' THEN 0 WHEN 'HIGH' THEN 1 WHEN 'MEDIUM' THEN 2 ELSE 3 END,
                  CASE difficulty WHEN 'ARCHITECTURAL' THEN 0 WHEN 'HARD' THEN 1 WHEN 'MEDIUM' THEN 2 WHEN 'SIMPLE' THEN 3 WHEN 'TRIVIAL' THEN 4 ELSE 2 END,
                  created_at ASC`
      )
      .all(...params) as Record<string, unknown>[];

    return { ok: true, count: rows.length, tasks: rows.map((r) => this.mapTask(r)) };
  }

  public claimTask(input: { agent_id: string; task_id: string }) {
    const now = Date.now();
    const result = this.db.immediate(() => {
      this.db.db.prepare("DELETE FROM locks WHERE expires_at <= ?").run(now);

      const agent = this.getAgentRaw(input.agent_id);
      if (!agent) {
        return {
          ok: false,
          code: "UNKNOWN_AGENT",
          error: `Agent '${input.agent_id}' is not registered. Call register_agent first.`
        };
      }

      const task = this.getTask(input.task_id);
      if (!task) {
        return {
          ok: false,
          code: "TASK_NOT_FOUND",
          error: `Task '${input.task_id}' does not exist.`
        };
      }

      if (task.status === "KILLED") {
        return {
          ok: false,
          code: "TASK_KILLED",
          error: `Task '${task.task_id}' was KILLED (${task.kill_reason || "no reason"}).`
        };
      }

      if (task.status !== "OPEN") {
        return {
          ok: false,
          code: "ALREADY_CLAIMED",
          error: `Task '${task.task_id}' is already '${task.status}' (holder: ${task.claimed_by ?? "none"}).`
        };
      }

      const activeCount = (
        this.db.db
          .prepare(`SELECT COUNT(*) AS cnt FROM tasks WHERE claimed_by = ? AND status = 'CLAIMED'`)
          .get(agent.agent_id) as { cnt: number }
      ).cnt;
      if (activeCount >= agent.max_concurrent_tasks) {
        return {
          ok: false,
          code: "MAX_CONCURRENT_REACHED",
          error: `Agent '${agent.agent_id}' already holds ${activeCount}/${agent.max_concurrent_tasks} active tasks.`
        };
      }

      if (task.depends_on.length > 0) {
        const unfinished: Array<{ task_id: string; status: string }> = [];
        for (const depId of task.depends_on) {
          const dep = this.getTask(depId);
          if (!dep || dep.status !== "MERGED") {
            unfinished.push({ task_id: depId, status: dep ? dep.status : "MISSING" });
          }
        }
        if (unfinished.length > 0) {
          return {
            ok: false,
            code: "DEPENDENCY_BLOCKED",
            error: `Task '${task.task_id}' is blocked by unfinished dependencies.`,
            blocking_dependencies: unfinished
          };
        }
      }

      if (agent.role !== "orchestrator") {
        const unauthorized = task.scope_paths.filter((sp) => !isCoveredByAllowedPaths(sp, agent.allowed_paths));
        if (unauthorized.length > 0) {
          return {
            ok: false,
            code: "OUT_OF_SCOPE",
            error: `Agent '${agent.agent_id}' (role '${agent.role}') is not allowed to touch [${unauthorized.join(", ")}].`,
            unauthorized_paths: unauthorized
          };
        }
      }

      const killedRows = (
        this.db.db.prepare("SELECT * FROM killed_features").all() as Record<string, unknown>[]
      ).map((r) => this.mapKilled(r));
      for (const kf of killedRows) {
        for (const sp of task.scope_paths) {
          if (kf.affected_paths.some((kp) => globsOverlap(sp, kp))) {
            return {
              ok: false,
              code: "PATH_KILLED",
              error: `Scope path '${sp}' overlaps killed feature '${kf.feature_or_task_id}' (${kf.reason}).`
            };
          }
        }
      }

      this.db.db.prepare("DELETE FROM locks WHERE task_id = ?").run(task.task_id);

      const otherLocks = (
        this.db.db
          .prepare("SELECT * FROM locks WHERE agent_id != ? AND expires_at > ?")
          .all(agent.agent_id, now) as Record<string, unknown>[]
      ).map((r) => this.mapLock(r));

      const conflicts: Array<{
        requested_path: string;
        held_by: string;
        laptop_id: string;
        locked_pattern: string;
        expires_at: number;
      }> = [];
      for (const sp of task.scope_paths) {
        for (const lk of otherLocks) {
          if (globsOverlap(sp, lk.path_pattern)) {
            conflicts.push({
              requested_path: sp,
              held_by: lk.agent_id,
              laptop_id: lk.laptop_id,
              locked_pattern: lk.path_pattern,
              expires_at: lk.expires_at
            });
          }
        }
      }
      if (conflicts.length > 0) {
        return {
          ok: false,
          code: "LOCK_CONFLICT",
          error: `Cannot claim '${task.task_id}' due to active scope lock conflicts.`,
          conflicts
        };
      }

      this.db.db
        .prepare(
          `UPDATE tasks
           SET status = 'CLAIMED', claimed_by = ?, claimed_at = ?, updated_at = ?
           WHERE task_id = ?`
        )
        .run(agent.agent_id, now, now, task.task_id);

      const expiresAt = now + this.defaultLockTtlMs;
      const acquiredLocks: LockRecord[] = [];
      for (const sp of task.scope_paths) {
        const lock_id = shortId("LOCK");
        this.db.db
          .prepare(
            `INSERT INTO locks (lock_id, agent_id, laptop_id, task_id, path_pattern, reason, acquired_at, expires_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(lock_id, agent.agent_id, agent.laptop_id, task.task_id, sp, `Task ${task.task_id}: ${task.title}`, now, expiresAt);
        acquiredLocks.push({
          lock_id,
          agent_id: agent.agent_id,
          laptop_id: agent.laptop_id,
          task_id: task.task_id,
          path_pattern: sp,
          reason: `Task ${task.task_id}: ${task.title}`,
          acquired_at: now,
          expires_at: expiresAt
        });
      }

      this.db.db
        .prepare(`UPDATE agents SET status = 'BUSY', current_task_id = ?, last_heartbeat_at = ? WHERE agent_id = ?`)
        .run(task.task_id, now, agent.agent_id);

      const contest = this.getContestState();
      return {
        ok: true,
        task: this.getTask(task.task_id)!,
        locks: acquiredLocks,
        latest_main_sha: contest.latest_main_sha,
        facts_version: contest.facts_version
      };
    });

    if (result.ok) {
      this.emitChange("task_claimed", { task_id: input.task_id, agent_id: input.agent_id });
    }
    return result;
  }

  public releaseTask(input: { agent_id: string; task_id: string; reason: string; handoff_notes?: string }) {
    const now = Date.now();
    const result = this.db.immediate(() => {
      const task = this.getTask(input.task_id);
      if (!task) {
        return { ok: false, error: `Task '${input.task_id}' not found.` };
      }
      const agent = this.getAgentRaw(input.agent_id);
      if (task.claimed_by !== input.agent_id && agent?.role !== "orchestrator" && !input.agent_id.startsWith("orchestrator")) {
        return {
          ok: false,
          error: `Task '${input.task_id}' is held by '${task.claimed_by}', not '${input.agent_id}'.`
        };
      }

      const note = [input.reason, input.handoff_notes].filter(Boolean).join(" — ");
      this.db.db
        .prepare(
          `UPDATE tasks
           SET status = 'OPEN', claimed_by = NULL, claimed_at = NULL, handoff_notes = ?, updated_at = ?
           WHERE task_id = ?`
        )
        .run(note, now, task.task_id);

      const releasedByTask = this.db.db.prepare(`DELETE FROM locks WHERE task_id = ?`).run(task.task_id);

      let releasedOverlap = 0;
      if (task.claimed_by) {
        const holderLocks = this.db.db
          .prepare(`SELECT lock_id, path_pattern FROM locks WHERE agent_id = ?`)
          .all(task.claimed_by) as Array<{ lock_id: string; path_pattern: string }>;
        for (const lk of holderLocks) {
          if (task.scope_paths.some((sp) => globsOverlap(sp, lk.path_pattern))) {
            this.db.db.prepare(`DELETE FROM locks WHERE lock_id = ?`).run(lk.lock_id);
            releasedOverlap += 1;
          }
        }
        this.db.db
          .prepare(
            `UPDATE agents SET status = 'IDLE', current_task_id = NULL, last_heartbeat_at = ?
             WHERE agent_id = ? AND current_task_id = ?`
          )
          .run(now, task.claimed_by, task.task_id);
      }

      return {
        ok: true,
        task_id: task.task_id,
        status: "OPEN",
        released_locks: Number(releasedByTask.changes) + releasedOverlap
      };
    });

    if (result.ok) {
      this.emitChange("task_released", { task_id: input.task_id, agent_id: input.agent_id });
    }
    return result;
  }

  public killFeature(input: {
    agent_id: string;
    feature_or_task_id: string;
    reason: string;
    affected_paths: string[];
  }) {
    const now = Date.now();
    const normPaths = normalizePaths(input.affected_paths);

    const result = this.db.immediate(() => {
      const killId = shortId("KILL");
      this.db.db
        .prepare(
          `INSERT INTO killed_features (id, feature_or_task_id, killed_by, reason, affected_paths, killed_at)
           VALUES (?, ?, ?, ?, ?, ?)`
        )
        .run(killId, input.feature_or_task_id, input.agent_id, input.reason, JSON.stringify(normPaths), now);

      const allTasks = (
        this.db.db.prepare("SELECT * FROM tasks WHERE status NOT IN ('MERGED', 'KILLED')").all() as Record<
          string,
          unknown
        >[]
      ).map((r) => this.mapTask(r));

      const needle = input.feature_or_task_id.toLowerCase();
      const killedTaskIds: string[] = [];

      for (const t of allTasks) {
        const directMatch = t.task_id === input.feature_or_task_id;
        const textMatch = t.title.toLowerCase().includes(needle) || t.description.toLowerCase().includes(needle);
        const pathMatch =
          normPaths.length > 0 && t.scope_paths.some((sp) => normPaths.some((kp) => globsOverlap(sp, kp)));

        if (directMatch || textMatch || pathMatch) {
          killedTaskIds.push(t.task_id);
          this.db.db
            .prepare(
              `UPDATE tasks
               SET status = 'KILLED', claimed_by = NULL, claimed_at = NULL, kill_reason = ?, updated_at = ?
               WHERE task_id = ?`
            )
            .run(input.reason, now, t.task_id);
          this.db.db.prepare("DELETE FROM locks WHERE task_id = ?").run(t.task_id);
          if (t.claimed_by) {
            this.db.db
              .prepare(`UPDATE agents SET current_task_id = NULL, status = 'IDLE' WHERE agent_id = ? AND current_task_id = ?`)
              .run(t.claimed_by, t.task_id);
          }
        }
      }

      const allLocks = (this.db.db.prepare("SELECT * FROM locks").all() as Record<string, unknown>[]).map((r) =>
        this.mapLock(r)
      );
      let extraLocksReleased = 0;
      for (const lk of allLocks) {
        if (normPaths.some((kp) => globsOverlap(lk.path_pattern, kp))) {
          this.db.db.prepare("DELETE FROM locks WHERE lock_id = ?").run(lk.lock_id);
          extraLocksReleased += 1;
        }
      }

      const msg = this.insertMessageInternal({
        from_agent_id: input.agent_id,
        to: "ALL",
        priority: "KILL_SIGNAL",
        subject: `KILL_SIGNAL: ${input.feature_or_task_id}`,
        body: `STOP all work on '${input.feature_or_task_id}'. Reason: ${input.reason}. Affected paths: [${normPaths.join(", ")}]. Killed tasks: [${killedTaskIds.join(", ") || "none"}].`,
        now
      });

      return {
        ok: true,
        kill_id: killId,
        killed_task_ids: killedTaskIds,
        extra_locks_released: extraLocksReleased,
        broadcast_message_id: msg.message_id
      };
    });

    this.emitChange("feature_killed", result);
    return result;
  }

  // ---- 3. File/Scope Locking & RBAC Guardrails ----

  public acquireLock(input: { agent_id: string; paths: string[]; ttl_seconds?: number; reason: string }) {
    const now = Date.now();
    const normPaths = normalizePaths(input.paths);
    const ttlMs = input.ttl_seconds ? input.ttl_seconds * 1000 : this.defaultLockTtlMs;

    const result = this.db.immediate(() => {
      this.db.db.prepare("DELETE FROM locks WHERE expires_at <= ?").run(now);

      const agent = this.getAgentRaw(input.agent_id);
      if (!agent) {
        return { ok: false, code: "UNKNOWN_AGENT", error: `Agent '${input.agent_id}' is not registered.` };
      }

      if (agent.role !== "orchestrator") {
        const unauthorized = normPaths.filter((p) => !isCoveredByAllowedPaths(p, agent.allowed_paths));
        if (unauthorized.length > 0) {
          return {
            ok: false,
            code: "OUT_OF_SCOPE",
            error: `Role '${agent.role}' cannot lock [${unauthorized.join(", ")}].`
          };
        }
      }

      const otherLocks = (
        this.db.db
          .prepare("SELECT * FROM locks WHERE agent_id != ? AND expires_at > ?")
          .all(agent.agent_id, now) as Record<string, unknown>[]
      ).map((r) => this.mapLock(r));

      const conflicts: Array<{
        requested_path: string;
        holder_agent_id: string;
        holder_laptop_id: string;
        locked_pattern: string;
        expires_at: number;
      }> = [];

      for (const reqPath of normPaths) {
        for (const lk of otherLocks) {
          if (globsOverlap(reqPath, lk.path_pattern)) {
            conflicts.push({
              requested_path: reqPath,
              holder_agent_id: lk.agent_id,
              holder_laptop_id: lk.laptop_id,
              locked_pattern: lk.path_pattern,
              expires_at: lk.expires_at
            });
          }
        }
      }

      if (conflicts.length > 0) {
        return {
          ok: false,
          code: "LOCK_CONFLICT",
          error: `Lock conflict detected against active locks held by other agents.`,
          conflicts
        };
      }

      const expiresAt = now + ttlMs;
      const created: LockRecord[] = [];
      for (const p of normPaths) {
        const lock_id = shortId("LOCK");
        this.db.db
          .prepare(
            `INSERT INTO locks (lock_id, agent_id, laptop_id, task_id, path_pattern, reason, acquired_at, expires_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(lock_id, agent.agent_id, agent.laptop_id, agent.current_task_id ?? null, p, input.reason, now, expiresAt);
        created.push({
          lock_id,
          agent_id: agent.agent_id,
          laptop_id: agent.laptop_id,
          task_id: agent.current_task_id,
          path_pattern: p,
          reason: input.reason,
          acquired_at: now,
          expires_at: expiresAt
        });
      }

      return { ok: true, locks: created };
    });

    if (result.ok) {
      this.emitChange("lock_acquired", { agent_id: input.agent_id, paths: normPaths });
    }
    return result;
  }

  public renewLock(input: { agent_id: string; lock_ids: string[]; ttl_seconds?: number }) {
    const now = Date.now();
    const ttlMs = input.ttl_seconds ? input.ttl_seconds * 1000 : this.defaultLockTtlMs;
    const newExpiry = now + ttlMs;

    const result = this.db.immediate(() => {
      const renewed: string[] = [];
      const failed: string[] = [];
      for (const id of input.lock_ids) {
        const r = this.db.db
          .prepare(`UPDATE locks SET expires_at = ? WHERE lock_id = ? AND agent_id = ? AND expires_at > ?`)
          .run(newExpiry, id, input.agent_id, now);
        if (Number(r.changes) > 0) renewed.push(id);
        else failed.push(id);
      }
      return { ok: failed.length === 0, renewed, failed, expires_at: newExpiry };
    });

    this.emitChange("lock_renewed", { agent_id: input.agent_id });
    return result;
  }

  public releaseLock(input: { agent_id: string; lock_ids: string[] }) {
    const result = this.db.immediate(() => {
      const agent = this.getAgentRaw(input.agent_id);
      const isOrch = agent?.role === "orchestrator";
      let released = 0;
      for (const id of input.lock_ids) {
        const r = isOrch
          ? this.db.db.prepare(`DELETE FROM locks WHERE lock_id = ?`).run(id)
          : this.db.db.prepare(`DELETE FROM locks WHERE lock_id = ? AND agent_id = ?`).run(id, input.agent_id);
        released += Number(r.changes);
      }
      return { ok: true, released_count: released };
    });

    this.emitChange("lock_released", { agent_id: input.agent_id });
    return result;
  }

  public releaseAgentLocks(agentId: string): number {
    const released = this.db.immediate(() => {
      const r = this.db.db.prepare(`DELETE FROM locks WHERE agent_id = ?`).run(agentId);
      this.db.db
        .prepare(`UPDATE agents SET status = 'IDLE', current_task_id = NULL WHERE agent_id = ?`)
        .run(agentId);
      return Number(r.changes);
    });
    if (released > 0) {
      this.emitChange("lock_released", { agent_id: agentId });
    }
    return released;
  }

  public validateChanges(input: {
    agent_id: string;
    task_id: string;
    changed_files: string[];
    base_commit_sha: string;
  }): ValidateChangesResult {
    const now = Date.now();
    this.db.db.prepare("DELETE FROM locks WHERE expires_at <= ?").run(now);

    const contest = this.getContestState();
    const issues: ValidationIssue[] = [];
    const normFiles = normalizePaths(input.changed_files);

    const agent = this.getAgentRaw(input.agent_id);
    if (!agent) {
      issues.push({
        code: "UNKNOWN_AGENT",
        message: `Agent '${input.agent_id}' is not registered. Call register_agent first.`
      });
      return { valid: false, issues, latest_main_sha: contest.latest_main_sha, facts_version: contest.facts_version };
    }

    const task = this.getTask(input.task_id);
    if (!task) {
      issues.push({
        code: "UNKNOWN_TASK",
        message: `Task '${input.task_id}' does not exist.`
      });
    } else if (task.status === "KILLED") {
      issues.push({
        code: "TASK_KILLED",
        message: `Task '${task.task_id}' was KILLED (${task.kill_reason || "removed"}).`
      });
    }

    if (agent.role !== "orchestrator") {
      const outOfScope = normFiles.filter((f) => !isCoveredByAllowedPaths(f, agent.allowed_paths));
      if (outOfScope.length > 0) {
        issues.push({
          code: "OUT_OF_SCOPE",
          message: `Out-of-scope files for role '${agent.role}': [${outOfScope.join(", ")}].`,
          details: { out_of_scope_files: outOfScope, allowed_paths: agent.allowed_paths }
        });
      }
    }

    const otherLocks = (
      this.db.db
        .prepare("SELECT * FROM locks WHERE agent_id != ? AND expires_at > ?")
        .all(agent.agent_id, now) as Record<string, unknown>[]
    ).map((r) => this.mapLock(r));

    for (const file of normFiles) {
      for (const lk of otherLocks) {
        if (globsOverlap(file, lk.path_pattern)) {
          issues.push({
            code: "LOCK_CONFLICT",
            message: `File '${file}' is locked by '${lk.agent_id}' on ${lk.laptop_id} (pattern '${lk.path_pattern}').`,
            details: { file, holder_agent_id: lk.agent_id, holder_laptop_id: lk.laptop_id, lock_id: lk.lock_id }
          });
        }
      }
    }

    const killedFeatures = (
      this.db.db.prepare("SELECT * FROM killed_features").all() as Record<string, unknown>[]
    ).map((r) => this.mapKilled(r));

    for (const file of normFiles) {
      for (const kf of killedFeatures) {
        if (kf.affected_paths.some((kp) => globsOverlap(file, kp))) {
          issues.push({
            code: "PATH_KILLED",
            message: `File '${file}' matches killed feature '${kf.feature_or_task_id}' (${kf.reason}).`,
            details: { file, killed_feature: kf.feature_or_task_id, reason: kf.reason }
          });
        }
      }
    }

    const latestSha = contest.latest_main_sha.trim();
    const baseSha = input.base_commit_sha.trim();
    if (latestSha && baseSha) {
      const same =
        baseSha === latestSha ||
        (baseSha.length >= 7 && latestSha.startsWith(baseSha)) ||
        (latestSha.length >= 7 && baseSha.startsWith(latestSha));
      if (!same) {
        issues.push({
          code: "STALE_BASE",
          message: `Branch base '${baseSha}' is stale; latest main is '${latestSha}'. Rebase onto origin/main first.`,
          details: { base_commit_sha: baseSha, latest_main_sha: latestSha }
        });
      }
    } else if (latestSha && !baseSha) {
      issues.push({
        code: "STALE_BASE",
        message: `Missing base_commit_sha; latest main is '${latestSha}'.`
      });
    }

    return {
      valid: issues.length === 0,
      issues,
      latest_main_sha: latestSha,
      facts_version: contest.facts_version
    };
  }

  // ---- 4. Messaging & Decisions ----

  public sendMessage(input: {
    from_agent_id: string;
    to: string;
    priority: MessagePriority;
    subject: string;
    body: string;
  }) {
    const msg = this.db.immediate(() =>
      this.insertMessageInternal({
        from_agent_id: input.from_agent_id,
        to: input.to,
        priority: input.priority,
        subject: input.subject,
        body: input.body
      })
    );
    this.emitChange("message_sent", { message_id: msg.message_id, priority: msg.priority, to: msg.target });
    return { ok: true, message: msg };
  }

  private queryInboxInternal(agentId: string, unreadOnly: boolean, markRead: boolean): MessageRecord[] {
    const agent = this.getAgentRaw(agentId);
    const role = agent?.role ?? "";

    const rows = this.db.db
      .prepare(
        `SELECT m.*, (r.message_id IS NOT NULL) AS is_read
         FROM messages m
         LEFT JOIN message_reads r ON r.message_id = m.message_id AND r.agent_id = ?
         WHERE m.target = 'ALL' OR m.target = ? OR (? != '' AND m.target = ?)
         ORDER BY m.created_at DESC
         LIMIT 100`
      )
      .all(agentId, agentId, role, role) as Array<Record<string, unknown>>;

    let messages: MessageRecord[] = rows.map((row) => ({
      message_id: String(row.message_id),
      from_agent_id: String(row.from_agent_id),
      target: String(row.target),
      priority: String(row.priority) as MessagePriority,
      subject: String(row.subject),
      body: String(row.body),
      created_at: Number(row.created_at),
      read: Number(row.is_read) === 1
    }));

    if (unreadOnly) {
      messages = messages.filter((m) => !m.read);
    }

    messages.sort((a, b) => {
      const pa = PRIORITY_ORDER[a.priority] ?? 9;
      const pb = PRIORITY_ORDER[b.priority] ?? 9;
      if (pa !== pb) return pa - pb;
      return b.created_at - a.created_at;
    });

    if (markRead && messages.length > 0) {
      const now = Date.now();
      const stmt = this.db.db.prepare(
        `INSERT OR IGNORE INTO message_reads (message_id, agent_id, read_at) VALUES (?, ?, ?)`
      );
      for (const m of messages) {
        stmt.run(m.message_id, agentId, now);
      }
    }

    return messages;
  }

  public getInbox(input: { agent_id: string; unread_only?: boolean; mark_read?: boolean }) {
    const unreadOnly = input.unread_only ?? true;
    const markRead = input.mark_read ?? false;

    return this.db.immediate(() => {
      const messages = this.queryInboxInternal(input.agent_id, unreadOnly, markRead);
      const agent = this.getAgentRaw(input.agent_id);
      const role = agent?.role ?? "";

      const decisions = (
        this.db.db
          .prepare(
            `SELECT * FROM decisions
             WHERE status = 'OPEN' AND (target = ? OR target = 'ALL' OR (? != '' AND target = ?) OR from_agent_id = ?)
             ORDER BY created_at DESC`
          )
          .all(input.agent_id, role, role, input.agent_id) as Record<string, unknown>[]
      ).map((r) => this.mapDecision(r));

      return {
        ok: true,
        agent_id: input.agent_id,
        unread_count: messages.filter((m) => !m.read).length,
        messages,
        active_decisions: decisions
      };
    });
  }

  public askDecision(input: {
    from_agent_id: string;
    target_role_or_agent: string;
    questions: DecisionQuestion[];
    blocking_task_id?: string;
  }) {
    const now = Date.now();
    const decision_id = shortId("DEC");

    const result = this.db.immediate(() => {
      this.db.db
        .prepare(
          `INSERT INTO decisions (
            decision_id, from_agent_id, target, questions, blocking_task_id, status, created_at
          ) VALUES (?, ?, ?, ?, ?, 'OPEN', ?)`
        )
        .run(
          decision_id,
          input.from_agent_id,
          input.target_role_or_agent,
          JSON.stringify(input.questions),
          input.blocking_task_id ?? null,
          now
        );

      const formattedQ = input.questions
        .map((q) => `${q.id}. ${q.question} [${q.expected_format}]`)
        .join("\n");
      const exampleReply = input.questions.map((q) => `${q.id} <${q.expected_format}>`).join(" / ");

      this.insertMessageInternal({
        from_agent_id: input.from_agent_id,
        to: input.target_role_or_agent,
        priority: "ACTION_REQUIRED",
        subject: `Decision ${decision_id} needed${input.blocking_task_id ? ` (blocks ${input.blocking_task_id})` : ""}`,
        body: `${formattedQ}\nReply via answer_decision(decision_id="${decision_id}", compact_answer="${exampleReply}")`,
        now
      });

      const row = this.db.db.prepare("SELECT * FROM decisions WHERE decision_id = ?").get(decision_id) as Record<
        string,
        unknown
      >;
      return { ok: true, decision: this.mapDecision(row) };
    });

    this.emitChange("decision_asked", { decision_id });
    return result;
  }

  public answerDecision(input: { responder_id: string; decision_id: string; compact_answer: string }) {
    const now = Date.now();
    const parsed = parseCompactAnswer(input.compact_answer);

    const result = this.db.immediate(() => {
      const row = this.db.db
        .prepare("SELECT * FROM decisions WHERE decision_id = ?")
        .get(input.decision_id) as Record<string, unknown> | undefined;

      if (!row) {
        return { ok: false, error: `Decision '${input.decision_id}' not found.` };
      }

      const existing = this.mapDecision(row);
      this.db.db
        .prepare(
          `UPDATE decisions
           SET status = 'ANSWERED', responder_id = ?, compact_answer = ?, parsed_answers = ?, answered_at = ?
           WHERE decision_id = ?`
        )
        .run(input.responder_id, input.compact_answer, JSON.stringify(parsed), now, input.decision_id);

      const notify = this.insertMessageInternal({
        from_agent_id: input.responder_id,
        to: existing.from_agent_id,
        priority: "ACTION_REQUIRED",
        subject: `Decision ${input.decision_id} ANSWERED`,
        body: `Answer: ${input.compact_answer} | Parsed: ${JSON.stringify(parsed)}`,
        now
      });

      const updated = this.db.db
        .prepare("SELECT * FROM decisions WHERE decision_id = ?")
        .get(input.decision_id) as Record<string, unknown>;

      return {
        ok: true,
        decision: this.mapDecision(updated),
        notified_message_id: notify.message_id
      };
    });

    if (result.ok) {
      this.emitChange("decision_answered", { decision_id: input.decision_id });
    }
    return result;
  }

  // ---- 5. Canonical Facts ----

  public setFact(input: {
    agent_id: string;
    namespace: string;
    key: string;
    value: unknown;
    source_file?: string;
    rationale: string;
  }) {
    const now = Date.now();
    const normSource = input.source_file ? normalizePosixPath(input.source_file) : null;

    const result = this.db.immediate(() => {
      const state = this.getContestState();
      const nextVersion = state.facts_version + 1;

      this.db.db
        .prepare(`UPDATE contest_state SET facts_version = ?, updated_at = ? WHERE id = 1`)
        .run(nextVersion, now);

      this.db.db
        .prepare(
          `INSERT INTO facts (namespace, key, value, source_file, rationale, updated_by, version, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(namespace, key) DO UPDATE SET
             value = excluded.value,
             source_file = excluded.source_file,
             rationale = excluded.rationale,
             updated_by = excluded.updated_by,
             version = excluded.version,
             updated_at = excluded.updated_at`
        )
        .run(
          input.namespace,
          input.key,
          JSON.stringify(input.value),
          normSource,
          input.rationale,
          input.agent_id,
          nextVersion,
          now
        );

      this.insertMessageInternal({
        from_agent_id: input.agent_id,
        to: "ALL",
        priority: "INFO",
        subject: `FACT_UPDATED [v${nextVersion}] ${input.namespace}.${input.key}`,
        body: `Canonical value set to ${JSON.stringify(input.value)} (${input.rationale}).`,
        now
      });

      const row = this.db.db
        .prepare("SELECT * FROM facts WHERE namespace = ? AND key = ?")
        .get(input.namespace, input.key) as Record<string, unknown>;

      return {
        ok: true,
        facts_version: nextVersion,
        fact: this.mapFact(row)
      };
    });

    this.emitChange("fact_updated", { namespace: input.namespace, key: input.key, version: result.facts_version });
    return result;
  }

  public getFacts(input: { namespace?: string; keys?: string[] } = {}) {
    const contest = this.getContestState();
    const rows = (
      input.namespace
        ? this.db.db.prepare("SELECT * FROM facts WHERE namespace = ? ORDER BY key ASC").all(input.namespace)
        : this.db.db.prepare("SELECT * FROM facts ORDER BY namespace ASC, key ASC").all()
    ) as Record<string, unknown>[];

    let facts = rows.map((r) => this.mapFact(r));
    if (input.keys && input.keys.length > 0) {
      const keySet = new Set(input.keys);
      facts = facts.filter((f) => keySet.has(f.key));
    }

    return {
      ok: true,
      facts_version: contest.facts_version,
      count: facts.length,
      facts
    };
  }

  // ---- 6. Sync Main, Verification Gate & Contest State ----

  public syncMainState(input: {
    agent_id: string;
    latest_main_sha: string;
    summary_of_changes: string;
    changed_paths: string[];
  }) {
    const now = Date.now();
    const normPaths = normalizePaths(input.changed_paths);

    const result = this.db.immediate(() => {
      const prev = this.getContestState();
      this.db.db
        .prepare(
          `UPDATE contest_state
           SET latest_main_sha = ?, latest_main_summary = ?, latest_main_changed_paths = ?, updated_at = ?
           WHERE id = 1`
        )
        .run(input.latest_main_sha, input.summary_of_changes, JSON.stringify(normPaths), now);

      if (prev.latest_main_sha !== input.latest_main_sha) {
        this.insertMessageInternal({
          from_agent_id: input.agent_id,
          to: "ALL",
          priority: "INFO",
          subject: `MAIN_UPDATED @ ${input.latest_main_sha.slice(0, 7)}`,
          body: `${input.summary_of_changes} | Changed paths: [${normPaths.slice(0, 10).join(", ")}]`,
          now
        });
      }

      return { ok: true, contest_state: this.getContestState() };
    });

    this.emitChange("main_synced", { latest_main_sha: input.latest_main_sha });
    return result;
  }

  public submitDeliverable(input: {
    agent_id: string;
    task_id: string;
    branch_name: string;
    pr_url?: string;
    base_commit_sha: string;
    changed_files: string[];
    verification_proof: VerificationProof;
    facts_version_checked: number;
  }) {
    const now = Date.now();

    const result = this.db.immediate(() => {
      const validation = this.validateChanges({
        agent_id: input.agent_id,
        task_id: input.task_id,
        changed_files: input.changed_files,
        base_commit_sha: input.base_commit_sha
      });

      if (!validation.valid) {
        return {
          ok: false,
          code: "VALIDATION_FAILED",
          error: "Submission rejected by validate_changes guardrail.",
          issues: validation.issues
        };
      }

      const contest = this.getContestState();

      if (contest.facts_version > 0 && input.facts_version_checked < contest.facts_version) {
        return {
          ok: false,
          code: "OUTDATED_FACTS",
          error: `Submission used facts_version=${input.facts_version_checked}, but canonical facts are at v${contest.facts_version}.`,
          current_facts_version: contest.facts_version
        };
      }

      const proofFailures: string[] = [];
      const proof = input.verification_proof;
      if (!proof.commands_run || proof.commands_run.length === 0) {
        proofFailures.push("verification_proof.commands_run must list at least one real verification command run.");
      }
      if (!proof.tests_passed) {
        proofFailures.push("verification_proof.tests_passed must be true.");
      }
      if (!proof.build_passed) {
        proofFailures.push("verification_proof.build_passed must be true.");
      }
      if (!proof.visual_or_artifact_verified) {
        proofFailures.push("verification_proof.visual_or_artifact_verified must be true.");
      }
      if (proofFailures.length > 0) {
        return {
          ok: false,
          code: "VERIFICATION_GATE_FAILED",
          error: "Submission rejected by Verification Gate.",
          proof_failures: proofFailures
        };
      }

      this.db.db
        .prepare(
          `UPDATE tasks
           SET status = 'READY_FOR_MERGE',
               branch_name = ?,
               pr_url = COALESCE(?, pr_url),
               base_commit_sha = ?,
               verification_proof = ?,
               facts_version_checked = ?,
               updated_at = ?
           WHERE task_id = ?`
        )
        .run(
          input.branch_name,
          input.pr_url ?? null,
          input.base_commit_sha,
          JSON.stringify(proof),
          input.facts_version_checked,
          now,
          input.task_id
        );

      this.insertMessageInternal({
        from_agent_id: input.agent_id,
        to: "orchestrator",
        priority: "ACTION_REQUIRED",
        subject: `READY_FOR_MERGE: ${input.task_id} (${input.branch_name})`,
        body: `Verified deliverable from ${input.agent_id}. PR: ${input.pr_url || "pending github_create_pr"}. Proof: ${proof.notes}`,
        now
      });

      return {
        ok: true,
        task: this.getTask(input.task_id)!,
        auto_merge_enabled: contest.auto_merge_enabled,
        is_frozen: contest.is_frozen
      };
    });

    if (result.ok) {
      this.emitChange("deliverable_submitted", { task_id: input.task_id, agent_id: input.agent_id });
    }
    return result;
  }

  public attachPrToTask(taskId: string, prNumber: number, prUrl: string, headBranch: string): void {
    const now = Date.now();
    this.db.immediate(() => {
      this.db.db
        .prepare(
          `UPDATE tasks SET pr_number = ?, pr_url = ?, branch_name = COALESCE(branch_name, ?), updated_at = ? WHERE task_id = ?`
        )
        .run(prNumber, prUrl, headBranch, now, taskId);
    });
    this.emitChange("pr_created", { task_id: taskId, pr_number: prNumber, pr_url: prUrl });
  }

  public markTaskMerged(input: {
    agent_id: string;
    task_id: string;
    pr_number: number;
    merged_sha: string;
    changed_paths: string[];
  }) {
    const now = Date.now();
    const normPaths = normalizePaths(input.changed_paths);

    const result = this.db.immediate(() => {
      const task = this.getTask(input.task_id);
      if (task) {
        this.db.db
          .prepare(`UPDATE tasks SET status = 'MERGED', pr_number = ?, updated_at = ? WHERE task_id = ?`)
          .run(input.pr_number, now, input.task_id);
        this.db.db.prepare(`DELETE FROM locks WHERE task_id = ?`).run(input.task_id);
        if (task.claimed_by) {
          this.db.db
            .prepare(`UPDATE agents SET status = 'IDLE', current_task_id = NULL WHERE agent_id = ? AND current_task_id = ?`)
            .run(task.claimed_by, input.task_id);
        }
      }

      if (input.merged_sha) {
        this.db.db
          .prepare(
            `UPDATE contest_state
             SET latest_main_sha = ?, latest_main_summary = ?, latest_main_changed_paths = ?, updated_at = ?
             WHERE id = 1`
          )
          .run(input.merged_sha, `Merged PR #${input.pr_number} (${input.task_id})`, JSON.stringify(normPaths), now);
      }

      this.insertMessageInternal({
        from_agent_id: input.agent_id,
        to: "ALL",
        priority: "INFO",
        subject: `MAIN_UPDATED: PR #${input.pr_number} merged (${input.task_id})`,
        body: `New main SHA: ${input.merged_sha || "unknown"}. Rebase open branches before creating new PRs.`,
        now
      });

      return {
        ok: true,
        task_id: input.task_id,
        pr_number: input.pr_number,
        latest_main_sha: input.merged_sha
      };
    });

    this.emitChange("pr_merged", result);
    return result;
  }

  public markTaskMergedLocally(input: {
    agent_id: string;
    task_id: string;
    head_sha: string;
    changed_paths: string[];
    summary: string;
    branch_name?: string;
  }) {
    const now = Date.now();
    const normPaths = normalizePaths(input.changed_paths);

    const result = this.db.immediate(() => {
      const task = this.getTask(input.task_id);
      if (!task) {
        return { ok: false, code: "UNKNOWN_TASK", error: `Task '${input.task_id}' not found.` };
      }
      if (task.status === "KILLED") {
        return { ok: false, code: "TASK_KILLED", error: `Task '${input.task_id}' was killed.` };
      }

      this.db.db
        .prepare(
          `UPDATE tasks
           SET status = 'MERGED', branch_name = COALESCE(?, branch_name), updated_at = ?
           WHERE task_id = ?`
        )
        .run(input.branch_name || null, now, input.task_id);
      this.db.db.prepare(`DELETE FROM locks WHERE task_id = ?`).run(input.task_id);
      if (task.claimed_by) {
        this.db.db
          .prepare(`UPDATE agents SET status = 'IDLE', current_task_id = NULL WHERE agent_id = ? AND current_task_id = ?`)
          .run(task.claimed_by, input.task_id);
      }

      if (input.head_sha) {
        this.db.db
          .prepare(
            `UPDATE contest_state
             SET latest_main_sha = ?, latest_main_summary = ?, latest_main_changed_paths = ?, updated_at = ?
             WHERE id = 1`
          )
          .run(input.head_sha, input.summary || `Local merge (${input.task_id})`, JSON.stringify(normPaths), now);
      }

      this.insertMessageInternal({
        from_agent_id: input.agent_id,
        to: "ALL",
        priority: "INFO",
        subject: `MAIN_UPDATED: Local merge completed (${input.task_id})`,
        body: `New local base SHA: ${input.head_sha || "unknown"}. ${input.summary || ""}`.trim(),
        now
      });

      return {
        ok: true,
        task_id: input.task_id,
        latest_main_sha: input.head_sha,
        changed_paths: normPaths
      };
    });

    if (result.ok) {
      this.emitChange("local_merged", result);
    }
    return result;
  }

  public setContestState(input: {
    agent_id: string;
    phase?: string;
    merge_freeze_at?: string;
    is_frozen?: boolean;
    auto_merge_enabled?: boolean;
    announcement?: string;
    force_takeover?: boolean;
  }) {
    const now = Date.now();
    const result = this.db.immediate(() => {
      const agent = this.getAgentRaw(input.agent_id);
      if (agent && agent.role !== "orchestrator" && !input.agent_id.startsWith("orchestrator")) {
        return {
          ok: false,
          code: "FORBIDDEN",
          error: `Only role 'orchestrator' can modify contest state (caller '${input.agent_id}' has role '${agent.role}').`
        };
      }

      const prev = this.getContestState();
      const nextPhase = input.phase ?? prev.phase;
      const nextFreezeAt = input.merge_freeze_at !== undefined ? input.merge_freeze_at : prev.merge_freeze_at;
      const nextFrozen = input.is_frozen !== undefined ? input.is_frozen : prev.is_frozen;
      const nextAutoMerge = input.auto_merge_enabled !== undefined ? input.auto_merge_enabled : prev.auto_merge_enabled;
      const nextAnnouncement = input.announcement !== undefined ? input.announcement : prev.announcement;

      this.db.db
        .prepare(
          `UPDATE contest_state
           SET phase = ?, merge_freeze_at = ?, is_frozen = ?, auto_merge_enabled = ?, announcement = ?, updated_at = ?
           WHERE id = 1`
        )
        .run(nextPhase, nextFreezeAt ?? null, nextFrozen ? 1 : 0, nextAutoMerge ? 1 : 0, nextAnnouncement, now);

      if ((agent && agent.role === "orchestrator") || input.agent_id.startsWith("orchestrator")) {
        const lease = this.renewOrchestratorLeaseInternal(input.agent_id, now, Boolean(input.force_takeover));
        if (lease.tookOverFrom) {
          this.insertMessageInternal({
            from_agent_id: input.agent_id,
            to: "ALL",
            priority: "ACTION_REQUIRED",
            subject: "ORCHESTRATOR_TAKEOVER",
            body: `Orchestrator lease transferred from '${lease.tookOverFrom}' to '${input.agent_id}'.`,
            now
          });
        }
      }

      if (input.is_frozen !== undefined && input.is_frozen !== prev.is_frozen) {
        this.insertMessageInternal({
          from_agent_id: input.agent_id,
          to: "ALL",
          priority: "FREEZE",
          subject: nextFrozen ? "MERGE FREEZE ACTIVATED" : "MERGE FREEZE LIFTED",
          body: nextAnnouncement || (nextFrozen ? "All PR merges are frozen." : "Merges resumed."),
          now
        });
      } else if (input.announcement) {
        this.insertMessageInternal({
          from_agent_id: input.agent_id,
          to: "ALL",
          priority: "ACTION_REQUIRED",
          subject: `Contest Update (${nextPhase})`,
          body: nextAnnouncement,
          now
        });
      }

      return { ok: true, contest_state: this.getContestState() };
    });

    if (result.ok) {
      this.emitChange("contest_state_updated", result.contest_state);
    }
    return result;
  }

  public getAgent(agentId: string): AgentRecord | null {
    return this.getAgentRaw(agentId);
  }

  public autoAssignRole(input: {
    laptop_id: string;
    preferred_role?: string;
    force_full_scope?: boolean;
  }): RoleAssignment {
    const laptopId = sanitizeLaptopId(input.laptop_id);
    const now = Date.now();

    const assigned = this.db.immediate(() => {
      if (!input.preferred_role) {
        const existingRow = this.db.db
          .prepare("SELECT * FROM agents WHERE laptop_id = ? ORDER BY registered_at ASC LIMIT 1")
          .get(laptopId) as Record<string, unknown> | undefined;
        if (existingRow) {
          const existing = this.mapAgent(existingRow);
          return {
            laptop_id: existing.laptop_id,
            agent_id: existing.agent_id,
            role: existing.role,
            allowed_paths: existing.allowed_paths
          };
        }
      }

      const takenRoles = new Set(
        (this.db.db.prepare("SELECT DISTINCT role FROM agents").all() as Array<{ role: string }>).map((r) => r.role)
      );

      let chosenRole = input.preferred_role?.trim().toLowerCase() || "";
      let chosenPaths: string[] = [];

      if (chosenRole) {
        const matched = DEFAULT_ROLE_SLOTS.find((s) => s.role === chosenRole);
        chosenPaths = input.force_full_scope
          ? ["**"]
          : matched
            ? [...matched.allowed_paths]
            : [`${chosenRole}/**`, "docs/**"];
      } else {
        const nextSlot = DEFAULT_ROLE_SLOTS.find((s) => s.role !== "orchestrator" && !takenRoles.has(s.role));
        if (nextSlot) {
          chosenRole = nextSlot.role;
          chosenPaths = input.force_full_scope ? ["**"] : [...nextSlot.allowed_paths];
        } else {
          const count = (this.db.db.prepare("SELECT COUNT(*) AS cnt FROM agents").get() as { cnt: number }).cnt;
          chosenRole = `worker-${count + 1}`;
          chosenPaths = ["**"];
        }
      }

      const agentId = `${chosenRole}-${laptopId}`;
      this.db.db
        .prepare(
          `INSERT INTO agents (
            agent_id, laptop_id, role, allowed_paths, capabilities,
            max_concurrent_tasks, status, last_heartbeat_at, registered_at
          ) VALUES (?, ?, ?, ?, ?, 4, 'ONLINE', ?, ?)
          ON CONFLICT(agent_id) DO UPDATE SET
            role = excluded.role,
            allowed_paths = excluded.allowed_paths,
            status = 'ONLINE',
            last_heartbeat_at = excluded.last_heartbeat_at`
        )
        .run(
          agentId,
          laptopId,
          chosenRole,
          JSON.stringify(normalizePaths(chosenPaths)),
          JSON.stringify([chosenRole]),
          now,
          now
        );

      return {
        laptop_id: laptopId,
        agent_id: agentId,
        role: chosenRole,
        allowed_paths: normalizePaths(chosenPaths)
      };
    });

    this.emitChange("agent_auto_assigned", assigned);
    return assigned;
  }
}
