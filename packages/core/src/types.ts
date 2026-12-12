export type AgentStatus = "ONLINE" | "BUSY" | "IDLE" | "STALE" | "OFFLINE";

export type TaskPriority = "CRITICAL" | "HIGH" | "MEDIUM" | "LOW";

export type TaskDifficulty = "TRIVIAL" | "SIMPLE" | "MEDIUM" | "HARD" | "ARCHITECTURAL";

export type TaskStatus = "OPEN" | "CLAIMED" | "READY_FOR_MERGE" | "MERGED" | "KILLED";

export type MessagePriority = "INFO" | "ACTION_REQUIRED" | "KILL_SIGNAL" | "FREEZE";

export type DecisionStatus = "OPEN" | "ANSWERED";

export type ConnectivityMode = "offline" | "lan" | "cloudflare" | "ssh-reverse" | "tailscale";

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

export interface AgentRecord {
  agent_id: string;
  laptop_id: string;
  role: string;
  allowed_paths: string[];
  capabilities: string[];
  max_concurrent_tasks: number;
  status: AgentStatus;
  current_task_id: string | null;
  free_ram_mb: number | null;
  active_subagents: number;
  last_heartbeat_at: number;
  registered_at: number;
}

export interface VerificationProof {
  commands_run: string[];
  tests_passed: boolean;
  build_passed: boolean;
  visual_or_artifact_verified: boolean;
  notes: string;
}

export interface TaskRecord {
  task_id: string;
  title: string;
  description: string;
  owner_role: string;
  scope_paths: string[];
  priority: TaskPriority;
  difficulty: TaskDifficulty;
  recommended_app: CodingAppId | null;
  recommended_model: string | null;
  status: TaskStatus;
  depends_on: string[];
  acceptance_criteria: string[];
  claimed_by: string | null;
  claimed_at: number | null;
  branch_name: string | null;
  pr_number: number | null;
  pr_url: string | null;
  base_commit_sha: string | null;
  verification_proof: VerificationProof | null;
  facts_version_checked: number | null;
  handoff_notes: string | null;
  kill_reason: string | null;
  created_at: number;
  updated_at: number;
}

export interface LockRecord {
  lock_id: string;
  agent_id: string;
  laptop_id: string;
  task_id: string | null;
  path_pattern: string;
  reason: string;
  acquired_at: number;
  expires_at: number;
}

export interface KilledFeatureRecord {
  id: string;
  feature_or_task_id: string;
  killed_by: string;
  reason: string;
  affected_paths: string[];
  killed_at: number;
}

export interface MessageRecord {
  message_id: string;
  from_agent_id: string;
  target: string;
  priority: MessagePriority;
  subject: string;
  body: string;
  created_at: number;
  read?: boolean;
}

export interface DecisionQuestion {
  id: number;
  question: string;
  expected_format: string;
}

export interface DecisionRecord {
  decision_id: string;
  from_agent_id: string;
  target: string;
  questions: DecisionQuestion[];
  blocking_task_id: string | null;
  status: DecisionStatus;
  responder_id: string | null;
  compact_answer: string | null;
  parsed_answers: Record<string, string> | null;
  created_at: number;
  answered_at: number | null;
}

export interface FactRecord {
  namespace: string;
  key: string;
  value: unknown;
  source_file: string | null;
  rationale: string;
  updated_by: string;
  version: number;
  updated_at: number;
}

export interface ContestStateRecord {
  phase: string;
  merge_freeze_at: string | null;
  is_frozen: boolean;
  auto_merge_enabled: boolean;
  latest_main_sha: string;
  latest_main_summary: string;
  latest_main_changed_paths: string[];
  facts_version: number;
  announcement: string;
  orchestrator_id: string;
  orchestrator_lease_until: number;
  updated_at: number;
}

export interface ValidationIssue {
  code:
    | "OUT_OF_SCOPE"
    | "LOCK_CONFLICT"
    | "TASK_KILLED"
    | "PATH_KILLED"
    | "STALE_BASE"
    | "UNKNOWN_AGENT"
    | "UNKNOWN_TASK";
  message: string;
  details?: Record<string, unknown>;
}

export interface ValidateChangesResult {
  valid: boolean;
  issues: ValidationIssue[];
  latest_main_sha: string;
  facts_version: number;
}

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
  worker_token: string | null;
  hmac_secret: string | null;
  assigned_agent_id: string | null;
  assigned_role: string | null;
  allowed_paths: string[];
  rejection_reason: string | null;
  created_at: number;
  decided_at: number | null;
}

export interface JudgeDeduction {
  item: string;
  points: number;
  where: string;
  reason: string;
  fix: string;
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
  deductions: JudgeDeduction[];
  status: "QUEUED" | "RUNNING" | "COMPLETED" | "FAILED";
  created_at: number;
  completed_at: number | null;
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

export interface CliCheckResult {
  id: CliAdapterId;
  name: string;
  installed: boolean;
  path: string | null;
  version: string | null;
  models: string[];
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

export interface DoctorCheckItem {
  id: string;
  label: string;
  category: "core" | "coding-app" | "ai-cli" | "network";
  status: "ok" | "warn" | "missing";
  version: string | null;
  detail: string;
  fixHint: string | null;
}

export interface DoctorReport {
  checkedAt: number;
  platform: NodeJS.Platform;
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

export interface SwarmStatusSnapshot {
  contest_state: ContestStateRecord;
  laptops: LaptopSummary[];
  agents: AgentRecord[];
  active_tasks: TaskRecord[];
  recent_merged_or_killed: TaskRecord[];
  active_locks: LockRecord[];
  open_decisions: DecisionRecord[];
  killed_features: KilledFeatureRecord[];
  pending_pairings: PairingRequestRecord[];
  approved_workers: PairingRequestRecord[];
  judge_runs: JudgeRunRecord[];
  pipeline: StoredPipelineSession | null;
  server_memory_mb: number;
}

export interface HostStartOptions {
  sessionName: string;
  repoUrl: string;
  localRepoPath?: string;
  readmeContent?: string;
  projectDescription?: string;
  pipeline: PipelineConfig;
  connectivityMode: ConnectivityMode;
  sshConfig?: SshTunnelConfig;
  tailscaleIp?: string;
  port?: number;
  approvalPolicy: ApprovalPolicy;
  pin?: string;
  githubToken?: string;
  primaryCodingApp?: CodingAppId;
  openCodingAppOnLaunch?: boolean;
  externalIdes?: ExternalIdeId[];
  orchestratorCli?: {
    enabled: boolean;
    adapter: CliAdapterId;
    model?: string;
    customCommand?: string;
    autoStart?: boolean;
  };
  scaffoldBrief?: boolean;
}

export interface WorkerJoinOptions {
  inviteCode?: string;
  sshLocalConfig?: SshTunnelConfig;
  workDir: string;
  executionMode?: WorkerExecutionMode;
  codingApp?: CodingAppId;
  autoRunWithAppCli?: boolean;
  cliAdapter: CliAdapterId;
  customCliCommand?: string;
  model?: string;
  pin?: string;
  preferredRole?: string;
  reserveRamMb?: number;
  slotRamMb?: number;
  maxSlots?: number | "auto";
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
  priority: TaskPriority;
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
  taskStatus: TaskStatus | null;
  changedFilesCount: number;
  changedFiles: string[];
}

export interface OfflineStartOptions {
  sessionName: string;
  projectSource: "local" | "github";
  localRepoPath: string;
  repoUrl?: string;
  autoInitGit?: boolean;
  readmeContent?: string;
  projectDescription?: string;
  pipeline: PipelineConfig;
  primaryCodingApp?: CodingAppId;
  openCodingAppOnLaunch?: boolean;
  enabledApps?: CodingAppId[];
  enabledClis?: CliAdapterId[];
  autoLaunchOrchestratorCli?: boolean;
  orchestratorCliAdapter?: CliAdapterId;
  orchestratorCliModel?: string;
  orchestratorCustomCommand?: string;
  maxSubagents?: number | "auto";
  reserveRamMb?: number;
  slotRamMb?: number;
  port?: number;
}
