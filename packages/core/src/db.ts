import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

/**
 * SQLite WAL persistence backed by Node's built-in `node:sqlite` (`DatabaseSync`)
 * so SwarmHub requires zero native C++ compilation on Windows or Linux.
 */
export class SwarmDatabase {
  public readonly db: DatabaseSync;
  private txDepth = 0;
  private savepointSeq = 0;

  constructor(dbPath: string) {
    if (dbPath !== ":memory:") {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA busy_timeout = 5000;
      PRAGMA foreign_keys = ON;
      PRAGMA temp_store = MEMORY;
    `);
    this.migrate();
  }

  /**
   * Executes `fn` inside an atomic `BEGIN IMMEDIATE` transaction (or nested SAVEPOINT),
   * guaranteeing strict serialization across concurrent callers.
   */
  public immediate<T>(fn: () => T): T {
    const isOuter = this.txDepth === 0;
    const spName = isOuter ? "" : `sp_${++this.savepointSeq}`;

    if (isOuter) {
      this.db.exec("BEGIN IMMEDIATE");
    } else {
      this.db.exec(`SAVEPOINT ${spName}`);
    }
    this.txDepth += 1;

    try {
      const result = fn();
      if (isOuter) {
        this.db.exec("COMMIT");
      } else {
        this.db.exec(`RELEASE SAVEPOINT ${spName}`);
      }
      return result;
    } catch (err) {
      try {
        if (isOuter) {
          this.db.exec("ROLLBACK");
        } else {
          this.db.exec(`ROLLBACK TO SAVEPOINT ${spName}`);
          this.db.exec(`RELEASE SAVEPOINT ${spName}`);
        }
      } catch {
        // Ignore rollback errors if connection already aborted
      }
      throw err;
    } finally {
      this.txDepth -= 1;
    }
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS agents (
        agent_id TEXT PRIMARY KEY,
        laptop_id TEXT NOT NULL,
        role TEXT NOT NULL,
        allowed_paths TEXT NOT NULL,
        capabilities TEXT NOT NULL,
        max_concurrent_tasks INTEGER NOT NULL DEFAULT 1,
        status TEXT NOT NULL DEFAULT 'ONLINE',
        current_task_id TEXT,
        free_ram_mb INTEGER,
        active_subagents INTEGER NOT NULL DEFAULT 0,
        last_heartbeat_at INTEGER NOT NULL,
        registered_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS tasks (
        task_id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        description TEXT NOT NULL,
        owner_role TEXT NOT NULL,
        scope_paths TEXT NOT NULL,
        priority TEXT NOT NULL DEFAULT 'MEDIUM',
        difficulty TEXT NOT NULL DEFAULT 'MEDIUM',
        recommended_app TEXT,
        recommended_model TEXT,
        status TEXT NOT NULL DEFAULT 'OPEN',
        depends_on TEXT NOT NULL DEFAULT '[]',
        acceptance_criteria TEXT NOT NULL DEFAULT '[]',
        claimed_by TEXT,
        claimed_at INTEGER,
        branch_name TEXT,
        pr_number INTEGER,
        pr_url TEXT,
        base_commit_sha TEXT,
        verification_proof TEXT,
        facts_version_checked INTEGER,
        handoff_notes TEXT,
        kill_reason TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status);
      CREATE INDEX IF NOT EXISTS idx_tasks_owner_role ON tasks(owner_role);

      CREATE TABLE IF NOT EXISTS locks (
        lock_id TEXT PRIMARY KEY,
        agent_id TEXT NOT NULL,
        laptop_id TEXT NOT NULL,
        task_id TEXT,
        path_pattern TEXT NOT NULL,
        reason TEXT NOT NULL,
        acquired_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_locks_expires ON locks(expires_at);
      CREATE INDEX IF NOT EXISTS idx_locks_agent ON locks(agent_id);

      CREATE TABLE IF NOT EXISTS killed_features (
        id TEXT PRIMARY KEY,
        feature_or_task_id TEXT NOT NULL,
        killed_by TEXT NOT NULL,
        reason TEXT NOT NULL,
        affected_paths TEXT NOT NULL,
        killed_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS messages (
        message_id TEXT PRIMARY KEY,
        from_agent_id TEXT NOT NULL,
        target TEXT NOT NULL,
        priority TEXT NOT NULL,
        subject TEXT NOT NULL,
        body TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_messages_created ON messages(created_at DESC);

      CREATE TABLE IF NOT EXISTS message_reads (
        message_id TEXT NOT NULL,
        agent_id TEXT NOT NULL,
        read_at INTEGER NOT NULL,
        PRIMARY KEY (message_id, agent_id),
        FOREIGN KEY (message_id) REFERENCES messages(message_id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS decisions (
        decision_id TEXT PRIMARY KEY,
        from_agent_id TEXT NOT NULL,
        target TEXT NOT NULL,
        questions TEXT NOT NULL,
        blocking_task_id TEXT,
        status TEXT NOT NULL DEFAULT 'OPEN',
        responder_id TEXT,
        compact_answer TEXT,
        parsed_answers TEXT,
        created_at INTEGER NOT NULL,
        answered_at INTEGER
      );

      CREATE INDEX IF NOT EXISTS idx_decisions_status ON decisions(status);

      CREATE TABLE IF NOT EXISTS facts (
        namespace TEXT NOT NULL,
        key TEXT NOT NULL,
        value TEXT NOT NULL,
        source_file TEXT,
        rationale TEXT NOT NULL,
        updated_by TEXT NOT NULL,
        version INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (namespace, key)
      );

      CREATE TABLE IF NOT EXISTS contest_state (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        phase TEXT NOT NULL DEFAULT 'BUILD',
        merge_freeze_at TEXT,
        is_frozen INTEGER NOT NULL DEFAULT 0,
        auto_merge_enabled INTEGER NOT NULL DEFAULT 0,
        latest_main_sha TEXT NOT NULL DEFAULT '',
        latest_main_summary TEXT NOT NULL DEFAULT '',
        latest_main_changed_paths TEXT NOT NULL DEFAULT '[]',
        facts_version INTEGER NOT NULL DEFAULT 0,
        announcement TEXT NOT NULL DEFAULT '',
        orchestrator_id TEXT NOT NULL DEFAULT '',
        orchestrator_lease_until INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS pairing_requests (
        request_id TEXT PRIMARY KEY,
        laptop_id TEXT NOT NULL,
        hostname TEXT NOT NULL,
        os TEXT NOT NULL,
        cpus INTEGER NOT NULL DEFAULT 1,
        total_ram_mb INTEGER NOT NULL DEFAULT 0,
        free_ram_mb INTEGER NOT NULL DEFAULT 0,
        detected_clis TEXT NOT NULL DEFAULT '[]',
        github_login TEXT,
        preferred_role TEXT,
        status TEXT NOT NULL DEFAULT 'PENDING',
        worker_token TEXT,
        hmac_secret TEXT,
        assigned_agent_id TEXT,
        assigned_role TEXT,
        allowed_paths TEXT NOT NULL DEFAULT '["**"]',
        rejection_reason TEXT,
        created_at INTEGER NOT NULL,
        decided_at INTEGER
      );

      CREATE INDEX IF NOT EXISTS idx_pairing_status ON pairing_requests(status);

      CREATE TABLE IF NOT EXISTS pipeline_config (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        session_name TEXT NOT NULL DEFAULT 'SwarmHub Session',
        repo_url TEXT NOT NULL DEFAULT '',
        repo_owner TEXT NOT NULL DEFAULT '',
        repo_name TEXT NOT NULL DEFAULT '',
        local_repo_path TEXT NOT NULL DEFAULT '',
        readme_content TEXT NOT NULL DEFAULT '',
        project_description TEXT NOT NULL DEFAULT '',
        config_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS judge_runs (
        run_id TEXT PRIMARY KEY,
        round TEXT NOT NULL,
        pr_number INTEGER NOT NULL,
        task_id TEXT,
        label TEXT NOT NULL,
        agent_id TEXT NOT NULL,
        model TEXT NOT NULL DEFAULT 'default',
        score REAL,
        passed INTEGER,
        summary TEXT NOT NULL DEFAULT '',
        deductions_json TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL DEFAULT 'QUEUED',
        created_at INTEGER NOT NULL,
        completed_at INTEGER
      );

      CREATE INDEX IF NOT EXISTS idx_judge_round ON judge_runs(round, pr_number);

      CREATE TABLE IF NOT EXISTS runner_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        agent_id TEXT NOT NULL,
        slot INTEGER NOT NULL DEFAULT 0,
        job_id TEXT NOT NULL,
        stream TEXT NOT NULL DEFAULT 'stdout',
        line TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_runner_logs_job ON runner_logs(job_id, id);
    `);

    this.ensureColumn("tasks", "difficulty", "TEXT NOT NULL DEFAULT 'MEDIUM'");
    this.ensureColumn("tasks", "recommended_app", "TEXT");
    this.ensureColumn("tasks", "recommended_model", "TEXT");

    const now = Date.now();
    this.db
      .prepare(
        `INSERT OR IGNORE INTO contest_state (
          id, phase, is_frozen, auto_merge_enabled, latest_main_sha,
          latest_main_summary, latest_main_changed_paths, facts_version, announcement,
          orchestrator_id, orchestrator_lease_until, updated_at
        ) VALUES (1, 'BUILD', 0, 0, '', '', '[]', 0, '', '', 0, ?)`
      )
      .run(now);
  }

  private ensureColumn(table: string, column: string, definition: string): void {
    const cols = this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === column)) {
      this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
  }

  public close(): void {
    this.db.close();
  }
}
