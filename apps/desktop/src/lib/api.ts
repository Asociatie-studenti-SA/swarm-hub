import type {
  ApprovalPolicy,
  CliAdapterId,
  CodingAppId,
  ConnectivityMode,
  ControlSnapshot,
  DiscoveredHub,
  DoctorReport,
  ExternalIdeId,
  GitHubRepoItem,
  NetworkInterfacesSummary,
  PipelineConfig,
  PullRequestSummary,
  RunnerLogEntry,
  SshTunnelConfig,
  WorkerExecutionMode
} from "./types";

interface ControlConn {
  baseUrl: string;
  token: string;
}

let cachedConn: ControlConn | null = null;

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && Boolean((window as unknown as Record<string, unknown>).__TAURI_INTERNALS__);
}

export async function getControlConnection(): Promise<ControlConn> {
  if (cachedConn) return cachedConn;
  if (isTauriRuntime()) {
    const { invoke } = await import("@tauri-apps/api/core");
    const res = await invoke<{ base_url: string; token: string }>("get_control_connection");
    cachedConn = { baseUrl: res.base_url.replace(/\/+$/, ""), token: res.token };
    return cachedConn;
  }
  const envUrl = (import.meta.env.VITE_CONTROL_URL as string | undefined) || "http://127.0.0.1:47870";
  const envTok = (import.meta.env.VITE_CONTROL_TOKEN as string | undefined) || "dev-local-token";
  cachedConn = { baseUrl: envUrl.replace(/\/+$/, ""), token: envTok };
  return cachedConn;
}

async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const conn = await getControlConnection();
  const res = await fetch(`${conn.baseUrl}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      "X-Control-Token": conn.token,
      ...(init.headers || {})
    }
  });
  const text = await res.text();
  const data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  if (!res.ok || data.ok === false) {
    throw new Error(String(data.error || `HTTP ${res.status}`));
  }
  return data as T;
}

export async function pickFolderNative(fallbackPrompt?: string): Promise<string | null> {
  if (isTauriRuntime()) {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const selected = await open({ directory: true, multiple: false });
    return typeof selected === "string" ? selected : null;
  }
  if (fallbackPrompt) {
    const val = window.prompt(fallbackPrompt);
    return val ? val.trim() : null;
  }
  return null;
}

export async function openExternalUrl(url: string): Promise<void> {
  if (isTauriRuntime()) {
    const { openUrl } = await import("@tauri-apps/plugin-opener");
    await openUrl(url);
    return;
  }
  window.open(url, "_blank", "noopener,noreferrer");
}

export async function launchGhLoginTerminal(): Promise<void> {
  if (isTauriRuntime()) {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("launch_gh_login_terminal");
    return;
  }
  window.alert("Run in your terminal:\n\ngh auth login && gh auth setup-git");
}

export const controlApi = {
  getState: () => apiFetch<ControlSnapshot>("/control/state"),
  getDoctor: () => apiFetch<DoctorReport>("/control/doctor"),
  getNetworks: () => apiFetch<NetworkInterfacesSummary>("/control/networks"),
  scanLanHubs: () => apiFetch<{ ok: true; hubs: DiscoveredHub[] }>("/control/lan/scan"),
  listGitHubRepos: () => apiFetch<{ ok: true; repos: GitHubRepoItem[] }>("/control/github/repos"),
  createGitHubRepo: (body: { name: string; description?: string; isPrivate?: boolean }) =>
    apiFetch<{ ok: true; repo: { url: string; nameWithOwner: string } }>("/control/github/repos", {
      method: "POST",
      body: JSON.stringify(body)
    }),
  fetchReadme: (body: { repoUrl?: string; localPath?: string }) =>
    apiFetch<{ ok: true; content: string }>("/control/github/readme", {
      method: "POST",
      body: JSON.stringify(body)
    }),
  getLocalGitInfo: (localPath: string) =>
    apiFetch<{ ok: true; remoteUrl: string; readmeContent: string }>("/control/local/git-info", {
      method: "POST",
      body: JSON.stringify({ localPath })
    }),
  startHost: (body: {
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
  }) =>
    apiFetch<{ ok: true; state: ControlSnapshot }>("/control/host/start", {
      method: "POST",
      body: JSON.stringify(body)
    }),
  stopHost: () => apiFetch<{ ok: true; state: ControlSnapshot }>("/control/host/stop", { method: "POST" }),
  joinWorker: (body: {
    inviteCode: string;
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
    maxSlots?: number | "auto";
  }) =>
    apiFetch<{ ok: true; state: ControlSnapshot }>("/control/worker/join", {
      method: "POST",
      body: JSON.stringify(body)
    }),
  launchCodingApp: (appId: CodingAppId, workspaceDir?: string) =>
    apiFetch<{ ok: boolean; appLaunched: boolean; message: string; workspaceDir: string }>("/control/app/launch", {
      method: "POST",
      body: JSON.stringify({ appId, workspaceDir })
    }),
  updateWorkerSettings: (body: { reserveRamMb?: number; maxSlots?: number | "auto"; paused?: boolean }) =>
    apiFetch<{ ok: true }>("/control/worker/settings", {
      method: "POST",
      body: JSON.stringify(body)
    }),
  stopWorker: () => apiFetch<{ ok: true; state: ControlSnapshot }>("/control/worker/stop", { method: "POST" }),

  // Host Mission Control proxied APIs
  approvePairing: (requestId: string, role?: string) =>
    apiFetch<{ ok: true }>(`/control/host/api/pair/${encodeURIComponent(requestId)}/approve`, {
      method: "POST",
      body: JSON.stringify({ role })
    }),
  rejectPairing: (requestId: string, reason?: string) =>
    apiFetch<{ ok: true }>(`/control/host/api/pair/${encodeURIComponent(requestId)}/reject`, {
      method: "POST",
      body: JSON.stringify({ reason })
    }),
  createTask: (body: {
    title: string;
    description: string;
    owner_role: string;
    scope_paths: string[];
    priority: "CRITICAL" | "HIGH" | "MEDIUM" | "LOW";
  }) =>
    apiFetch<{ ok: true }>("/control/host/api/tasks", {
      method: "POST",
      body: JSON.stringify(body)
    }),
  dispatchTask: (body: { taskId?: string; targetAgentId?: string; model?: string; prompt?: string }) =>
    apiFetch<{ ok: true; jobId: string; targetAgentId: string }>("/control/host/api/dispatch", {
      method: "POST",
      body: JSON.stringify(body)
    }),
  redoTask: (taskId: string, feedback: string) =>
    apiFetch<{ ok: true }>(`/control/host/api/tasks/${encodeURIComponent(taskId)}/redo`, {
      method: "POST",
      body: JSON.stringify({ feedback })
    }),
  killTask: (taskId: string, reason: string) =>
    apiFetch<{ ok: true }>(`/control/host/api/tasks/${encodeURIComponent(taskId)}/kill`, {
      method: "POST",
      body: JSON.stringify({ reason })
    }),
  launchJudges: (body: { prNumber: number; taskId?: string; judgeCount?: number; testCommand?: string }) =>
    apiFetch<{ ok: true }>("/control/host/api/judge/launch", {
      method: "POST",
      body: JSON.stringify(body)
    }),
  answerDecision: (decisionId: string, compact_answer: string) =>
    apiFetch<{ ok: true }>(`/control/host/api/decisions/${encodeURIComponent(decisionId)}/answer`, {
      method: "POST",
      body: JSON.stringify({ compact_answer })
    }),
  setFreeze: (is_frozen: boolean, announcement?: string) =>
    apiFetch<{ ok: true }>("/control/host/api/freeze", {
      method: "POST",
      body: JSON.stringify({ is_frozen, announcement })
    }),
  setFact: (body: { namespace: string; key: string; value: unknown; rationale: string }) =>
    apiFetch<{ ok: true }>("/control/host/api/facts", {
      method: "POST",
      body: JSON.stringify(body)
    }),
  updatePipeline: (body: {
    session_name?: string;
    repo_url?: string;
    readme_content?: string;
    project_description?: string;
    config?: Partial<PipelineConfig>;
  }) =>
    apiFetch<{ ok: true }>("/control/host/api/pipeline", {
      method: "PUT",
      body: JSON.stringify(body)
    }),
  listOpenPrs: () => apiFetch<{ ok: true; prs: PullRequestSummary[] }>("/control/host/api/github/prs"),
  mergePr: (body: { pr_number: number; task_id?: string; override_freeze?: boolean }) =>
    apiFetch<{ ok: true }>("/control/host/api/github/merge", {
      method: "POST",
      body: JSON.stringify(body)
    }),
  startOrchestratorCli: (body: {
    adapter: CliAdapterId;
    model?: string;
    customCommand?: string;
    extraPrompt?: string;
  }) =>
    apiFetch<{ ok: true }>("/control/host/api/orchestrator/start", {
      method: "POST",
      body: JSON.stringify(body)
    }),
  stopOrchestratorCli: () =>
    apiFetch<{ ok: true }>("/control/host/api/orchestrator/stop", { method: "POST" }),
  writeMcpConfigs: (ides: ExternalIdeId[]) =>
    apiFetch<{ ok: true; written: string[] }>("/control/host/api/orchestrator/mcp-config", {
      method: "POST",
      body: JSON.stringify({ ides })
    }),
  getOrchestratorPrompt: () =>
    apiFetch<{ ok: true; prompt: string }>("/control/host/api/orchestrator/prompt")
};

export async function subscribeControlEvents(handlers: {
  onState: (state: ControlSnapshot) => void;
  onLog: (payload: { target: "host" | "worker" | "orchestrator"; entry: RunnerLogEntry }) => void;
  onError?: () => void;
}): Promise<() => void> {
  const conn = await getControlConnection();
  const es = new EventSource(`${conn.baseUrl}/control/events?token=${encodeURIComponent(conn.token)}`);
  es.addEventListener("state", (ev) => {
    try {
      handlers.onState(JSON.parse((ev as MessageEvent).data) as ControlSnapshot);
    } catch {
      // ignore
    }
  });
  es.addEventListener("log", (ev) => {
    try {
      handlers.onLog(JSON.parse((ev as MessageEvent).data));
    } catch {
      // ignore
    }
  });
  es.onerror = () => {
    handlers.onError?.();
  };
  return () => es.close();
}
