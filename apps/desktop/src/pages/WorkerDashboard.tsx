import { useState } from "react";
import { TerminalFeed } from "../components/TerminalFeed";
import { TopBar } from "../components/TopBar";
import { AppleRow, AppleSection, StatusDot } from "../components/apple/Primitives";
import { controlApi } from "../lib/api";
import type { CodingAppId, ControlSnapshot, DoctorReport, RunnerLogEntry } from "../lib/types";

interface WorkerDashboardProps {
  worker: NonNullable<ControlSnapshot["worker"]>;
  doctor: DoctorReport | null;
  liveLogs: RunnerLogEntry[];
  onOpenDoctor: () => void;
  onStopWorker: () => void;
}

export function WorkerDashboard({
  worker,
  doctor,
  liveLogs,
  onOpenDoctor,
  onStopWorker
}: WorkerDashboardProps) {
  const runner = worker.runner;
  const logs = liveLogs.length > 0 ? liveLogs : worker.logs;
  const [appNotice, setAppNotice] = useState<string | null>(null);

  const updateSettings = (patch: { reserveRamMb?: number; maxSlots?: number | "auto"; paused?: boolean }) => {
    void controlApi.updateWorkerSettings(patch).catch(() => {});
  };

  const openApp = (appId: CodingAppId) => {
    void controlApi
      .launchCodingApp(appId, runner?.repoDir)
      .then((res) => setAppNotice(res.message))
      .catch((err) => setAppNotice(err instanceof Error ? err.message : String(err)));
  };

  const freeRamMb = runner?.freeRamMb ?? 0;
  const totalRamMb = runner?.totalRamMb ?? 16384;
  const usedPct = Math.max(4, Math.min(100, Math.round(((totalRamMb - freeRamMb) / totalRamMb) * 100)));

  return (
    <div className="min-h-screen pb-14">
      <TopBar
        title={runner?.agentId || worker.pairing.assignedAgentId || "Worker Node"}
        subtitle={`${worker.pairing.hubUrl} · ${runner?.role || worker.pairing.assignedRole || "worker"} · ${worker.pairing.repoUrl || "local"}`}
        onOpenDoctor={onOpenDoctor}
        onLeave={onStopWorker}
        leaveLabel="Disconnect"
        doctor={doctor}
      />

      <main className="mx-auto max-w-[860px] space-y-6 p-6">
        {runner?.hubFrozen && (
          <div
            className="rounded-[12px] px-4 py-3 text-[13px]"
            style={{
              background: "var(--bg-cell)",
              border: "0.5px solid var(--red)",
              color: "var(--red-text)"
            }}
          >
            Hub Merge Freeze is active — build jobs are held while read-only judge jobs continue.
          </div>
        )}

        {runner?.lastError && (
          <div
            className="rounded-[12px] px-4 py-3 text-[13px]"
            style={{
              background: "var(--bg-cell)",
              border: "0.5px solid var(--orange)",
              color: "var(--orange-text)"
            }}
          >
            Last sync notice: {runner.lastError}
          </div>
        )}

        <AppleSection
          title="Worker Status & Resources"
          action={
            <button
              type="button"
              onClick={() => updateSettings({ paused: !runner?.paused })}
              className={`apple-btn ${runner?.paused ? "apple-btn--prominent" : "apple-btn--tinted"}`}
            >
              {runner?.paused ? "Resume Pickup" : "Pause New Jobs"}
            </button>
          }
        >
          <AppleRow
            label="Runner State"
            trailing={
              <StatusDot
                tone={runner?.paused ? "warn" : runner?.running ? "ok" : "busy"}
                label={runner?.paused ? "Paused (Draining)" : runner?.running ? "Online" : "Starting"}
              />
            }
          />
          <AppleRow
            label="Workspace"
            trailing={<code className="text-[12px] text-[var(--label-2)]">{runner?.repoDir || "..."}</code>}
          />
          <AppleRow
            label="Execution Mode"
            trailing={
              <code className="text-[12px] text-[var(--accent-text)]">
                {runner?.executionMode === "coding-app"
                  ? `${runner.codingApp || "Coding App"}${runner.autoRunWithAppCli ? ` + ${runner.cliAdapter}` : " (MCP interactive)"}`
                  : runner?.cliAdapter || "..."}
              </code>
            }
          />
          <div className="apple-list-row apple-list-row--stack">
            <div className="text-[13px] font-medium text-[var(--label)]">Open Workspace in AI Coding App</div>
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
                  onClick={() => openApp(app.id)}
                  className="apple-btn apple-btn--tinted"
                >
                  Open {app.label}
                </button>
              ))}
            </div>
            {appNotice && <div className="text-[12px] text-[var(--label-2)]">{appNotice}</div>}
          </div>
          <div className="apple-list-row apple-list-row--stack">
            <div className="flex justify-between text-[13px]">
              <span className="font-medium text-[var(--label)]">System Memory</span>
              <span className="font-mono text-[var(--label-2)]">
                {freeRamMb} MB free / {totalRamMb} MB total
              </span>
            </div>
            <div className="h-2 overflow-hidden rounded-full" style={{ background: "var(--fill-2)" }}>
              <div
                className="h-full rounded-full transition-all"
                style={{ width: `${usedPct}%`, background: "var(--accent)" }}
              />
            </div>
          </div>
          <div className="apple-list-row apple-list-row--stack">
            <div className="flex justify-between text-[14px]">
              <span className="font-medium text-[var(--label)]">Safety RAM Reserve Floor</span>
              <span className="font-mono text-[13px] font-semibold text-[var(--accent-text)]">
                {runner?.reserveRamMb ?? 1536} MB
              </span>
            </div>
            <input
              type="range"
              min={512}
              max={6144}
              step={256}
              value={runner?.reserveRamMb ?? 1536}
              onChange={(e) => updateSettings({ reserveRamMb: Number(e.target.value) })}
              aria-label="Safety RAM Reserve Floor"
              className="w-full accent-[var(--accent)]"
            />
          </div>
          <AppleRow
            label="Max Parallel Slots"
            subtitle={`${runner?.activeSlots.length ?? 0} running / ${runner?.allowedSlotsNow ?? 0} allowed now`}
            trailing={
              <select
                value={String(runner?.maxSlots ?? "auto")}
                onChange={(e) =>
                  updateSettings({ maxSlots: e.target.value === "auto" ? "auto" : Number(e.target.value) })
                }
                className="apple-select w-36 font-mono"
              >
                <option value="auto">Auto</option>
                {[1, 2, 3, 4, 6, 8, 12, 16].map((n) => (
                  <option key={n} value={n}>
                    {n} slots
                  </option>
                ))}
              </select>
            }
          />
        </AppleSection>

        <AppleSection title={`Active Worktree Slots (${runner?.activeSlots.length ?? 0})`}>
          {!runner || runner.activeSlots.length === 0 ? (
            <div className="px-4 py-6 text-center text-[13px] text-[var(--label-2)]">
              Idle — waiting for signed jobs from Orchestrator.
            </div>
          ) : (
            runner.activeSlots.map((slot) => (
              <AppleRow
                key={slot.slot}
                label={`Slot #${slot.slot} · ${slot.jobId}`}
                subtitle={slot.worktreePath}
                trailing={
                  <span className="font-mono text-[12px] text-[var(--label-2)]">
                    {slot.role} · {slot.model}
                  </span>
                }
              />
            ))
          )}
        </AppleSection>

        <TerminalFeed logs={logs} title="Worker Output" heightClass="h-72" />
      </main>
    </div>
  );
}
