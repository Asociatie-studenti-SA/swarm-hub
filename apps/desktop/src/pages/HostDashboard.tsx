import {
  Activity,
  Bot,
  CheckCircle2,
  Cpu,
  Database,
  ExternalLink,
  GitPullRequest,
  Layers,
  Lock,
  MessageSquare,
  Play,
  Plus,
  RefreshCw,
  Scale,
  Send,
  Skull,
  Square,
  Terminal
} from "lucide-react";
import { useState } from "react";
import { InviteModal } from "../components/InviteModal";
import { JoinApprovalBanner } from "../components/JoinApprovalBanner";
import { PipelineEditor } from "../components/PipelineEditor";
import { TerminalFeed } from "../components/TerminalFeed";
import { TopBar } from "../components/TopBar";
import { controlApi, openExternalUrl } from "../lib/api";
import type {
  CliAdapterId,
  ControlSnapshot,
  DoctorReport,
  ExternalIdeId,
  PipelineConfig,
  PullRequestSummary,
  RunnerLogEntry
} from "../lib/types";

interface HostDashboardProps {
  host: NonNullable<ControlSnapshot["host"]>;
  doctor: DoctorReport | null;
  liveLogs: RunnerLogEntry[];
  orchLogs: RunnerLogEntry[];
  onOpenDoctor: () => void;
  onStopHost: () => void;
}

type HostTab = "topology" | "tasks" | "judges" | "orchestrator" | "logs";

export function HostDashboard({
  host,
  doctor,
  liveLogs,
  orchLogs,
  onOpenDoctor,
  onStopHost
}: HostDashboardProps) {
  const [tab, setTab] = useState<HostTab>("topology");
  const [inviteOpen, setInviteOpen] = useState(false);
  const [actionMsg, setActionMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Task creation state
  const [showNewTask, setShowNewTask] = useState(false);
  const [taskTitle, setTaskTitle] = useState("");
  const [taskDesc, setTaskDesc] = useState("");
  const [taskRole, setTaskRole] = useState("frontend");
  const [taskScopes, setTaskScopes] = useState("src/**");
  const [taskPriority, setTaskPriority] = useState<"CRITICAL" | "HIGH" | "MEDIUM" | "LOW">("HIGH");

  // PRs & Judges
  const [prs, setPrs] = useState<PullRequestSummary[]>([]);
  const [loadingPrs, setLoadingPrs] = useState(false);
  const [judgePrNum, setJudgePrNum] = useState("1");

  // Orchestrator CLI & Decision Inbox
  const installedClis = doctor?.installedClis.filter((c) => c.installed) || [];
  const [orchCli, setOrchCli] = useState<CliAdapterId>(installedClis[0]?.id || "claude");
  const [orchModel, setOrchModel] = useState("");
  const [orchExtraPrompt, setOrchExtraPrompt] = useState("");
  const [decisionAnswers, setDecisionAnswers] = useState<Record<string, string>>({});

  // Facts & Pipeline editing
  const [factNs, setFactNs] = useState("spec");
  const [factKey, setFactKey] = useState("");
  const [factVal, setFactVal] = useState("");
  const [factReason, setFactReason] = useState("");
  const [draftPipeline, setDraftPipeline] = useState<PipelineConfig | null>(null);

  const snap = host.snapshot;
  const allTasks = [...snap.active_tasks, ...snap.recent_merged_or_killed];
  const mergedLogs = liveLogs.length > 0 ? liveLogs : host.logs;
  const mergedOrchLogs = orchLogs.length > 0 ? orchLogs : host.orchestratorCli.logs;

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

  const handleRefreshPrs = () =>
    void runAction(async () => {
      setLoadingPrs(true);
      try {
        const res = await controlApi.listOpenPrs();
        setPrs(res.prs);
      } finally {
        setLoadingPrs(false);
      }
    });

  const handleCreateTask = () =>
    void runAction(async () => {
      if (!taskTitle.trim()) return;
      await controlApi.createTask({
        title: taskTitle.trim(),
        description: taskDesc.trim() || taskTitle.trim(),
        owner_role: taskRole.trim() || "worker",
        scope_paths: taskScopes
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
        priority: taskPriority
      });
      setTaskTitle("");
      setTaskDesc("");
      setShowNewTask(false);
      notify("Task created on Swarm Board.");
    });

  const activePipeline = draftPipeline || snap.pipeline?.config || null;

  return (
    <div className="flex min-h-screen flex-col bg-[#090d16]">
      <TopBar
        title={host.sessionName}
        subtitle={`${snap.pipeline?.repo_url || "No repo URL"} · main ${snap.contest_state.latest_main_sha ? snap.contest_state.latest_main_sha.slice(0, 7) : "unset"} · Facts v${snap.contest_state.facts_version}`}
        modeLabel="HOST"
        connectivityMode={host.connectivityMode}
        isFrozen={snap.contest_state.is_frozen}
        onToggleFreeze={() =>
          void runAction(async () => {
            await controlApi.setFreeze(!snap.contest_state.is_frozen);
            notify(snap.contest_state.is_frozen ? "Swarm merges resumed." : "Swarm frozen.");
          })
        }
        onShowInvite={() => setInviteOpen(true)}
        onOpenDoctor={onOpenDoctor}
        onLeave={onStopHost}
        leaveLabel="Stop Hub"
        doctor={doctor}
      />

      <JoinApprovalBanner
        pending={snap.pending_pairings}
        onApprove={(id) =>
          void runAction(async () => {
            await controlApi.approvePairing(id);
            notify("Worker approved and HMAC credentials issued.");
          })
        }
        onReject={(id) =>
          void runAction(async () => {
            await controlApi.rejectPairing(id, "Declined by Host");
            notify("Worker join request rejected.");
          })
        }
      />

      {/* Navigation Tabs */}
      <nav className="border-b border-slate-800 bg-[#0b101d] px-5">
        <div className="mx-auto flex max-w-7xl flex-wrap gap-1">
          {[
            { id: "topology" as const, label: `Machines & Agents (${snap.laptops.length})`, icon: Cpu },
            { id: "tasks" as const, label: `Tasks & Locks (${snap.active_tasks.length})`, icon: Layers },
            { id: "judges" as const, label: `PRs & Judges (${snap.judge_runs.length})`, icon: Scale },
            {
              id: "orchestrator" as const,
              label: `Orchestrator & Decisions (${snap.open_decisions.length})`,
              icon: Bot
            },
            { id: "logs" as const, label: "Live Logs & Pipeline", icon: Terminal }
          ].map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => setTab(item.id)}
                className={`inline-flex items-center gap-2 border-b-2 px-4 py-3 text-xs font-semibold transition ${
                  active
                    ? "border-cyan-400 text-cyan-300"
                    : "border-transparent text-slate-400 hover:text-slate-200"
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {item.label}
              </button>
            );
          })}
        </div>
      </nav>

      <main className="mx-auto w-full max-w-7xl flex-1 space-y-5 p-5">
        {error && (
          <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-200">
            {error}
          </div>
        )}
        {actionMsg && (
          <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-4 py-2.5 text-xs text-emerald-200">
            {actionMsg}
          </div>
        )}

        {/* TAB 1: TOPOLOGY & MACHINES */}
        {tab === "topology" && (
          <div className="space-y-5">
            <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
              {snap.laptops.length === 0 ? (
                <div className="col-span-full rounded-2xl border border-dashed border-slate-800 bg-[#0e1526]/60 p-8 text-center">
                  <Activity className="mx-auto h-8 w-8 text-cyan-400" />
                  <h3 className="mt-3 text-sm font-semibold text-white">No Worker Laptops Connected Yet</h3>
                  <p className="mt-1 text-xs text-slate-400">
                    Click <strong>Share Invite / QR</strong> in the top bar or launch SwarmHub on worker laptops and pick{" "}
                    <strong>Join Swarm</strong>.
                  </p>
                </div>
              ) : (
                snap.laptops.map((l) => {
                  const total = l.total_ram_mb || 16384;
                  const free = l.free_ram_mb ?? 0;
                  const usedPct = Math.max(5, Math.min(100, Math.round(((total - free) / total) * 100)));
                  const lowRam = l.free_ram_mb !== null && l.free_ram_mb < (snap.pipeline?.config.reserveRamMb ?? 1536);
                  return (
                    <div key={l.laptop_id} className="rounded-2xl border border-slate-800 bg-[#0e1526] p-4">
                      <div className="flex items-start justify-between">
                        <div>
                          <div className="text-sm font-bold text-white">{l.laptop_id}</div>
                          <div className="font-mono text-[11px] text-slate-400">
                            {l.os || "unknown"} · {l.cpus || "?"} CPUs {l.github_login ? `· @${l.github_login}` : ""}
                          </div>
                        </div>
                        <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 font-mono text-[10px] font-semibold text-emerald-300">
                          {l.active_subagents} active slots
                        </span>
                      </div>

                      <div className="mt-4">
                        <div className="flex justify-between text-[11px]">
                          <span className="text-slate-400">Free RAM</span>
                          <span className={`font-mono font-semibold ${lowRam ? "text-rose-400" : "text-emerald-300"}`}>
                            {l.free_ram_mb !== null ? `${l.free_ram_mb} MB` : "—"}
                          </span>
                        </div>
                        <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-slate-800">
                          <div
                            className={`h-full ${lowRam ? "bg-rose-500" : "bg-cyan-400"}`}
                            style={{ width: `${usedPct}%` }}
                          />
                        </div>
                      </div>

                      {l.detected_clis && l.detected_clis.length > 0 && (
                        <div className="mt-3 flex flex-wrap gap-1.5">
                          {l.detected_clis.map((cli) => (
                            <span
                              key={cli}
                              className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 font-mono text-[10px] text-cyan-300"
                            >
                              {cli}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>

            <div className="overflow-hidden rounded-2xl border border-slate-800 bg-[#0e1526]">
              <div className="border-b border-slate-800 px-4 py-3 text-xs font-semibold uppercase tracking-wider text-slate-400">
                Registered Swarm Agents ({snap.agents.length})
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-800 bg-[#090d16] text-slate-400">
                    <tr>
                      <th className="px-4 py-2.5">Agent ID</th>
                      <th className="px-4 py-2.5">Laptop</th>
                      <th className="px-4 py-2.5">Role</th>
                      <th className="px-4 py-2.5">Status</th>
                      <th className="px-4 py-2.5">Current Task</th>
                      <th className="px-4 py-2.5">Allowed Paths</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {snap.agents.map((a) => (
                      <tr key={a.agent_id} className="hover:bg-slate-900/40">
                        <td className="px-4 py-2.5 font-mono text-cyan-300">{a.agent_id}</td>
                        <td className="px-4 py-2.5 text-slate-300">{a.laptop_id}</td>
                        <td className="px-4 py-2.5 text-slate-300">{a.role}</td>
                        <td className="px-4 py-2.5">
                          <span
                            className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                              a.status === "ONLINE" || a.status === "IDLE"
                                ? "bg-emerald-500/15 text-emerald-300"
                                : a.status === "BUSY"
                                  ? "bg-cyan-500/15 text-cyan-300"
                                  : "bg-rose-500/15 text-rose-300"
                            }`}
                          >
                            {a.status}
                          </span>
                        </td>
                        <td className="px-4 py-2.5 font-mono text-slate-400">{a.current_task_id || "—"}</td>
                        <td className="px-4 py-2.5 font-mono text-[11px] text-slate-400">
                          {a.allowed_paths.join(", ")}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* TAB 2: TASKS & LOCKS */}
        {tab === "tasks" && (
          <div className="space-y-5">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-white">Task Board</h2>
              <button
                onClick={() => setShowNewTask((v) => !v)}
                className="inline-flex items-center gap-1.5 rounded-xl bg-cyan-400 px-3.5 py-1.5 text-xs font-bold text-slate-950 hover:bg-cyan-300"
              >
                <Plus className="h-3.5 w-3.5" />
                Create Task
              </button>
            </div>

            {showNewTask && (
              <div className="grid gap-3 rounded-2xl border border-cyan-500/30 bg-[#0e1526] p-4 sm:grid-cols-2">
                <input
                  type="text"
                  placeholder="Task Title (e.g. Build Login API)"
                  value={taskTitle}
                  onChange={(e) => setTaskTitle(e.target.value)}
                  className="rounded-xl border border-slate-800 bg-[#090d16] px-3 py-2 text-xs text-white"
                />
                <div className="flex gap-2">
                  <input
                    type="text"
                    placeholder="Role (frontend/backend)"
                    value={taskRole}
                    onChange={(e) => setTaskRole(e.target.value)}
                    className="flex-1 rounded-xl border border-slate-800 bg-[#090d16] px-3 py-2 text-xs text-white"
                  />
                  <select
                    value={taskPriority}
                    onChange={(e) => setTaskPriority(e.target.value as typeof taskPriority)}
                    className="rounded-xl border border-slate-800 bg-[#090d16] px-3 py-2 text-xs text-white"
                  >
                    {["CRITICAL", "HIGH", "MEDIUM", "LOW"].map((p) => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    ))}
                  </select>
                </div>
                <input
                  type="text"
                  placeholder="Scope paths (comma-separated globs, e.g. packages/auth/**)"
                  value={taskScopes}
                  onChange={(e) => setTaskScopes(e.target.value)}
                  className="rounded-xl border border-slate-800 bg-[#090d16] px-3 py-2 font-mono text-xs text-white sm:col-span-2"
                />
                <textarea
                  rows={2}
                  placeholder="Task description & acceptance criteria..."
                  value={taskDesc}
                  onChange={(e) => setTaskDesc(e.target.value)}
                  className="rounded-xl border border-slate-800 bg-[#090d16] px-3 py-2 text-xs text-white sm:col-span-2"
                />
                <div className="flex justify-end gap-2 sm:col-span-2">
                  <button
                    onClick={() => setShowNewTask(false)}
                    className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300"
                  >
                    Cancel
                  </button>
                  <button
                    onClick={handleCreateTask}
                    className="rounded-lg bg-cyan-400 px-4 py-1.5 text-xs font-bold text-slate-950"
                  >
                    Save Task
                  </button>
                </div>
              </div>
            )}

            <div className="overflow-hidden rounded-2xl border border-slate-800 bg-[#0e1526]">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-800 bg-[#090d16] text-slate-400">
                  <tr>
                    <th className="px-4 py-2.5">Task</th>
                    <th className="px-4 py-2.5">Status</th>
                    <th className="px-4 py-2.5">Role &amp; Scopes</th>
                    <th className="px-4 py-2.5">Holder / PR</th>
                    <th className="px-4 py-2.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {allTasks.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-4 py-8 text-center text-slate-500">
                        No tasks created yet. Create tasks manually or start the Orchestrator AI.
                      </td>
                    </tr>
                  ) : (
                    allTasks.map((t) => (
                      <tr key={t.task_id} className="hover:bg-slate-900/40">
                        <td className="px-4 py-3">
                          <div className="font-semibold text-white">{t.title}</div>
                          <div className="font-mono text-[10px] text-slate-500">
                            {t.task_id} · {t.priority}
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-[10px] text-cyan-300">
                            {t.status}
                          </span>
                        </td>
                        <td className="px-4 py-3">
                          <div className="text-slate-300">{t.owner_role}</div>
                          <div className="font-mono text-[10px] text-slate-500">{t.scope_paths.join(", ")}</div>
                        </td>
                        <td className="px-4 py-3 font-mono text-[11px] text-slate-300">
                          <div>{t.claimed_by || "unassigned"}</div>
                          {t.pr_url && (
                            <button
                              onClick={() => void openExternalUrl(t.pr_url!)}
                              className="inline-flex items-center gap-1 text-cyan-400 hover:underline"
                            >
                              PR #{t.pr_number} <ExternalLink className="h-3 w-3" />
                            </button>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right">
                          <div className="inline-flex gap-1.5">
                            {t.status === "OPEN" && (
                              <button
                                onClick={() =>
                                  void runAction(async () => {
                                    const res = await controlApi.dispatchTask({ taskId: t.task_id });
                                    notify(`Dispatched ${res.jobId} to ${res.targetAgentId}`);
                                  })
                                }
                                className="rounded-lg bg-cyan-500/20 px-2.5 py-1 text-[11px] font-semibold text-cyan-300 hover:bg-cyan-500/30"
                              >
                                Dispatch
                              </button>
                            )}
                            {t.status !== "KILLED" && t.status !== "MERGED" && (
                              <>
                                <button
                                  onClick={() =>
                                    void runAction(async () => {
                                      await controlApi.redoTask(t.task_id, "Re-run requested by Host.");
                                      notify(`Triggered redo for ${t.task_id}`);
                                    })
                                  }
                                  className="rounded-lg border border-slate-700 px-2 py-1 text-[11px] text-slate-300 hover:text-white"
                                >
                                  Redo
                                </button>
                                <button
                                  onClick={() =>
                                    void runAction(async () => {
                                      await controlApi.killTask(t.task_id, "Killed from Host UI");
                                      notify(`Killed ${t.task_id}`);
                                    })
                                  }
                                  className="rounded-lg border border-rose-500/40 px-2 py-1 text-[11px] text-rose-300 hover:bg-rose-500/20"
                                  title="Kill task"
                                >
                                  <Skull className="h-3 w-3" />
                                </button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            {/* Active Locks */}
            <div className="overflow-hidden rounded-2xl border border-slate-800 bg-[#0e1526]">
              <div className="flex items-center gap-2 border-b border-slate-800 px-4 py-3 text-xs font-semibold uppercase tracking-wider text-slate-400">
                <Lock className="h-3.5 w-3.5 text-amber-400" />
                <span>Active File / Scope Locks ({snap.active_locks.length})</span>
              </div>
              <div className="p-4 text-xs">
                {snap.active_locks.length === 0 ? (
                  <span className="text-slate-500">No active scope locks.</span>
                ) : (
                  <div className="grid gap-2 sm:grid-cols-2">
                    {snap.active_locks.map((lk) => (
                      <div key={lk.lock_id} className="rounded-xl border border-slate-800 bg-[#090d16] p-3">
                        <div className="font-mono text-cyan-300">{lk.path_pattern}</div>
                        <div className="mt-1 text-[11px] text-slate-400">
                          Holder: {lk.agent_id} ({lk.laptop_id}) · {lk.reason}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* TAB 3: PRS & JUDGES */}
        {tab === "judges" && (
          <div className="space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-[#0e1526] p-4">
              <div className="flex items-center gap-2 text-sm font-semibold text-white">
                <GitPullRequest className="h-4 w-4 text-cyan-400" />
                <span>Pull Requests &amp; Remote Judge Panels</span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="number"
                  min={1}
                  value={judgePrNum}
                  onChange={(e) => setJudgePrNum(e.target.value)}
                  className="w-24 rounded-lg border border-slate-700 bg-[#090d16] px-2.5 py-1.5 font-mono text-xs text-white"
                  placeholder="PR #"
                />
                <button
                  onClick={() =>
                    void runAction(async () => {
                      await controlApi.launchJudges({ prNumber: Number(judgePrNum) });
                      notify(`Launched remote judge panel for PR #${judgePrNum}`);
                    })
                  }
                  className="rounded-lg bg-cyan-400 px-3 py-1.5 text-xs font-bold text-slate-950 hover:bg-cyan-300"
                >
                  Launch Remote Judges
                </button>
                <button
                  onClick={handleRefreshPrs}
                  disabled={loadingPrs}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-200 hover:text-white"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${loadingPrs ? "animate-spin" : ""}`} />
                  Fetch Open PRs
                </button>
              </div>
            </div>

            {prs.length > 0 && (
              <div className="grid gap-3 md:grid-cols-2">
                {prs.map((pr) => (
                  <div key={pr.number} className="rounded-2xl border border-slate-800 bg-[#0e1526] p-4 text-xs">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="font-semibold text-white">
                          #{pr.number} {pr.title}
                        </div>
                        <div className="mt-0.5 font-mono text-[11px] text-slate-400">
                          {pr.headRefName} · by @{pr.author}
                        </div>
                      </div>
                      <button
                        onClick={() => void openExternalUrl(pr.url)}
                        className="text-cyan-400 hover:text-cyan-300"
                      >
                        <ExternalLink className="h-4 w-4" />
                      </button>
                    </div>
                    <div className="mt-3 flex gap-2">
                      <button
                        onClick={() =>
                          void runAction(async () => {
                            await controlApi.launchJudges({ prNumber: pr.number });
                            notify(`Dispatched judges for PR #${pr.number}`);
                          })
                        }
                        className="rounded-lg bg-cyan-500/20 px-2.5 py-1 font-semibold text-cyan-300 hover:bg-cyan-500/30"
                      >
                        Judge PR
                      </button>
                      <button
                        onClick={() =>
                          void runAction(async () => {
                            await controlApi.mergePr({ pr_number: pr.number });
                            notify(`Merged PR #${pr.number}`);
                            handleRefreshPrs();
                          })
                        }
                        className="rounded-lg bg-emerald-500 px-2.5 py-1 font-semibold text-slate-950 hover:bg-emerald-400"
                      >
                        Merge PR
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="rounded-2xl border border-slate-800 bg-[#0e1526] p-4">
              <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-slate-400">
                Judge Review Runs ({snap.judge_runs.length})
              </h3>
              {snap.judge_runs.length === 0 ? (
                <div className="text-xs text-slate-500">No judge runs dispatched yet.</div>
              ) : (
                <div className="space-y-2">
                  {snap.judge_runs.map((jr) => (
                    <div
                      key={jr.run_id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-[#090d16] px-3.5 py-2.5 text-xs"
                    >
                      <div>
                        <span className="font-semibold text-white">PR #{jr.pr_number}</span>{" "}
                        <span className="text-cyan-300">· {jr.label}</span>{" "}
                        <span className="font-mono text-[11px] text-slate-500">({jr.agent_id})</span>
                      </div>
                      <div className="flex items-center gap-2 font-mono">
                        <span className="text-slate-400">{jr.status}</span>
                        {jr.score !== null && (
                          <span
                            className={`rounded px-2 py-0.5 font-bold ${
                              jr.passed ? "bg-emerald-500/20 text-emerald-300" : "bg-rose-500/20 text-rose-300"
                            }`}
                          >
                            {jr.score}/10
                          </span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* TAB 4: ORCHESTRATOR & DECISIONS */}
        {tab === "orchestrator" && (
          <div className="grid gap-5 lg:grid-cols-2">
            {/* In-App Orchestrator + External IDE MCP */}
            <div className="space-y-4 rounded-2xl border border-slate-800 bg-[#0e1526] p-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-sm font-semibold text-white">
                  <Bot className="h-4 w-4 text-cyan-400" />
                  <span>Hybrid Orchestrator Control</span>
                </div>
                <span
                  className={`rounded-full px-2.5 py-0.5 font-mono text-[10px] font-semibold ${
                    host.orchestratorCli.running
                      ? "bg-emerald-500/20 text-emerald-300"
                      : "bg-slate-800 text-slate-400"
                  }`}
                >
                  {host.orchestratorCli.running ? `RUNNING (${host.orchestratorCli.adapter})` : "IDLE"}
                </span>
              </div>

              <div className="grid gap-2 sm:grid-cols-2 text-xs">
                <select
                  value={orchCli}
                  onChange={(e) => setOrchCli(e.target.value as CliAdapterId)}
                  className="rounded-xl border border-slate-800 bg-[#090d16] px-3 py-2 text-white"
                >
                  {["kiro-cli", "claude", "codex", "gemini", "cursor-agent", "opencode"].map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
                <input
                  type="text"
                  placeholder="Model (optional)"
                  value={orchModel}
                  onChange={(e) => setOrchModel(e.target.value)}
                  className="rounded-xl border border-slate-800 bg-[#090d16] px-3 py-2 text-white"
                />
                <textarea
                  rows={2}
                  placeholder="Optional instruction for Orchestrator CLI..."
                  value={orchExtraPrompt}
                  onChange={(e) => setOrchExtraPrompt(e.target.value)}
                  className="rounded-xl border border-slate-800 bg-[#090d16] px-3 py-2 text-white sm:col-span-2"
                />
              </div>

              <div className="flex flex-wrap gap-2">
                {!host.orchestratorCli.running ? (
                  <button
                    onClick={() =>
                      void runAction(async () => {
                        await controlApi.startOrchestratorCli({
                          adapter: orchCli,
                          model: orchModel.trim() || undefined,
                          extraPrompt: orchExtraPrompt.trim() || undefined
                        });
                        notify(`Started Orchestrator CLI (${orchCli})`);
                      })
                    }
                    className="inline-flex items-center gap-1.5 rounded-xl bg-cyan-400 px-3.5 py-2 text-xs font-bold text-slate-950 hover:bg-cyan-300"
                  >
                    <Play className="h-3.5 w-3.5 fill-current" />
                    Start In-App Orchestrator
                  </button>
                ) : (
                  <button
                    onClick={() =>
                      void runAction(async () => {
                        await controlApi.stopOrchestratorCli();
                        notify("Stopped Orchestrator CLI.");
                      })
                    }
                    className="inline-flex items-center gap-1.5 rounded-xl bg-rose-500 px-3.5 py-2 text-xs font-bold text-white"
                  >
                    <Square className="h-3.5 w-3.5 fill-current" />
                    Stop Orchestrator
                  </button>
                )}

                <button
                  onClick={() =>
                    void runAction(async () => {
                      const ides: ExternalIdeId[] = ["kiro", "claude", "cursor", "antigravity"];
                      const res = await controlApi.writeMcpConfigs(ides);
                      notify(`Wrote MCP config files: ${res.written.length}`);
                    })
                  }
                  className="rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-200 hover:text-white"
                >
                  Write External IDE MCP Configs
                </button>
              </div>

              <TerminalFeed logs={mergedOrchLogs} title="Orchestrator CLI Output" heightClass="h-64" />
            </div>

            {/* Decision Inbox */}
            <div className="space-y-4 rounded-2xl border border-slate-800 bg-[#0e1526] p-4">
              <div className="flex items-center gap-2 text-sm font-semibold text-white">
                <MessageSquare className="h-4 w-4 text-amber-400" />
                <span>Worker Decision Inbox ({snap.open_decisions.length})</span>
              </div>

              {snap.open_decisions.length === 0 ? (
                <div className="flex h-48 flex-col items-center justify-center rounded-xl border border-dashed border-slate-800 bg-[#090d16] text-xs text-slate-500">
                  <CheckCircle2 className="mb-2 h-6 w-6 text-emerald-500/60" />
                  All worker questions are resolved.
                </div>
              ) : (
                <div className="space-y-3">
                  {snap.open_decisions.map((dec) => (
                    <div key={dec.decision_id} className="rounded-xl border border-amber-500/30 bg-[#090d16] p-3.5 text-xs">
                      <div className="flex justify-between font-mono text-[11px] text-amber-300">
                        <span>{dec.from_agent_id} → {dec.target}</span>
                        <span>{dec.decision_id}</span>
                      </div>
                      <ul className="mt-2 space-y-1 text-slate-200">
                        {dec.questions.map((q) => (
                          <li key={q.id}>
                            <span className="font-mono text-cyan-300">{q.id}.</span> {q.question}{" "}
                            <span className="text-slate-500">[{q.expected_format}]</span>
                          </li>
                        ))}
                      </ul>
                      <div className="mt-3 flex gap-2">
                        <input
                          type="text"
                          placeholder="e.g. 1 yes / 2 jwt"
                          value={decisionAnswers[dec.decision_id] || ""}
                          onChange={(e) =>
                            setDecisionAnswers({ ...decisionAnswers, [dec.decision_id]: e.target.value })
                          }
                          className="flex-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-white"
                        />
                        <button
                          onClick={() =>
                            void runAction(async () => {
                              const ans = decisionAnswers[dec.decision_id] || "";
                              if (!ans.trim()) return;
                              await controlApi.answerDecision(dec.decision_id, ans.trim());
                              notify(`Answered ${dec.decision_id}`);
                            })
                          }
                          className="inline-flex items-center gap-1 rounded-lg bg-emerald-500 px-3 py-1.5 font-semibold text-slate-950"
                        >
                          <Send className="h-3 w-3" />
                          Reply
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* TAB 5: LIVE LOGS, FACTS & PIPELINE */}
        {tab === "logs" && (
          <div className="space-y-5">
            <TerminalFeed logs={mergedLogs} title="All Worker Slots Telemetry" heightClass="h-72" />

            <div className="grid gap-5 lg:grid-cols-2">
              <div className="space-y-3 rounded-2xl border border-slate-800 bg-[#0e1526] p-4 text-xs">
                <div className="flex items-center gap-2 text-sm font-semibold text-white">
                  <Database className="h-4 w-4 text-cyan-400" />
                  <span>Canonical Facts Registry (v{snap.contest_state.facts_version})</span>
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  <input
                    type="text"
                    placeholder="Namespace (e.g. spec)"
                    value={factNs}
                    onChange={(e) => setFactNs(e.target.value)}
                    className="rounded-lg border border-slate-800 bg-[#090d16] px-2.5 py-1.5 text-white"
                  />
                  <input
                    type="text"
                    placeholder="Key (e.g. api_port)"
                    value={factKey}
                    onChange={(e) => setFactKey(e.target.value)}
                    className="rounded-lg border border-slate-800 bg-[#090d16] px-2.5 py-1.5 text-white"
                  />
                  <input
                    type="text"
                    placeholder="Value"
                    value={factVal}
                    onChange={(e) => setFactVal(e.target.value)}
                    className="rounded-lg border border-slate-800 bg-[#090d16] px-2.5 py-1.5 text-white"
                  />
                  <input
                    type="text"
                    placeholder="Rationale"
                    value={factReason}
                    onChange={(e) => setFactReason(e.target.value)}
                    className="rounded-lg border border-slate-800 bg-[#090d16] px-2.5 py-1.5 text-white"
                  />
                </div>
                <button
                  onClick={() =>
                    void runAction(async () => {
                      if (!factKey.trim()) return;
                      await controlApi.setFact({
                        namespace: factNs.trim() || "spec",
                        key: factKey.trim(),
                        value: factVal.trim(),
                        rationale: factReason.trim() || "Updated from Host UI"
                      });
                      setFactKey("");
                      setFactVal("");
                      setFactReason("");
                      notify("Canonical fact published.");
                    })
                  }
                  className="rounded-lg bg-cyan-400 px-3 py-1.5 font-bold text-slate-950"
                >
                  Publish Fact
                </button>
              </div>

              {activePipeline && (
                <div className="space-y-3 rounded-2xl border border-slate-800 bg-[#0e1526] p-4">
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-semibold text-white">Live Pipeline Settings</span>
                    <button
                      onClick={() =>
                        void runAction(async () => {
                          await controlApi.updatePipeline({ config: activePipeline });
                          setDraftPipeline(null);
                          notify("Pipeline settings updated live.");
                        })
                      }
                      className="rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-bold text-slate-950"
                    >
                      Save Pipeline
                    </button>
                  </div>
                  <PipelineEditor value={activePipeline} onChange={setDraftPipeline} />
                </div>
              )}
            </div>
          </div>
        )}
      </main>

      <InviteModal
        open={inviteOpen}
        onClose={() => setInviteOpen(false)}
        sessionName={host.sessionName}
        inviteCode={host.inviteCode}
        reachableUrl={host.reachableUrl}
        connectivityMode={host.connectivityMode}
        approvalPolicy={host.approvalPolicy}
        pin={host.pin}
      />
    </div>
  );
}
