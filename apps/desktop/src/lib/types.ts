export type ConnectivityMode = "offline" | "lan" | "cloudflare" | "ssh-reverse" | "tailscale";
export type TaskDifficulty = "TRIVIAL" | "SIMPLE" | "MEDIUM" | "HARD" | "ARCHITECTURAL";
export type ApprovalPolicy = "manual" | "pin" | "github-collaborator";
export type PipelinePreset = "full-swarm" | "fast-mode" | "review-only" | "custom";
export type PipelineStageId = "spec" | "plan" | "build" | "review" | "merge";
export type CliAdapterId =
  | "agy"
  | "kiro-cli"
  | "codex"
  | "claude"
  | "gemini"
  | "cursor-agent"
  | "opencode"
  | "custom";

export type CodingAppId = "antigravity" | "kiro-crew" | "codex" | "claude-code" | "cursor";

export type WorkerExecutionMode = "coding-app" | "headless-cli";

export type ExternalIdeId = "antigravity" | "kiro" | "codex" | "claude" | "cursor";

export interface PipelineStageConfig {
  id: PipelineStageId;
  label: string;
  enabled: boolean;
  rules: string;
}

export interface PipelineConfig {
  preset: PipelinePreset;
  stages: PipelineStageConfig[];
  judgeCount: number;
  scoreThreshold: number;
  maxRetries: number;
  autoMerge: boolean;
  testCommand: string;
  reserveRamMb: number;
  slotRamMb: number;
}

export interface SshTunnelConfig {
  host: string;
  port?: number;
  user?: string;
  keyPath?: string;
  sshConfigHost?: string;
  remoteBindHost?: string;
  remotePort?: number;
  publicBaseUrl?: string;
  remoteHubPort?: number;
}

export interface DoctorCheckItem {
  id: string;
  label: string;
  category: "core" | "coding-app" | "ai-cli" | "network";
  status: "ok" | "warn" | "missing";
  version: string | null;
  detail: string;
  fixHint: string | null;
}

export interface CodingAppCheckResult {
  id: CodingAppId;
  name: string;
  primary: boolean;
  appInstalled: boolean;
  appPath: string | null;
  cliAdapter: CliAdapterId | null;
  cliInstalled: boolean;
  cliPath: string | null;
  mcpConfigPath: string;
  launchHint: string;
}

export interface CliCheckResult {
  id: CliAdapterId;
  name: string;
  installed: boolean;
  path: string | null;
  version: string | null;
  models: string[];
}

export interface DoctorReport {
  checkedAt: number;
  platform: string;
  arch: string;
  hostname: string;
  cpus: number;
  totalRamMb: number;
  freeRamMb: number;
  githubUser: string | null;
  checks: DoctorCheckItem[];
  installedApps: CodingAppCheckResult[];
  installedClis: CliCheckResult[];
  readyForHost: boolean;
  readyForWorker: boolean;
}

export interface NetworkInterfacesSummary {
  preferred: string;
  tailscale: string | null;
  zerotier: string | null;
  lan: string[];
}

export interface DiscoveredHub {
  magic: "SWARMHUB_HERE_V2";
  sessionName: string;
  hubUrl: string;
  inviteCode: string;
  repo: string;
  connectivityMode: ConnectivityMode;
  workersOnline: number;
  hostOs: string;
  port: number;
  discoveredAt: number;
}

export interface RunnerLogEntry {
  id?: number;
  agent_id: string;
  slot: number;
  job_id: string;
  stream: "stdout" | "stderr" | "system";
  line: string;
  created_at: number;
}

export interface PairingRequestRecord {
  request_id: string;
  laptop_id: string;
  hostname: string;
  os: string;
  cpus: number;
  total_ram_mb: number;
  free_ram_mb: number;
  detected_clis: string[];
  github_login: string | null;
  preferred_role: string | null;
  status: "PENDING" | "APPROVED" | "REJECTED";
  assigned_agent_id: string | null;
  assigned_role: string | null;
  rejection_reason: string | null;
  created_at: number;
}

export interface TaskRecord {
  task_id: string;
  title: string;
  description: string;
  owner_role: string;
  scope_paths: string[];
  priority: "CRITICAL" | "HIGH" | "MEDIUM" | "LOW";
  difficulty: TaskDifficulty;
  recommended_app: CodingAppId | null;
  recommended_model: string | null;
  status: "OPEN" | "CLAIMED" | "READY_FOR_MERGE" | "MERGED" | "KILLED";
  claimed_by: string | null;
  branch_name: string | null;
  pr_number: number | null;
  pr_url: string | null;
  kill_reason: string | null;
  created_at: number;
  updated_at: number;
}

export interface AgentRecord {
  agent_id: string;
  laptop_id: string;
  role: string;
  allowed_paths: string[];
  capabilities: string[];
  max_concurrent_tasks: number;
  status: "ONLINE" | "BUSY" | "IDLE" | "STALE" | "OFFLINE";
  current_task_id: string | null;
  free_ram_mb: number | null;
  active_subagents: number;
  last_heartbeat_at: number;
}

export interface LockRecord {
  lock_id: string;
  agent_id: string;
  laptop_id: string;
  task_id: string | null;
  path_pattern: string;
  reason: string;
  expires_at: number;
}

export interface DecisionRecord {
  decision_id: string;
  from_agent_id: string;
  target: string;
  questions: Array<{ id: number; question: string; expected_format: string }>;
  blocking_task_id: string | null;
  status: "OPEN" | "ANSWERED";
  compact_answer: string | null;
  created_at: number;
}

export interface FactRecord {
  namespace: string;
  key: string;
  value: unknown;
  source_file: string | null;
  rationale: string;
  updated_by: string;
  version: number;
}

export interface JudgeRunRecord {
  run_id: string;
  round: string;
  pr_number: number;
  task_id: string | null;
  label: string;
  agent_id: string;
  model: string;
  score: number | null;
  passed: boolean | null;
  summary: string;
  deductions: Array<{ item: string; points: number; where: string; reason: string; fix: string }>;
  status: "QUEUED" | "RUNNING" | "COMPLETED" | "FAILED";
}

export interface LaptopSummary {
  laptop_id: string;
  free_ram_mb: number | null;
  online_agents: number;
  active_subagents: number;
  os?: string;
  cpus?: number;
  total_ram_mb?: number;
  detected_clis?: string[];
  github_login?: string | null;
}

export interface StoredPipelineSession {
  session_name: string;
  repo_url: string;
  repo_owner: string;
  repo_name: string;
  local_repo_path: string;
  readme_content: string;
  project_description: string;
  config: PipelineConfig;
  updated_at: number;
}

export interface SwarmStatusSnapshot {
  contest_state: {
    phase: string;
    is_frozen: boolean;
    auto_merge_enabled: boolean;
    latest_main_sha: string;
    latest_main_summary: string;
    facts_version: number;
    announcement: string;
    orchestrator_id: string;
  };
  laptops: LaptopSummary[];
  agents: AgentRecord[];
  active_tasks: TaskRecord[];
  recent_merged_or_killed: TaskRecord[];
  active_locks: LockRecord[];
  open_decisions: DecisionRecord[];
  killed_features: Array<{ id: string; feature_or_task_id: string; reason: string }>;
  pending_pairings: PairingRequestRecord[];
  approved_workers: PairingRequestRecord[];
  judge_runs: JudgeRunRecord[];
  pipeline: StoredPipelineSession | null;
  server_memory_mb: number;
}

export interface OrchestratorCliState {
  running: boolean;
  adapter: CliAdapterId | null;
  model: string | null;
  startedAt: number | null;
  exitCode: number | null;
  logs: RunnerLogEntry[];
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
  activeSlots: Array<{
    slot: number;
    jobId: string;
    subAgentId: string;
    role: string;
    model: string;
    startedAt: number;
    worktreePath: string;
  }>;
}

export type LocalSubagentStatus =
  | "STARTING"
  | "RUNNING"
  | "AWAITING_GUI"
  | "COMPLETED"
  | "FAILED"
  | "STOPPED";

export interface LocalSubagentRecord {
  subagent_id: string;
  agent_id: string;
  role: string;
  task_id: string | null;
  difficulty: TaskDifficulty;
  priority: "CRITICAL" | "HIGH" | "MEDIUM" | "LOW";
  coding_app: CodingAppId | null;
  cli_adapter: CliAdapterId | null;
  model: string | null;
  mode: "auto-cli" | "gui-only";
  status: LocalSubagentStatus;
  worktree_path: string;
  branch_name: string;
  scope_paths: string[];
  started_at: number;
  completed_at: number | null;
  exit_code: number | null;
  last_error: string | null;
  logs_tail?: RunnerLogEntry[];
}

export interface LocalCapabilityApp {
  id: CodingAppId;
  name: string;
  enabled: boolean;
  appInstalled: boolean;
  appPath: string | null;
  cliAdapter: CliAdapterId | null;
  cliInstalled: boolean;
  cliPath: string | null;
  models: string[];
}

export interface LocalCapabilitiesReport {
  repoDir: string;
  baseBranch: string;
  headSha: string;
  remoteUrl: string;
  freeRamMb: number;
  totalRamMb: number;
  reserveRamMb: number;
  slotRamMb: number;
  maxSubagents: number | "auto";
  effectiveMaxSlots: number;
  activeCount: number;
  allowedSlotsNow: number;
  apps: LocalCapabilityApp[];
  clis: CliCheckResult[];
}

export interface LocalWorktreeSummary {
  path: string;
  branch: string;
  head: string;
  isMain: boolean;
  taskId: string | null;
  taskTitle: string | null;
  taskStatus: "OPEN" | "CLAIMED" | "READY_FOR_MERGE" | "MERGED" | "KILLED" | null;
  changedFilesCount: number;
  changedFiles: string[];
}

export interface WorktreeDetailedDiff {
  branch: string;
  base_commit_sha: string;
  changed_files: string[];
  stat: string;
  diff_preview: string;
}

export interface ControlSnapshot {
  mode: "idle" | "offline" | "host" | "worker";
  offline: {
    sessionName: string;
    localRepoPath: string;
    repoUrl: string;
    baseBranch: string;
    headSha: string;
    remoteUrl: string;
    localUrl: string;
    primaryCodingApp: CodingAppId;
    enabledApps: CodingAppId[];
    autoMerge: boolean;
    snapshot: SwarmStatusSnapshot;
    orchestratorCli: OrchestratorCliState;
    capabilities: LocalCapabilitiesReport | null;
    subagents: LocalSubagentRecord[];
    worktrees: LocalWorktreeSummary[];
    logs: RunnerLogEntry[];
  } | null;
  host: {
    sessionName: string;
    connectivityMode: ConnectivityMode;
    approvalPolicy: ApprovalPolicy;
    localUrl: string;
    reachableUrl: string;
    inviteCode: string;
    pairingCode: string;
    pin: string | null;
    tunnelActive: boolean;
    snapshot: SwarmStatusSnapshot;
    orchestratorCli: OrchestratorCliState;
    logs: RunnerLogEntry[];
  } | null;
  worker: {
    pairing: {
      state: "IDLE" | "PAIRING" | "AWAITING_APPROVAL" | "RUNNING" | "REJECTED" | "ERROR";
      hubUrl: string;
      requestId: string | null;
      error: string | null;
      assignedAgentId: string | null;
      assignedRole: string | null;
      repoUrl: string | null;
    };
    runner: WorkerRunnerSnapshot | null;
    logs: RunnerLogEntry[];
  } | null;
}

export interface GitHubRepoItem {
  nameWithOwner: string;
  url: string;
  description: string;
  isPrivate: boolean;
  updatedAt: string;
}

export interface PullRequestSummary {
  number: number;
  title: string;
  url: string;
  headRefName: string;
  headRefOid: string;
  state: string;
  author: string;
  files: string[];
}
