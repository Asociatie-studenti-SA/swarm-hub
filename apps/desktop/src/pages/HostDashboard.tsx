import {
  Bot,
  Cpu,
  ExternalLink,
  GitPullRequest,
  Layers,
  Plus,
  RefreshCw,
  Terminal
} from "lucide-react";
import { useState } from "react";
import { InviteModal } from "../components/InviteModal";
import { JoinApprovalBanner } from "../components/JoinApprovalBanner";
import { PipelineEditor } from "../components/PipelineEditor";
import { TerminalFeed } from "../components/TerminalFeed";
import { TopBar } from "../components/TopBar";
import { AppleRow, AppleSection, AppleSheet, StatusDot } from "../components/apple/Primitives";
import { controlApi, openExternalUrl } from "../lib/api";
import type {
  CliAdapterId,
  CodingAppId,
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
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [actionMsg, setActionMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Task creation sheet
  const [newTaskOpen, setNewTaskOpen] = useState(false);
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
  const [orchCli, setOrchCli] = useState<CliAdapterId>(installedClis[0]?.id || "agy");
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
      setNewTaskOpen(false);
      notify("Task created on Swarm Board.");
    });

  const activePipeline = draftPipeline || snap.pipeline?.config || null;

  const swarmGroup = [
    { id: "topology" as const, label: "Machines", count: snap.laptops.length, icon: Cpu },
    { id: "tasks" as const, label: "Tasks & Locks", count: snap.active_tasks.length, icon: Layers },
    { id: "judges" as const, label: "Pull Requests", count: snap.judge_runs.length, icon: GitPullRequest }
  ];
  const controlGroup = [
    { id: "orchestrator" as const, label: "Orchestrator", count: snap.open_decisions.length, icon: Bot },
    { id: "logs" as const, label: "Logs & Pipeline", count: 0, icon: Terminal }
  ];

  const agentTone = (status: string): "ok" | "busy" | "warn" | "error" | "idle" => {
    if (status === "ONLINE") return "ok";
    if (status === "BUSY") return "busy";
    if (status === "IDLE") return "idle";
    return "error";
  };

  return (
    <div className={sidebarOpen ? "apple-split apple-split--with-sidebar" : "apple-split"}>
      {/* Collapsible macOS Liquid Glass Sidebar (max 2 groups, no bottom critical actions) */}
      {sidebarOpen && (
        <aside className="apple-sidebar" aria-label="Swarm Navigation">
          <div>
            <div className="apple-sidebar-group-title">Swarm</div>
            <div className="space-y-0.5">
              {swarmGroup.map((item) => {
                const Icon = item.icon;
                const active = tab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    aria-current={active ? "page" : undefined}
                    onClick={() => setTab(item.id)}
                    className="apple-sidebar-item"
                  >
                    <span className="flex items-center gap-2.5">
                      <Icon
                        className="h-4 w-4"
                        style={{ color: active ? "var(--accent-text)" : "var(--label-2)" }}
                        aria-hidden="true"
                      />
                      <span>{item.label}</span>
                    </span>
                    {item.count > 0 && (
                      <span className="font-mono text-[12px] text-[var(--label-2)]">{item.count}</span>
                    )}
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
                const active = tab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    aria-current={active ? "page" : undefined}
                    onClick={() => setTab(item.id)}
                    className="apple-sidebar-item"
                  >
                    <span className="flex items-center gap-2.5">
                      <Icon
                        className="h-4 w-4"
                        style={{ color: active ? "var(--accent-text)" : "var(--label-2)" }}
                        aria-hidden="true"
                      />
                      <span>{item.label}</span>
                    </span>
                    {item.count > 0 && (
                      <span
                        className="rounded-full px-1.5 py-0.5 font-mono text-[11px] font-semibold"
                        style={{ background: "var(--fill-2)", color: "var(--orange-text)" }}
                      >
                        {item.count}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        </aside>
      )}

      {/* Main Column */}
      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar
          title={host.sessionName}
          subtitle={`${snap.pipeline?.repo_url || "Local repository"} · main ${snap.contest_state.latest_main_sha ? snap.contest_state.latest_main_sha.slice(0, 7) : "unset"} · Facts v${snap.contest_state.facts_version}`}
          connectivityMode={host.connectivityMode}
          isFrozen={snap.contest_state.is_frozen}
          showSidebarToggle
          sidebarOpen={sidebarOpen}
          onToggleSidebar={() => setSidebarOpen((v) => !v)}
          onToggleFreeze={() =>
            void runAction(async () => {
              await controlApi.setFreeze(!snap.contest_state.is_frozen);
              notify(snap.contest_state.is_frozen ? "Merges resumed." : "Swarm merges frozen.");
            })
          }
          onShowInvite={() => setInviteOpen(true)}
          onOpenDoctor={onOpenDoctor}
          onLeave={onStopHost}
          leaveLabel="Stop Hub"
          doctor={doctor}
        />

        {/* Narrow-viewport Navigation Strip (< 900px or when sidebar collapsed) */}
        <div
          className={`flex flex-wrap gap-1 px-5 py-2 ${sidebarOpen ? "md:hidden" : ""}`}
          style={{
            background: "var(--bg-cell)",
            borderBottom: "0.5px solid var(--separator)"
          }}
        >
          {[...swarmGroup, ...controlGroup].map((item) => {
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`apple-btn ${active ? "apple-btn--tinted" : "apple-btn--plain"}`}
              >
                {item.label}
                {item.count > 0 ? ` (${item.count})` : ""}
              </button>
            );
          })}
        </div>

        <JoinApprovalBanner
          pending={snap.pending_pairings}
          onApprove={(id) =>
            void runAction(async () => {
              await controlApi.approvePairing(id);
              notify("Worker approved.");
            })
          }
          onReject={(id) =>
            void runAction(async () => {
              await controlApi.rejectPairing(id, "Declined by Host");
              notify("Worker request declined.");
            })
          }
        />

        <main className="mx-auto w-full max-w-6xl flex-1 space-y-6 p-6">
          {error && (
            <div
              className="rounded-[12px] px-4 py-3 text-[13px]"
              style={{
                background: "var(--bg-cell)",
                border: "0.5px solid var(--red)",
                color: "var(--red-text)"
              }}
            >
              {error}
            </div>
          )}
          {actionMsg && (
            <div
              className="rounded-[12px] px-4 py-3 text-[13px]"
              style={{
                background: "var(--bg-cell)",
                border: "0.5px solid var(--green)",
                color: "var(--green-text)"
              }}
            >
              {actionMsg}
            </div>
          )}

          {/* TAB 1: MACHINES & AGENTS */}
          {tab === "topology" && (
            <div className="space-y-6">
              <AppleSection title={`Connected Laptops (${snap.laptops.length})`}>
                {snap.laptops.length === 0 ? (
                  <div className="px-4 py-8 text-center text-[13px] text-[var(--label-2)]">
                    No worker laptops connected yet. Choose <strong>Invite...</strong> in the toolbar to share a join code or QR.
                  </div>
                ) : (
                  snap.laptops.map((l) => {
                    const total = l.total_ram_mb || 16384;
                    const free = l.free_ram_mb ?? 0;
                    const usedPct = Math.max(4, Math.min(100, Math.round(((total - free) / total) * 100)));
                    const lowRam =
                      l.free_ram_mb !== null &&
                      l.free_ram_mb < (snap.pipeline?.config.reserveRamMb ?? 1536);

                    return (
                      <div key={l.laptop_id} className="apple-list-row apple-list-row--stack">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <div className="text-[14px] font-semibold text-[var(--label)]">
                              {l.laptop_id}{" "}
                              <span className="font-normal text-[12px] text-[var(--label-2)]">
                                · {l.os || "unknown"} · {l.cpus || "?"} CPUs
                                {l.github_login ? ` · @${l.github_login}` : ""}
                              </span>
                            </div>
                            {l.detected_clis && l.detected_clis.length > 0 && (
                              <div className="mt-0.5 font-mono text-[11px] text-[var(--label-2)]">
                                CLIs: {l.detected_clis.join(", ")}
                              </div>
                            )}
                          </div>
                          <div className="text-right font-mono text-[12px]">
                            <div style={{ color: lowRam ? "var(--red-text)" : "var(--green-text)" }}>
                              {l.free_ram_mb !== null ? `${l.free_ram_mb} MB free` : "—"}
                            </div>
                            <div className="text-[11px] text-[var(--label-2)]">
                              {l.active_subagents} active slots
                            </div>
                          </div>
                        </div>
                        <div className="h-1.5 overflow-hidden rounded-full" style={{ background: "var(--fill-2)" }}>
                          <div
                            className="h-full rounded-full"
                            style={{
                              width: `${usedPct}%`,
                              background: lowRam ? "var(--red)" : "var(--accent)"
                            }}
                          />
                        </div>
                      </div>
                    );
                  })
                )}
              </AppleSection>

              <div className="space-y-2">
                <div className="apple-list-header">
                  <span>Registered Agents ({snap.agents.length})</span>
                </div>
                <div className="apple-table-wrap overflow-x-auto">
                  <table className="apple-table">
                    <thead>
                      <tr>
                        <th>Agent</th>
                        <th>Laptop</th>
                        <th>Role</th>
                        <th>Status</th>
                        <th>Task</th>
                        <th>Scope</th>
                      </tr>
                    </thead>
                    <tbody>
                      {snap.agents.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="text-center text-[var(--label-2)]">
                            No agents registered yet.
                          </td>
                        </tr>
                      ) : (
                        snap.agents.map((a) => (
                          <tr key={a.agent_id}>
                            <td className="font-mono text-[12px] text-[var(--accent-text)]">{a.agent_id}</td>
                            <td>{a.laptop_id}</td>
                            <td>{a.role}</td>
                            <td>
                              <StatusDot tone={agentTone(a.status)} label={a.status} />
                            </td>
                            <td className="font-mono text-[12px] text-[var(--label-2)]">
                              {a.current_task_id || "—"}
                            </td>
                            <td className="font-mono text-[12px] text-[var(--label-2)]">
                              {a.allowed_paths.join(", ")}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* TAB 2: TASKS & LOCKS */}
          {tab === "tasks" && (
            <div className="space-y-6">
              <div className="flex items-center justify-between">
                <h2 className="text-[18px] font-semibold text-[var(--label)]">Task Board</h2>
                <button
                  type="button"
                  onClick={() => setNewTaskOpen(true)}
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
                      <th>Title</th>
                      <th>Status</th>
                      <th>Role &amp; Scopes</th>
                      <th>Holder / PR</th>
                      <th className="text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {allTasks.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="py-8 text-center text-[var(--label-2)]">
                          No tasks created yet. Click <strong>New Task...</strong> or start the Orchestrator.
                        </td>
                      </tr>
                    ) : (
                      allTasks.map((t) => (
                        <tr key={t.task_id}>
                          <td>
                            <div className="font-medium text-[var(--label)]">{t.title}</div>
                            <div className="font-mono text-[11px] text-[var(--label-2)]">
                              {t.task_id} · {t.priority}
                            </div>
                          </td>
                          <td>
                            <StatusDot
                              tone={
                                t.status === "MERGED"
                                  ? "ok"
                                  : t.status === "CLAIMED" || t.status === "READY_FOR_MERGE"
                                    ? "busy"
                                    : t.status === "KILLED"
                                      ? "error"
                                      : "idle"
                              }
                              label={t.status}
                            />
                          </td>
                          <td>
                            <div>{t.owner_role}</div>
                            <div className="font-mono text-[11px] text-[var(--label-2)]">
                              {t.scope_paths.join(", ")}
                            </div>
                          </td>
                          <td className="font-mono text-[12px]">
                            <div className="text-[var(--label-2)]">{t.claimed_by || "unassigned"}</div>
                            {t.pr_url && (
                              <button
                                type="button"
                                onClick={() => void openExternalUrl(t.pr_url!)}
                                className="inline-flex items-center gap-1 text-[var(--accent-text)] hover:underline"
                              >
                                PR #{t.pr_number} <ExternalLink className="h-3 w-3" />
                              </button>
                            )}
                          </td>
                          <td className="text-right">
                            <div className="inline-flex items-center gap-1.5">
                              {t.status === "OPEN" && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    void runAction(async () => {
                                      const res = await controlApi.dispatchTask({ taskId: t.task_id });
                                      notify(`Dispatched ${res.jobId} to ${res.targetAgentId}`);
                                    })
                                  }
                                  className="apple-btn apple-btn--tinted"
                                >
                                  Dispatch
                                </button>
                              )}
                              {t.status !== "KILLED" && t.status !== "MERGED" && (
                                <>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      void runAction(async () => {
                                        await controlApi.redoTask(t.task_id, "Re-run requested by Host.");
                                        notify(`Triggered redo for ${t.task_id}`);
                                      })
                                    }
                                    className="apple-btn apple-btn--neutral"
                                  >
                                    Redo
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      void runAction(async () => {
                                        await controlApi.killTask(t.task_id, "Killed from Host UI");
                                        notify(`Killed ${t.task_id}`);
                                      })
                                    }
                                    className="apple-btn apple-btn--destructive"
                                  >
                                    Kill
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

              <AppleSection title={`Active File Locks (${snap.active_locks.length})`}>
                {snap.active_locks.length === 0 ? (
                  <div className="px-4 py-4 text-[13px] text-[var(--label-2)]">No active scope locks.</div>
                ) : (
                  snap.active_locks.map((lk) => (
                    <AppleRow
                      key={lk.lock_id}
                      label={<code className="text-[13px]">{lk.path_pattern}</code>}
                      subtitle={`${lk.agent_id} (${lk.laptop_id}) · ${lk.reason}`}
                    />
                  ))
                )}
              </AppleSection>
            </div>
          )}

          {/* TAB 3: PULL REQUESTS & JUDGES */}
          {tab === "judges" && (
            <div className="space-y-6">
              <AppleSection title="Remote Judge Panel">
                <AppleRow
                  label="Review Pull Request"
                  subtitle="Dispatches read-only judges across online workers"
                  trailing={
                    <div className="flex items-center gap-2">
                      <input
                        type="number"
                        min={1}
                        value={judgePrNum}
                        onChange={(e) => setJudgePrNum(e.target.value)}
                        aria-label="Pull Request Number"
                        className="apple-field w-20 text-right font-mono"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          void runAction(async () => {
                            await controlApi.launchJudges({ prNumber: Number(judgePrNum) });
                            notify(`Launched remote judge panel for PR #${judgePrNum}`);
                          })
                        }
                        className="apple-btn apple-btn--prominent"
                      >
                        Run Judges
                      </button>
                      <button
                        type="button"
                        onClick={handleRefreshPrs}
                        disabled={loadingPrs}
                        className="apple-btn apple-btn--neutral"
                      >
                        <RefreshCw className={`h-3.5 w-3.5 ${loadingPrs ? "animate-spin" : ""}`} />
                        <span>Fetch PRs</span>
                      </button>
                    </div>
                  }
                />
              </AppleSection>

              {prs.length > 0 && (
                <AppleSection title={`Open Pull Requests (${prs.length})`}>
                  {prs.map((pr) => (
                    <AppleRow
                      key={pr.number}
                      label={`#${pr.number} ${pr.title}`}
                      subtitle={`${pr.headRefName} · @${pr.author}`}
                      trailing={
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => void openExternalUrl(pr.url)}
                            className="apple-btn apple-btn--plain"
                            aria-label={`Open PR #${pr.number}`}
                          >
                            <ExternalLink className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              void runAction(async () => {
                                await controlApi.launchJudges({ prNumber: pr.number });
                                notify(`Dispatched judges for PR #${pr.number}`);
                              })
                            }
                            className="apple-btn apple-btn--tinted"
                          >
                            Judge
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              void runAction(async () => {
                                await controlApi.mergePr({ pr_number: pr.number });
                                notify(`Merged PR #${pr.number}`);
                                handleRefreshPrs();
                              })
                            }
                            className="apple-btn apple-btn--prominent"
                          >
                            Merge
                          </button>
                        </div>
                      }
                    />
                  ))}
                </AppleSection>
              )}

              <AppleSection title={`Judge Review Runs (${snap.judge_runs.length})`}>
                {snap.judge_runs.length === 0 ? (
                  <div className="px-4 py-5 text-center text-[13px] text-[var(--label-2)]">
                    No judge runs dispatched yet.
                  </div>
                ) : (
                  snap.judge_runs.map((jr) => (
                    <AppleRow
                      key={jr.run_id}
                      label={`PR #${jr.pr_number} · ${jr.label}`}
                      subtitle={jr.agent_id}
                      trailing={
                        <div className="flex items-center gap-3">
                          <StatusDot
                            tone={jr.passed === true ? "ok" : jr.passed === false ? "error" : "busy"}
                            label={jr.score !== null ? `${jr.score}/10` : jr.status}
                          />
                        </div>
                      }
                    />
                  ))
                )}
              </AppleSection>
            </div>
          )}

          {/* TAB 4: ORCHESTRATOR & DECISIONS */}
          {tab === "orchestrator" && (
            <div className="grid gap-6 lg:grid-cols-2">
              <div className="space-y-4">
                <AppleSection title="Open in AI Coding App">
                  <div className="apple-list-row apple-list-row--stack">
                    <div className="text-[13px] text-[var(--label-2)]">
                      Writes MCP configuration and opens your workspace directly in your preferred AI coding app.
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {(
                        [
                          { id: "antigravity", label: "Antigravity" },
                          { id: "kiro-crew", label: "Kiro Crew" },
                          { id: "codex", label: "Codex" },
                          { id: "claude-code", label: "Claude Code" }
                        ] as Array<{ id: CodingAppId; label: string }>
                      ).map((app) => (
                        <button
                          key={app.id}
                          type="button"
                          onClick={() =>
                            void runAction(async () => {
                              const res = await controlApi.launchCodingApp(app.id);
                              notify(res.message);
                            })
                          }
                          className="apple-btn apple-btn--tinted"
                        >
                          Open {app.label}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="apple-list-row flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        void runAction(async () => {
                          const ides: ExternalIdeId[] = ["antigravity", "kiro", "codex", "claude", "cursor"];
                          const res = await controlApi.writeMcpConfigs(ides);
                          notify(`Configured MCP for ${res.written.length} files.`);
                        })
                      }
                      className="apple-btn apple-btn--neutral"
                    >
                      Sync All App MCP Configs
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        void runAction(async () => {
                          const res = await controlApi.getOrchestratorPrompt();
                          await navigator.clipboard.writeText(res.prompt);
                          notify("Copied Orchestrator bootstrap prompt to clipboard.");
                        })
                      }
                      className="apple-btn apple-btn--neutral"
                    >
                      Copy Orchestrator Prompt
                    </button>
                  </div>
                </AppleSection>

                <AppleSection
                  title="Headless CLI Runner"
                  action={
                    <StatusDot
                      tone={host.orchestratorCli.running ? "ok" : "idle"}
                      label={host.orchestratorCli.running ? `Running (${host.orchestratorCli.adapter})` : "Idle"}
                    />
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
                        <option value="agy">Antigravity (agy)</option>
                        <option value="kiro-cli">Kiro Crew (kiro-cli)</option>
                        <option value="codex">Codex (codex)</option>
                        <option value="claude">Claude Code (claude)</option>
                        <option value="gemini">Gemini CLI</option>
                        <option value="cursor-agent">Cursor Agent</option>
                        <option value="opencode">OpenCode</option>
                      </select>
                    }
                  />
                  <AppleRow
                    label="Model"
                    trailing={
                      <input
                        type="text"
                        placeholder="Default"
                        value={orchModel}
                        onChange={(e) => setOrchModel(e.target.value)}
                        className="apple-field w-44"
                      />
                    }
                  />
                  <div className="apple-list-row apple-list-row--stack">
                    <span className="text-[13px] font-medium text-[var(--label)]">Additional Prompt</span>
                    <textarea
                      rows={2}
                      placeholder="Optional instruction..."
                      value={orchExtraPrompt}
                      onChange={(e) => setOrchExtraPrompt(e.target.value)}
                      className="apple-textarea"
                    />
                  </div>
                  <div className="apple-list-row flex-wrap gap-2">
                    {!host.orchestratorCli.running ? (
                      <button
                        type="button"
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
                        className="apple-btn apple-btn--prominent"
                      >
                        Start Headless CLI
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() =>
                          void runAction(async () => {
                            await controlApi.stopOrchestratorCli();
                            notify("Stopped Orchestrator CLI.");
                          })
                        }
                        className="apple-btn apple-btn--destructive-fill"
                      >
                        Stop CLI
                      </button>
                    )}
                  </div>
                </AppleSection>

                <TerminalFeed logs={mergedOrchLogs} title="Orchestrator Output" heightClass="h-60" />
              </div>

              <div className="space-y-4">
                <AppleSection title={`Decision Inbox (${snap.open_decisions.length})`}>
                  {snap.open_decisions.length === 0 ? (
                    <div className="px-4 py-12 text-center text-[13px] text-[var(--label-2)]">
                      No open questions from workers.
                    </div>
                  ) : (
                    snap.open_decisions.map((dec) => (
                      <div key={dec.decision_id} className="apple-list-row apple-list-row--stack">
                        <div className="flex justify-between text-[12px] text-[var(--label-2)]">
                          <span className="font-medium text-[var(--label)]">
                            {dec.from_agent_id} → {dec.target}
                          </span>
                          <span className="font-mono">{dec.decision_id}</span>
                        </div>
                        <ul className="space-y-1 text-[13px] text-[var(--label)]">
                          {dec.questions.map((q) => (
                            <li key={q.id}>
                              <span className="font-mono text-[var(--accent-text)]">{q.id}.</span> {q.question}{" "}
                              <span className="text-[11px] text-[var(--label-2)]">[{q.expected_format}]</span>
                            </li>
                          ))}
                        </ul>
                        <div className="flex gap-2">
                          <input
                            type="text"
                            placeholder="1 yes / 2 jwt"
                            value={decisionAnswers[dec.decision_id] || ""}
                            onChange={(e) =>
                              setDecisionAnswers({ ...decisionAnswers, [dec.decision_id]: e.target.value })
                            }
                            className="apple-field flex-1"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              void runAction(async () => {
                                const ans = decisionAnswers[dec.decision_id] || "";
                                if (!ans.trim()) return;
                                await controlApi.answerDecision(dec.decision_id, ans.trim());
                                notify(`Answered ${dec.decision_id}`);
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
            </div>
          )}

          {/* TAB 5: LOGS & PIPELINE */}
          {tab === "logs" && (
            <div className="space-y-6">
              <TerminalFeed logs={mergedLogs} title="Worker Slots Telemetry" heightClass="h-64" />

              <div className="grid gap-6 lg:grid-cols-2">
                <AppleSection title={`Canonical Facts (v${snap.contest_state.facts_version})`}>
                  <div className="apple-list-row apple-list-row--stack">
                    <div className="grid gap-2.5 sm:grid-cols-2">
                      <input
                        type="text"
                        placeholder="Namespace (spec)"
                        value={factNs}
                        onChange={(e) => setFactNs(e.target.value)}
                        className="apple-field"
                      />
                      <input
                        type="text"
                        placeholder="Key (api_port)"
                        value={factKey}
                        onChange={(e) => setFactKey(e.target.value)}
                        className="apple-field"
                      />
                      <input
                        type="text"
                        placeholder="Value"
                        value={factVal}
                        onChange={(e) => setFactVal(e.target.value)}
                        className="apple-field"
                      />
                      <input
                        type="text"
                        placeholder="Rationale"
                        value={factReason}
                        onChange={(e) => setFactReason(e.target.value)}
                        className="apple-field"
                      />
                    </div>
                    <div className="flex justify-end">
                      <button
                        type="button"
                        onClick={() =>
                          void runAction(async () => {
                            if (!factKey.trim()) return;
                            await controlApi.setFact({
                              namespace: factNs.trim() || "spec",
                              key: factKey.trim(),
                              value: factVal.trim(),
                              rationale: factReason.trim() || "Updated from Host"
                            });
                            setFactKey("");
                            setFactVal("");
                            setFactReason("");
                            notify("Canonical fact published.");
                          })
                        }
                        className="apple-btn apple-btn--prominent"
                      >
                        Publish Fact
                      </button>
                    </div>
                  </div>
                </AppleSection>

                {activePipeline && (
                  <div className="space-y-4">
                    <div className="flex items-center justify-between">
                      <span className="text-[14px] font-semibold text-[var(--label)]">Live Pipeline</span>
                      <button
                        type="button"
                        onClick={() =>
                          void runAction(async () => {
                            await controlApi.updatePipeline({ config: activePipeline });
                            setDraftPipeline(null);
                            notify("Pipeline updated.");
                          })
                        }
                        className="apple-btn apple-btn--prominent"
                      >
                        Save Changes
                      </button>
                    </div>
                    <PipelineEditor value={activePipeline} onChange={setDraftPipeline} />
                  </div>
                )}
              </div>
            </div>
          )}
        </main>
      </div>

      {/* New Task Sheet */}
      <AppleSheet
        open={newTaskOpen}
        onClose={() => setNewTaskOpen(false)}
        title="New Task"
        subtitle="Create a scoped subtask on the shared Swarm Board"
        maxWidth="max-w-lg"
      >
        <AppleSection>
          <AppleRow
            label="Title"
            trailing={
              <input
                type="text"
                placeholder="Build Auth API"
                value={taskTitle}
                onChange={(e) => setTaskTitle(e.target.value)}
                className="apple-field w-64"
              />
            }
          />
          <AppleRow
            label="Owner Role"
            trailing={
              <input
                type="text"
                placeholder="frontend"
                value={taskRole}
                onChange={(e) => setTaskRole(e.target.value)}
                className="apple-field w-44"
              />
            }
          />
          <AppleRow
            label="Priority"
            trailing={
              <select
                value={taskPriority}
                onChange={(e) => setTaskPriority(e.target.value as typeof taskPriority)}
                className="apple-select w-36"
              >
                {["CRITICAL", "HIGH", "MEDIUM", "LOW"].map((p) => (
                  <option key={p} value={p}>
                    {p}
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
                placeholder="src/**"
                value={taskScopes}
                onChange={(e) => setTaskScopes(e.target.value)}
                className="apple-field w-64 font-mono text-[12px]"
              />
            }
          />
          <div className="apple-list-row apple-list-row--stack">
            <span className="text-[14px] font-medium text-[var(--label)]">Description</span>
            <textarea
              rows={3}
              placeholder="Acceptance criteria & notes..."
              value={taskDesc}
              onChange={(e) => setTaskDesc(e.target.value)}
              className="apple-textarea"
            />
          </div>
        </AppleSection>
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={() => setNewTaskOpen(false)}
            className="apple-btn apple-btn--neutral"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleCreateTask}
            disabled={!taskTitle.trim()}
            className="apple-btn apple-btn--prominent"
          >
            Save Task
          </button>
        </div>
      </AppleSheet>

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
