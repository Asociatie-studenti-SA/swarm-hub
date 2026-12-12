import {
  Bot,
  Cpu,
  ExternalLink,
  GitBranch,
  GitMerge,
  Layers,
  MessageSquare,
  Plus,
  RefreshCw,
  Terminal,
  Trash2,
  Upload
} from "lucide-react";
import { useState } from "react";
import { TerminalFeed } from "../components/TerminalFeed";
import { TopBar } from "../components/TopBar";
import {
  AppleRow,
  AppleSection,
  AppleSheet,
  AppleSwitch,
  StatusDot
} from "../components/apple/Primitives";
import { controlApi } from "../lib/api";
import type {
  CliAdapterId,
  CodingAppId,
  ControlSnapshot,
  DoctorReport,
  ExternalIdeId,
  RunnerLogEntry,
  TaskDifficulty,
  WorktreeDetailedDiff
} from "../lib/types";

interface OfflineDashboardProps {
  offline: NonNullable<ControlSnapshot["offline"]>;
  doctor: DoctorReport | null;
  liveLogs: RunnerLogEntry[];
  orchLogs: RunnerLogEntry[];
  onOpenDoctor: () => void;
  onStopOffline: () => void;
}

type OfflineTab = "subagents" | "tasks" | "worktrees" | "orchestrator" | "decisions" | "logs";

const APP_LABELS: Record<CodingAppId, string> = {
  antigravity: "Antigravity",
  "kiro-crew": "Kiro Crew",
  codex: "Codex",
  "claude-code": "Claude Code",
  cursor: "Cursor"
};

function difficultyColor(d: TaskDifficulty): string {
  switch (d) {
    case "ARCHITECTURAL":
    case "HARD":
      return "var(--red-text)";
    case "MEDIUM":
      return "var(--amber-text)";
    default:
      return "var(--green-text)";
  }
}

export function OfflineDashboard({
  offline,
  doctor,
  liveLogs,
  orchLogs,
  onOpenDoctor,
  onStopOffline
}: OfflineDashboardProps) {
  const [tab, setTab] = useState<OfflineTab>("subagents");
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [actionMsg, setActionMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Spawn Subagent sheet
  const [spawnOpen, setSpawnOpen] = useState(false);
  const [spawnRole, setSpawnRole] = useState("builder");
  const [spawnTaskId, setSpawnTaskId] = useState("");
  const [spawnApp, setSpawnApp] = useState<CodingAppId>(offline.primaryCodingApp || "antigravity");
  const [spawnMode, setSpawnMode] = useState<"auto-cli" | "gui-only">("auto-cli");
  const [spawnOpenGui, setSpawnOpenGui] = useState(false);
  const [spawnDifficulty, setSpawnDifficulty] = useState<TaskDifficulty>("MEDIUM");
  const [spawnPriority, setSpawnPriority] = useState<"CRITICAL" | "HIGH" | "MEDIUM" | "LOW">("HIGH");
  const [spawnModel, setSpawnModel] = useState("");
  const [spawnPrompt, setSpawnPrompt] = useState("");

  // New Task sheet
  const [newTaskOpen, setNewTaskOpen] = useState(false);
  const [taskTitle, setTaskTitle] = useState("");
  const [taskDesc, setTaskDesc] = useState("");
  const [taskRole, setTaskRole] = useState("builder");
  const [taskScopes, setTaskScopes] = useState("src/**");
  const [taskPriority, setTaskPriority] = useState<"CRITICAL" | "HIGH" | "MEDIUM" | "LOW">("HIGH");
  const [taskDifficulty, setTaskDifficulty] = useState<TaskDifficulty>("MEDIUM");
  const [taskRecApp, setTaskRecApp] = useState<CodingAppId | "">("");

  // Worktree diff inspection sheet
  const [diffSheetOpen, setDiffSheetOpen] = useState(false);
  const [diffLoading, setDiffLoading] = useState(false);
  const [activeDiff, setActiveDiff] = useState<WorktreeDetailedDiff | null>(null);
  const [pushing, setPushing] = useState(false);

  // Orchestrator CLI & Decisions
  const installedClis = doctor?.installedClis.filter((c) => c.installed) || [];
  const [orchCli, setOrchCli] = useState<CliAdapterId>(installedClis[0]?.id || "agy");
  const [orchModel, setOrchModel] = useState("");
  const [orchExtraPrompt, setOrchExtraPrompt] = useState("");
  const [decisionAnswers, setDecisionAnswers] = useState<Record<string, string>>({});
  const [logFilter, setLogFilter] = useState<string>("ALL");

  const snap = offline.snapshot;
  const caps = offline.capabilities;
  const allTasks = [...snap.active_tasks, ...snap.recent_merged_or_killed];
  const mergedLogs = liveLogs.length > 0 ? liveLogs : offline.logs;
  const mergedOrchLogs = orchLogs.length > 0 ? orchLogs : offline.orchestratorCli.logs;
  const filteredLogs =
    logFilter === "ALL" ? mergedLogs : mergedLogs.filter((l) => l.agent_id === logFilter);

  const notify = (msg: string) => {
    setError(null);
    setActionMsg(msg);
    setTimeout(() => setActionMsg(null), 3500);
  };

  const runAction = async (fn: () => Promise<void>) => {
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const subagentTone = (status: string): "ok" | "busy" | "warn" | "error" | "idle" => {
    if (status === "RUNNING" || status === "STARTING") return "busy";
    if (status === "AWAITING_GUI") return "warn";
    if (status === "COMPLETED") return "ok";
    if (status === "FAILED") return "error";
    return "idle";
  };

  const handleSpawnSubagent = () =>
    void runAction(async () => {
      if (!spawnPrompt.trim() && !spawnTaskId) {
        setError("Provide task instructions or choose an existing task.");
        return;
      }
      const taskObj = allTasks.find((t) => t.task_id === spawnTaskId);
      await controlApi.spawnLocalSubagent({
        role: spawnRole.trim() || "builder",
        prompt: spawnPrompt.trim() || taskObj?.description || taskObj?.title || "Implement assigned task.",
        task_id: spawnTaskId || undefined,
        difficulty: taskObj?.difficulty || spawnDifficulty,
        priority: taskObj?.priority || spawnPriority,
        coding_app: spawnApp,
        mode: spawnMode,
        open_gui: spawnOpenGui,
        model: spawnModel.trim() || undefined
      });
      setSpawnPrompt("");
      setSpawnOpen(false);
      notify(`Spawned local subagent using ${APP_LABELS[spawnApp]}.`);
    });

  const handleCreateTask = () =>
    void runAction(async () => {
      if (!taskTitle.trim()) return;
      await controlApi.createTask({
        title: taskTitle.trim(),
        description: taskDesc.trim() || taskTitle.trim(),
        owner_role: taskRole.trim() || "builder",
        scope_paths: taskScopes
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
        priority: taskPriority,
        difficulty: taskDifficulty,
        recommended_app: taskRecApp || undefined
      });
      setTaskTitle("");
      setTaskDesc("");
      setNewTaskOpen(false);
      notify("Task created with Priority & Difficulty.");
    });

  const handleInspectDiff = (worktreePath: string) =>
    void runAction(async () => {
      setDiffLoading(true);
      setDiffSheetOpen(true);
      try {
        const res = await controlApi.getLocalWorktreeDiff(worktreePath);
        setActiveDiff(res.diff);
      } finally {
        setDiffLoading(false);
      }
    });

  const totalRam = caps?.totalRamMb || 16384;
  const freeRam = caps?.freeRamMb ?? 0;
  const usedPct = Math.max(5, Math.min(100, Math.round(((totalRam - freeRam) / totalRam) * 100)));
  const nonMainWorktrees = offline.worktrees.filter((w) => !w.isMain);

  const swarmGroup = [
    { id: "subagents" as const, label: "Subagents", count: offline.subagents.length, icon: Cpu },
    { id: "tasks" as const, label: "Tasks", count: snap.active_tasks.length, icon: Layers },
    { id: "worktrees" as const, label: "Worktrees & Merge", count: nonMainWorktrees.length, icon: GitBranch }
  ];
  const controlGroup = [
    { id: "orchestrator" as const, label: "Orchestrator", count: 0, icon: Bot },
    { id: "decisions" as const, label: "Decisions", count: snap.open_decisions.length, icon: MessageSquare },
    { id: "logs" as const, label: "Live Logs", count: 0, icon: Terminal }
  ];

  return (
    <div className={sidebarOpen ? "apple-split apple-split--with-sidebar" : "apple-split"}>
      {sidebarOpen && (
        <aside className="apple-sidebar" aria-label="Offline Swarm Navigation">
          <div>
            <div className="apple-sidebar-group-title">Local Swarm</div>
            <div className="space-y-0.5">
              {swarmGroup.map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setTab(item.id)}
                    className={`apple-sidebar-item ${tab === item.id ? "apple-sidebar-item--active" : ""}`}
                  >
                    <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span className="flex-1 truncate text-left">{item.label}</span>
                    {item.count > 0 && <span className="apple-sidebar-badge">{item.count}</span>}
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <div className="apple-sidebar-group-title">Control</div>
            <div className="space-y-0.5">
              {controlGroup.map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setTab(item.id)}
                    className={`apple-sidebar-item ${tab === item.id ? "apple-sidebar-item--active" : ""}`}
                  >
                    <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span className="flex-1 truncate text-left">{item.label}</span>
                    {item.count > 0 && <span className="apple-sidebar-badge">{item.count}</span>}
                  </button>
                );
              })}
            </div>
          </div>
        </aside>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar
          title={offline.sessionName}
          subtitle={`${offline.baseBranch} · ${offline.localRepoPath}`}
          connectivityMode="offline"
          isFrozen={snap.contest_state.is_frozen}
          showSidebarToggle
          sidebarOpen={sidebarOpen}
          onToggleSidebar={() => setSidebarOpen((s) => !s)}
          onToggleFreeze={() =>
            void runAction(async () => {
              await controlApi.setFreeze(!snap.contest_state.is_frozen);
              notify(snap.contest_state.is_frozen ? "Merges resumed." : "Merges frozen.");
            })
          }
          onOpenDoctor={onOpenDoctor}
          onLeave={onStopOffline}
          leaveLabel="Stop Session"
          doctor={doctor}
        />

        <main className="flex-1 overflow-y-auto px-7 py-6">
          {error && (
            <div
              className="mb-4 rounded-[10px] px-4 py-2.5 text-[13px]"
              style={{
                background: "var(--fill-2)",
                color: "var(--red-text)",
                border: "0.5px solid var(--separator)"
              }}
            >
              {error}
            </div>
          )}
          {actionMsg && (
            <div
              className="mb-4 rounded-[10px] px-4 py-2.5 text-[13px]"
              style={{
                background: "var(--fill-2)",
                color: "var(--green-text)",
                border: "0.5px solid var(--separator)"
              }}
            >
              {actionMsg}
            </div>
          )}

          {/* TAB 1: SUBAGENTS */}
          {tab === "subagents" && (
            <div className="space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-[18px] font-semibold text-[var(--label)]">Local Subagents</h2>
                  <p className="text-[12px] text-[var(--label-2)]">
                    Autonomously spawned by the Orchestrator or manually started in isolated worktrees
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setSpawnOpen(true)}
                  data-testid="offline-spawn-btn"
                  className="apple-btn apple-btn--prominent"
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Spawn Subagent...</span>
                </button>
              </div>

              {/* Resource & Live Guardrail Bar */}
              <AppleSection title="Local Capacity & Auto-Merge">
                <div className="apple-list-row apple-list-row--stack">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[13px]">
                    <div>
                      <span className="font-semibold text-[var(--label)]">RAM Headroom: </span>
                      <span className="font-mono text-[var(--green-text)]">{freeRam} MB free</span>
                      <span className="text-[var(--label-2)]"> / {totalRam} MB total</span>
                    </div>
                    <div className="font-mono text-[12px] text-[var(--label-2)]">
                      Active Slots: {caps?.activeCount ?? 0} / {caps?.allowedSlotsNow ?? 1}
                    </div>
                  </div>
                  <div className="h-1.5 overflow-hidden rounded-full" style={{ background: "var(--fill-2)" }}>
                    <div
                      className="h-full rounded-full"
                      style={{ width: `${usedPct}%`, background: "var(--accent)" }}
                    />
                  </div>
                </div>
                <AppleRow
                  label="Max Concurrent Subagents"
                  trailing={
                    <select
                      value={String(caps?.maxSubagents ?? "auto")}
                      onChange={(e) =>
                        void runAction(async () => {
                          const v = e.target.value === "auto" ? "auto" : Number(e.target.value);
                          await controlApi.updateOfflineLimits({ maxSubagents: v });
                          notify(`Max subagents updated to ${v}.`);
                        })
                      }
                      className="apple-select w-36"
                    >
                      <option value="auto">Auto</option>
                      <option value="1">1 slot</option>
                      <option value="2">2 slots</option>
                      <option value="4">4 slots</option>
                      <option value="6">6 slots</option>
                      <option value="8">8 slots</option>
                    </select>
                  }
                />
                <AppleRow
                  label="Auto-Merge Verified Branches Locally"
                  subtitle="When enabled, Orchestrator merges passing branches via local_merge_branch"
                  trailing={
                    <AppleSwitch
                      checked={offline.autoMerge}
                      onChange={(v) =>
                        void runAction(async () => {
                          await controlApi.updateOfflineLimits({ autoMerge: v });
                          notify(v ? "Auto-merge enabled." : "Manual merge approval required.");
                        })
                      }
                      ariaLabel="Auto-Merge Verified Branches Locally"
                    />
                  }
                />
              </AppleSection>

              {/* Spawned Subagents Table */}
              <div className="apple-table-wrap overflow-x-auto">
                <table className="apple-table">
                  <thead>
                    <tr>
                      <th>Subagent</th>
                      <th>Coding App</th>
                      <th>Role</th>
                      <th>Priority / Difficulty</th>
                      <th>Branch</th>
                      <th>Status</th>
                      <th className="text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {offline.subagents.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="py-8 text-center text-[var(--label-2)]">
                          No local subagents spawned yet. Open your Orchestrator app or click <strong>Spawn Subagent...</strong>.
                        </td>
                      </tr>
                    ) : (
                      offline.subagents.map((s) => (
                        <tr key={s.subagent_id}>
                          <td className="font-mono text-[12px] text-[var(--accent-text)]">{s.subagent_id}</td>
                          <td>
                            <div className="text-[13px] font-medium text-[var(--label)]">
                              {s.coding_app ? APP_LABELS[s.coding_app] : s.cli_adapter || "Custom"}
                            </div>
                            {s.model && (
                              <div className="font-mono text-[11px] text-[var(--label-2)]">{s.model}</div>
                            )}
                          </td>
                          <td>{s.role}</td>
                          <td>
                            <span className="font-mono text-[11px] text-[var(--label-2)]">{s.priority}</span>
                            <span className="mx-1 text-[var(--label-3)]">·</span>
                            <span
                              className="font-mono text-[11px] font-medium"
                              style={{ color: difficultyColor(s.difficulty) }}
                            >
                              {s.difficulty}
                            </span>
                          </td>
                          <td className="font-mono text-[12px] text-[var(--label-2)]">{s.branch_name}</td>
                          <td>
                            <StatusDot tone={subagentTone(s.status)} label={s.status} />
                          </td>
                          <td className="text-right">
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() =>
                                  void runAction(async () => {
                                    const res = await controlApi.openSubagentInApp(s.subagent_id);
                                    notify(res.detail);
                                  })
                                }
                                className="apple-btn apple-btn--tinted"
                              >
                                <ExternalLink className="h-3 w-3" aria-hidden="true" />
                                <span>Open App</span>
                              </button>
                              {(s.status === "RUNNING" || s.status === "STARTING") && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    void runAction(async () => {
                                      await controlApi.stopLocalSubagent(s.subagent_id);
                                      notify(`Stopped ${s.subagent_id}.`);
                                    })
                                  }
                                  className="apple-btn apple-btn--destructive"
                                >
                                  Stop
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* TAB 2: TASKS */}
          {tab === "tasks" && (
            <div className="space-y-6">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-[18px] font-semibold text-[var(--label)]">Local Task Queue</h2>
                  <p className="text-[12px] text-[var(--label-2)]">
                    Automatically ordered by Priority × Difficulty · Disjoint path ownership
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setNewTaskOpen(true)}
                  data-testid="offline-new-task-btn"
                  className="apple-btn apple-btn--prominent"
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>New Task...</span>
                </button>
              </div>

              <div className="apple-table-wrap overflow-x-auto">
                <table className="apple-table">
                  <thead>
                    <tr>
                      <th>Priority</th>
                      <th>Difficulty</th>
                      <th>Task</th>
                      <th>Role</th>
                      <th>Scope</th>
                      <th>Owner</th>
                      <th>Status</th>
                      <th className="text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {allTasks.length === 0 ? (
                      <tr>
                        <td colSpan={8} className="py-8 text-center text-[var(--label-2)]">
                          No tasks yet. Create a task or instruct your Orchestrator to decompose the project.
                        </td>
                      </tr>
                    ) : (
                      allTasks.map((t) => (
                        <tr key={t.task_id}>
                          <td className="font-mono text-[11px] font-semibold text-[var(--label)]">{t.priority}</td>
                          <td className="font-mono text-[11px] font-medium" style={{ color: difficultyColor(t.difficulty) }}>
                            {t.difficulty}
                          </td>
                          <td>
                            <div className="font-medium text-[var(--label)]">{t.title}</div>
                            <div className="font-mono text-[11px] text-[var(--label-2)]">{t.task_id}</div>
                          </td>
                          <td>{t.owner_role}</td>
                          <td className="font-mono text-[12px] text-[var(--label-2)]">{t.scope_paths.join(", ")}</td>
                          <td className="font-mono text-[12px] text-[var(--accent-text)]">
                            {t.claimed_by || "—"}
                          </td>
                          <td>
                            <StatusDot
                              tone={
                                t.status === "MERGED"
                                  ? "ok"
                                  : t.status === "READY_FOR_MERGE"
                                    ? "warn"
                                    : t.status === "CLAIMED"
                                      ? "busy"
                                      : t.status === "KILLED"
                                        ? "error"
                                        : "idle"
                              }
                              label={t.status}
                            />
                          </td>
                          <td className="text-right">
                            {t.status !== "MERGED" && t.status !== "KILLED" && (
                              <button
                                type="button"
                                onClick={() =>
                                  void runAction(async () => {
                                    await controlApi.killTask(t.task_id, "Stopped by user in Offline UI");
                                    notify(`Killed ${t.task_id}.`);
                                  })
                                }
                                className="apple-btn apple-btn--destructive"
                              >
                                Kill
                              </button>
                            )}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* TAB 3: WORKTREES & LOCAL MERGE */}
          {tab === "worktrees" && (
            <div className="space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-[18px] font-semibold text-[var(--label)]">Local Worktrees & Merge</h2>
                  <p className="text-[12px] text-[var(--label-2)]">
                    Base branch <span className="font-mono">{offline.baseBranch}</span> ({offline.headSha.slice(0, 8)})
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  {offline.remoteUrl && (
                    <button
                      type="button"
                      onClick={() =>
                        void runAction(async () => {
                          setPushing(true);
                          try {
                            const res = await controlApi.pushLocalGit({ branch: offline.baseBranch });
                            notify(`Pushed ${res.branch} to GitHub origin.`);
                          } finally {
                            setPushing(false);
                          }
                        })
                      }
                      disabled={pushing}
                      className="apple-btn apple-btn--tinted"
                    >
                      <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{pushing ? "Pushing..." : `Push ${offline.baseBranch} to GitHub`}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void runAction(async () => { await controlApi.listLocalWorktrees(); })}
                    className="apple-btn apple-btn--neutral"
                  >
                    <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Refresh</span>
                  </button>
                </div>
              </div>

              <div className="apple-table-wrap overflow-x-auto">
                <table className="apple-table">
                  <thead>
                    <tr>
                      <th>Branch</th>
                      <th>Task</th>
                      <th>Changed Files</th>
                      <th>Worktree Path</th>
                      <th className="text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {nonMainWorktrees.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="py-8 text-center text-[var(--label-2)]">
                          No active task worktrees right now. Worktrees appear here as subagents work on branches.
                        </td>
                      </tr>
                    ) : (
                      nonMainWorktrees.map((w) => (
                        <tr key={w.path}>
                          <td className="font-mono text-[12px] text-[var(--accent-text)]">{w.branch}</td>
                          <td>
                            <div className="text-[13px] font-medium text-[var(--label)]">
                              {w.taskTitle || w.taskId || "Ad-hoc worktree"}
                            </div>
                            {w.taskId && (
                              <div className="font-mono text-[11px] text-[var(--label-2)]">{w.taskId}</div>
                            )}
                          </td>
                          <td className="font-mono text-[12px] text-[var(--label)]">
                            {w.changedFilesCount} file{w.changedFilesCount === 1 ? "" : "s"}
                          </td>
                          <td className="max-w-[240px] truncate font-mono text-[11px] text-[var(--label-2)]">
                            {w.path}
                          </td>
                          <td className="text-right">
                            <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                              <button
                                type="button"
                                onClick={() => handleInspectDiff(w.path)}
                                className="apple-btn apple-btn--neutral"
                              >
                                Inspect Diff...
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  void runAction(async () => {
                                    const res = await controlApi.launchCodingApp(offline.primaryCodingApp, w.path);
                                    notify(res.message);
                                  })
                                }
                                className="apple-btn apple-btn--tinted"
                              >
                                <ExternalLink className="h-3 w-3" aria-hidden="true" />
                                <span>Open App</span>
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  void runAction(async () => {
                                    const res = await controlApi.mergeLocalWorktree({
                                      branchName: w.branch,
                                      taskId: w.taskId || undefined,
                                      worktreePath: w.path,
                                      method: "squash"
                                    });
                                    notify(`Merged ${w.branch} into ${res.target_branch || offline.baseBranch}.`);
                                  })
                                }
                                className="apple-btn apple-btn--prominent"
                              >
                                <GitMerge className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>Merge</span>
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  void runAction(async () => {
                                    await controlApi.discardLocalWorktree({
                                      taskId: w.taskId || undefined,
                                      worktreePath: w.path,
                                      branchName: w.branch
                                    });
                                    notify(`Discarded ${w.branch}.`);
                                  })
                                }
                                aria-label={`Discard ${w.branch}`}
                                className="apple-btn apple-btn--destructive"
                              >
                                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* TAB 4: ORCHESTRATOR */}
          {tab === "orchestrator" && (
            <div className="space-y-6">
              <AppleSection
                title="Open in AI Coding App"
                footer={`Local MCP server (${offline.localUrl}/mcp) grants autonomous subagent spawning and local merging.`}
              >
                <div className="apple-list-row apple-list-row--stack">
                  <div className="flex flex-wrap gap-2">
                    {(["antigravity", "kiro-crew", "codex", "claude-code"] as CodingAppId[]).map((appId) => (
                      <button
                        key={appId}
                        type="button"
                        onClick={() =>
                          void runAction(async () => {
                            const res = await controlApi.launchCodingApp(appId, offline.localRepoPath);
                            notify(res.message);
                          })
                        }
                        className={`apple-btn ${
                          appId === offline.primaryCodingApp ? "apple-btn--prominent" : "apple-btn--tinted"
                        }`}
                      >
                        <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Open {APP_LABELS[appId]}</span>
                      </button>
                    ))}
                  </div>
                </div>
                <AppleRow
                  label="MCP Config & Offline Bootstrap Prompt"
                  subtitle="Sync config files for all coding apps or copy the Lead Orchestrator prompt"
                  trailing={
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          void runAction(async () => {
                            const res = await controlApi.writeMcpConfigs([
                              "antigravity",
                              "kiro",
                              "codex",
                              "claude",
                              "cursor"
                            ] as ExternalIdeId[]);
                            notify(`Synced ${res.written.length} MCP files.`);
                          })
                        }
                        className="apple-btn apple-btn--neutral"
                      >
                        Sync MCP
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          void runAction(async () => {
                            const res = await controlApi.getOrchestratorPrompt();
                            await navigator.clipboard.writeText(res.prompt);
                            notify("Copied Offline Orchestrator Prompt.");
                          })
                        }
                        className="apple-btn apple-btn--tinted"
                      >
                        Copy Prompt
                      </button>
                    </div>
                  }
                />
              </AppleSection>

              <AppleSection
                title="Headless CLI Runner"
                footer={
                  offline.orchestratorCli.running
                    ? `Running ${offline.orchestratorCli.adapter} inside ${offline.localRepoPath}`
                    : "Run the Lead Orchestrator as a local background CLI loop"
                }
              >
                <AppleRow
                  label="CLI Adapter"
                  trailing={
                    <select
                      value={orchCli}
                      onChange={(e) => setOrchCli(e.target.value as CliAdapterId)}
                      className="apple-select w-52"
                    >
                      <option value="agy">Antigravity CLI (agy)</option>
                      <option value="kiro-cli">Kiro Crew CLI (kiro-cli)</option>
                      <option value="codex">Codex CLI (codex)</option>
                      <option value="claude">Claude Code CLI (claude)</option>
                      <option value="gemini">Gemini CLI</option>
                      <option value="cursor-agent">Cursor Agent</option>
                      <option value="opencode">OpenCode</option>
                    </select>
                  }
                />
                <AppleRow
                  label="Model Override"
                  trailing={
                    <input
                      type="text"
                      placeholder="Default"
                      value={orchModel}
                      onChange={(e) => setOrchModel(e.target.value)}
                      className="apple-field w-52"
                    />
                  }
                />
                <div className="apple-list-row apple-list-row--stack">
                  <span className="text-[14px] font-medium text-[var(--label)]">Additional Prompt</span>
                  <textarea
                    rows={3}
                    placeholder="Specific instructions or goals for this local offline run..."
                    value={orchExtraPrompt}
                    onChange={(e) => setOrchExtraPrompt(e.target.value)}
                    className="apple-textarea"
                  />
                  <div className="flex justify-end gap-2 pt-1">
                    {offline.orchestratorCli.running ? (
                      <button
                        type="button"
                        onClick={() =>
                          void runAction(async () => {
                            await controlApi.stopOrchestratorCli();
                            notify("Stopped Orchestrator CLI.");
                          })
                        }
                        className="apple-btn apple-btn--destructive"
                      >
                        Stop Orchestrator CLI
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() =>
                          void runAction(async () => {
                            await controlApi.startOrchestratorCli({
                              adapter: orchCli,
                              model: orchModel.trim() || undefined,
                              extraPrompt: orchExtraPrompt.trim() || undefined
                            });
                            notify(`Started ${orchCli} offline orchestrator.`);
                          })
                        }
                        className="apple-btn apple-btn--prominent"
                      >
                        Start Headless CLI
                      </button>
                    )}
                  </div>
                </div>
              </AppleSection>

              <TerminalFeed logs={mergedOrchLogs} title="Orchestrator Output" heightClass="h-56" />
            </div>
          )}

          {/* TAB 5: DECISIONS */}
          {tab === "decisions" && (
            <div className="space-y-4">
              <h2 className="text-[18px] font-semibold text-[var(--label)]">
                Decision Queue ({snap.open_decisions.length})
              </h2>
              <AppleSection>
                {snap.open_decisions.length === 0 ? (
                  <div className="px-4 py-8 text-center text-[13px] text-[var(--label-2)]">
                    No subagent questions awaiting your decision.
                  </div>
                ) : (
                  snap.open_decisions.map((d) => (
                    <div key={d.decision_id} className="apple-list-row apple-list-row--stack">
                      <div className="text-[12px] text-[var(--label-2)]">
                        <span className="font-mono text-[var(--accent-text)]">{d.from_agent_id}</span>
                        {d.blocking_task_id ? ` · blocking ${d.blocking_task_id}` : ""}
                      </div>
                      <ul className="space-y-1 text-[13px] text-[var(--label)]">
                        {d.questions.map((q) => (
                          <li key={q.id}>
                            <span className="font-semibold">#{q.id}</span> {q.question}
                          </li>
                        ))}
                      </ul>
                      <div className="flex items-center gap-2 pt-1">
                        <input
                          type="text"
                          placeholder="1: answer / 2: answer"
                          value={decisionAnswers[d.decision_id] || ""}
                          onChange={(e) =>
                            setDecisionAnswers((prev) => ({ ...prev, [d.decision_id]: e.target.value }))
                          }
                          className="apple-field flex-1"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            void runAction(async () => {
                              const ans = (decisionAnswers[d.decision_id] || "").trim();
                              if (!ans) return;
                              await controlApi.answerDecision(d.decision_id, ans);
                              notify(`Answered decision ${d.decision_id}.`);
                            })
                          }
                          className="apple-btn apple-btn--prominent"
                        >
                          Reply
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </AppleSection>
            </div>
          )}

          {/* TAB 6: LIVE LOGS */}
          {tab === "logs" && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-[18px] font-semibold text-[var(--label)]">Live Subagent & Hub Logs</h2>
                <select
                  value={logFilter}
                  onChange={(e) => setLogFilter(e.target.value)}
                  className="apple-select w-56"
                >
                  <option value="ALL">All Agents ({mergedLogs.length})</option>
                  {offline.subagents.map((s) => (
                    <option key={s.subagent_id} value={s.agent_id}>
                      {s.subagent_id} ({s.coding_app || s.cli_adapter})
                    </option>
                  ))}
                </select>
              </div>
              <TerminalFeed logs={filteredLogs} title="Offline Swarm Event Stream" heightClass="h-[420px]" />
            </div>
          )}
        </main>
      </div>

      {/* SHEET: Spawn Subagent */}
      <AppleSheet
        open={spawnOpen}
        onClose={() => setSpawnOpen(false)}
        title="Spawn Local Subagent"
        subtitle="Creates an isolated git worktree, syncs MCP, and starts the chosen Coding App"
      >
        <div className="space-y-4">
          <AppleSection>
          <AppleRow
            label="Role"
            trailing={
              <input
                type="text"
                value={spawnRole}
                onChange={(e) => setSpawnRole(e.target.value)}
                className="apple-field w-44 text-right"
              />
            }
          />
          <AppleRow
            label="Coding App"
            trailing={
              <select
                value={spawnApp}
                onChange={(e) => setSpawnApp(e.target.value as CodingAppId)}
                className="apple-select w-48"
              >
                {(Object.keys(APP_LABELS) as CodingAppId[]).map((id) => (
                  <option key={id} value={id}>
                    {APP_LABELS[id]}
                  </option>
                ))}
              </select>
            }
          />
          <AppleRow
            label="Execution"
            trailing={
              <select
                value={spawnMode}
                onChange={(e) => setSpawnMode(e.target.value as "auto-cli" | "gui-only")}
                className="apple-select w-48"
              >
                <option value="auto-cli">Auto-CLI (Hybrid)</option>
                <option value="gui-only">GUI Only (Interactive)</option>
              </select>
            }
          />
          <AppleRow
            label="Open GUI Window"
            trailing={
              <AppleSwitch checked={spawnOpenGui} onChange={setSpawnOpenGui} ariaLabel="Open GUI Window" />
            }
          />
          <AppleRow
            label="Linked Task"
            trailing={
              <select
                value={spawnTaskId}
                onChange={(e) => setSpawnTaskId(e.target.value)}
                className="apple-select w-52"
              >
                <option value="">(Ad-hoc subagent)</option>
                {snap.active_tasks.map((t) => (
                  <option key={t.task_id} value={t.task_id}>
                    [{t.priority}/{t.difficulty}] {t.title}
                  </option>
                ))}
              </select>
            }
          />
          {!spawnTaskId && (
            <>
              <AppleRow
                label="Difficulty"
                trailing={
                  <select
                    value={spawnDifficulty}
                    onChange={(e) => setSpawnDifficulty(e.target.value as TaskDifficulty)}
                    className="apple-select w-44"
                  >
                    <option value="TRIVIAL">Trivial</option>
                    <option value="SIMPLE">Simple</option>
                    <option value="MEDIUM">Medium</option>
                    <option value="HARD">Hard</option>
                    <option value="ARCHITECTURAL">Architectural</option>
                  </select>
                }
              />
              <AppleRow
                label="Priority"
                trailing={
                  <select
                    value={spawnPriority}
                    onChange={(e) => setSpawnPriority(e.target.value as "CRITICAL" | "HIGH" | "MEDIUM" | "LOW")}
                    className="apple-select w-44"
                  >
                    <option value="CRITICAL">Critical</option>
                    <option value="HIGH">High</option>
                    <option value="MEDIUM">Medium</option>
                    <option value="LOW">Low</option>
                  </select>
                }
              />
            </>
          )}
          <AppleRow
            label="Model Override"
            trailing={
              <input
                type="text"
                placeholder="Auto"
                value={spawnModel}
                onChange={(e) => setSpawnModel(e.target.value)}
                className="apple-field w-44 text-right"
              />
            }
          />
          <div className="apple-list-row apple-list-row--stack">
            <span className="text-[14px] font-medium text-[var(--label)]">Instructions</span>
            <textarea
              rows={3}
              placeholder="What should this subagent implement or verify inside its worktree?"
              value={spawnPrompt}
              onChange={(e) => setSpawnPrompt(e.target.value)}
              className="apple-textarea"
            />
          </div>
          </AppleSection>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setSpawnOpen(false)} className="apple-btn apple-btn--neutral">
              Cancel
            </button>
            <button
              type="button"
              onClick={handleSpawnSubagent}
              data-testid="offline-spawn-submit"
              className="apple-btn apple-btn--prominent"
            >
              Spawn
            </button>
          </div>
        </div>
      </AppleSheet>

      {/* SHEET: New Task */}
      <AppleSheet
        open={newTaskOpen}
        onClose={() => setNewTaskOpen(false)}
        title="New Local Task"
        subtitle="Sorted automatically by Priority × Difficulty for the Orchestrator"
      >
        <div className="space-y-4">
          <AppleSection>
          <AppleRow
            label="Title"
            trailing={
              <input
                type="text"
                placeholder="Build authentication flow"
                value={taskTitle}
                onChange={(e) => setTaskTitle(e.target.value)}
                data-testid="offline-task-title"
                className="apple-field w-56 text-right"
              />
            }
          />
          <AppleRow
            label="Role"
            trailing={
              <input
                type="text"
                value={taskRole}
                onChange={(e) => setTaskRole(e.target.value)}
                className="apple-field w-44 text-right"
              />
            }
          />
          <AppleRow
            label="Priority"
            trailing={
              <select
                value={taskPriority}
                onChange={(e) => setTaskPriority(e.target.value as "CRITICAL" | "HIGH" | "MEDIUM" | "LOW")}
                data-testid="offline-task-priority"
                className="apple-select w-40"
              >
                <option value="CRITICAL">Critical</option>
                <option value="HIGH">High</option>
                <option value="MEDIUM">Medium</option>
                <option value="LOW">Low</option>
              </select>
            }
          />
          <AppleRow
            label="Difficulty"
            trailing={
              <select
                value={taskDifficulty}
                onChange={(e) => setTaskDifficulty(e.target.value as TaskDifficulty)}
                data-testid="offline-task-difficulty"
                className="apple-select w-44"
              >
                <option value="TRIVIAL">Trivial</option>
                <option value="SIMPLE">Simple</option>
                <option value="MEDIUM">Medium</option>
                <option value="HARD">Hard</option>
                <option value="ARCHITECTURAL">Architectural</option>
              </select>
            }
          />
          <AppleRow
            label="Preferred App"
            trailing={
              <select
                value={taskRecApp}
                onChange={(e) => setTaskRecApp(e.target.value as CodingAppId | "")}
                className="apple-select w-44"
              >
                <option value="">Let Orchestrator Decide</option>
                {(Object.keys(APP_LABELS) as CodingAppId[]).map((id) => (
                  <option key={id} value={id}>
                    {APP_LABELS[id]}
                  </option>
                ))}
              </select>
            }
          />
          <AppleRow
            label="Scope Globs"
            trailing={
              <input
                type="text"
                value={taskScopes}
                onChange={(e) => setTaskScopes(e.target.value)}
                className="apple-field w-56 text-right font-mono text-[12px]"
              />
            }
          />
          <div className="apple-list-row apple-list-row--stack">
            <span className="text-[14px] font-medium text-[var(--label)]">Description</span>
            <textarea
              rows={3}
              placeholder="Acceptance criteria, edge cases, constraints..."
              value={taskDesc}
              onChange={(e) => setTaskDesc(e.target.value)}
              className="apple-textarea"
            />
          </div>
          </AppleSection>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setNewTaskOpen(false)} className="apple-btn apple-btn--neutral">
              Cancel
            </button>
            <button
              type="button"
              onClick={handleCreateTask}
              disabled={!taskTitle.trim()}
              data-testid="offline-task-submit"
              className="apple-btn apple-btn--prominent"
            >
              Create Task
            </button>
          </div>
        </div>
      </AppleSheet>

      {/* SHEET: Worktree Diff Preview */}
      <AppleSheet
        open={diffSheetOpen}
        onClose={() => setDiffSheetOpen(false)}
        title={activeDiff ? `Diff · ${activeDiff.branch}` : "Worktree Diff"}
        subtitle={activeDiff ? `${activeDiff.changed_files.length} changed file(s)` : undefined}
      >
        <div className="space-y-3">
          {diffLoading ? (
            <div className="py-8 text-center text-[13px] text-[var(--label-2)]">Inspecting git diff...</div>
          ) : activeDiff ? (
            <>
              {activeDiff.stat && (
                <pre
                  className="overflow-x-auto rounded-[10px] p-3 font-mono text-[11px]"
                  style={{ background: "var(--fill-2)", color: "var(--label)" }}
                >
                  {activeDiff.stat}
                </pre>
              )}
              <pre
                className="max-h-72 overflow-auto rounded-[10px] p-3 font-mono text-[11px]"
                style={{ background: "var(--fill-2)", color: "var(--label-2)" }}
              >
                {activeDiff.diff_preview || "No diff changes relative to base branch yet."}
              </pre>
            </>
          ) : null}
          <div className="flex justify-end">
            <button type="button" onClick={() => setDiffSheetOpen(false)} className="apple-btn apple-btn--prominent">
              Done
            </button>
          </div>
        </div>
      </AppleSheet>
    </div>
  );
}
