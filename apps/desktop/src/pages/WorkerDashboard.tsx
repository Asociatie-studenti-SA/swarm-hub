import { Cpu, FolderGit2, PauseCircle, PlayCircle, ShieldAlert, Sliders } from "lucide-react";
import { TerminalFeed } from "../components/TerminalFeed";
import { TopBar } from "../components/TopBar";
import { controlApi } from "../lib/api";
import type { ControlSnapshot, DoctorReport, RunnerLogEntry } from "../lib/types";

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

  const updateSettings = (patch: { reserveRamMb?: number; maxSlots?: number | "auto"; paused?: boolean }) => {
    void controlApi.updateWorkerSettings(patch).catch(() => {});
  };

  const freeRamMb = runner?.freeRamMb ?? 0;
  const totalRamMb = runner?.totalRamMb ?? 16384;
  const usedPct = Math.max(5, Math.min(100, Math.round(((totalRamMb - freeRamMb) / totalRamMb) * 100)));

  return (
    <div className="flex min-h-screen flex-col bg-[#090d16]">
      <TopBar
        title={runner?.agentId || worker.pairing.assignedAgentId || "Worker Node"}
        subtitle={`Hub: ${worker.pairing.hubUrl} · Role: ${runner?.role || worker.pairing.assignedRole || "worker"} · Repo: ${worker.pairing.repoUrl || "local"}`}
        modeLabel="WORKER"
        onOpenDoctor={onOpenDoctor}
        onLeave={onStopWorker}
        leaveLabel="Disconnect"
        doctor={doctor}
      />

      <main className="mx-auto w-full max-w-6xl flex-1 space-y-5 p-5">
        {runner?.hubFrozen && (
          <div className="flex items-center gap-2 rounded-xl border border-rose-500/40 bg-rose-500/15 px-4 py-3 text-xs font-semibold text-rose-200">
            <ShieldAlert className="h-4 w-4 text-rose-400" />
            <span>Hub Merge Freeze is ACTIVE — new build jobs are held; read-only judge jobs still run.</span>
          </div>
        )}

        {runner?.lastError && (
          <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-200">
            Last sync notice: {runner.lastError}
          </div>
        )}

        <div className="grid gap-5 md:grid-cols-3">
          {/* Status & Controls */}
          <div className="rounded-2xl border border-slate-800 bg-[#0e1526] p-5 space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-semibold text-white">
                <Cpu className="h-4 w-4 text-emerald-400" />
                <span>Runner Controls</span>
              </div>
              <span
                className={`rounded-full px-2.5 py-0.5 font-mono text-[10px] font-semibold ${
                  runner?.paused
                    ? "bg-amber-500/20 text-amber-300"
                    : runner?.running
                      ? "bg-emerald-500/20 text-emerald-300"
                      : "bg-slate-800 text-slate-400"
                }`}
              >
                {runner?.paused ? "PAUSED (DRAINING)" : runner?.running ? "ONLINE" : "STARTING"}
              </span>
            </div>

            <div className="space-y-1 text-xs">
              <div className="flex items-center gap-1.5 text-slate-400">
                <FolderGit2 className="h-3.5 w-3.5 text-cyan-400" />
                <span className="truncate font-mono">{runner?.repoDir || "..."}</span>
              </div>
              <div className="text-slate-400">
                CLI Adapter: <code className="text-cyan-300">{runner?.cliAdapter || "..."}</code>
              </div>
            </div>

            <button
              onClick={() => updateSettings({ paused: !runner?.paused })}
              className={`flex w-full items-center justify-center gap-2 rounded-xl border py-2 text-xs font-semibold transition ${
                runner?.paused
                  ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25"
                  : "border-amber-500/40 bg-amber-500/15 text-amber-300 hover:bg-amber-500/25"
              }`}
            >
              {runner?.paused ? <PlayCircle className="h-4 w-4" /> : <PauseCircle className="h-4 w-4" />}
              <span>{runner?.paused ? "Resume Job Pickup" : "Pause / Drain New Jobs"}</span>
            </button>
          </div>

          {/* Live RAM & Slot Scaling */}
          <div className="md:col-span-2 rounded-2xl border border-slate-800 bg-[#0e1526] p-5 space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-semibold text-white">
                <Sliders className="h-4 w-4 text-cyan-400" />
                <span>Dynamic RAM &amp; Parallel Slot Scaling</span>
              </div>
              <span className="font-mono text-xs text-cyan-300">
                {runner?.activeSlots.length ?? 0} running / {runner?.allowedSlotsNow ?? 0} allowed (cap{" "}
                {runner?.effectiveMaxSlots ?? 0})
              </span>
            </div>

            <div>
              <div className="flex justify-between text-xs">
                <span className="text-slate-400">System Memory</span>
                <span className="font-mono text-emerald-300">
                  {freeRamMb} MB free / {totalRamMb} MB total
                </span>
              </div>
              <div className="mt-1.5 h-2.5 overflow-hidden rounded-full bg-slate-800">
                <div className="h-full bg-cyan-400 transition-all" style={{ width: `${usedPct}%` }} />
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2 text-xs">
              <div>
                <div className="flex justify-between">
                  <span className="text-slate-400">RAM Reserve Floor</span>
                  <span className="font-mono text-white">{runner?.reserveRamMb ?? 1536} MB</span>
                </div>
                <input
                  type="range"
                  min={512}
                  max={6144}
                  step={256}
                  value={runner?.reserveRamMb ?? 1536}
                  onChange={(e) => updateSettings({ reserveRamMb: Number(e.target.value) })}
                  className="mt-1.5 w-full accent-cyan-400"
                />
              </div>

              <div className="flex items-center justify-between">
                <span className="text-slate-400">Max Parallel Slots</span>
                <select
                  value={String(runner?.maxSlots ?? "auto")}
                  onChange={(e) =>
                    updateSettings({ maxSlots: e.target.value === "auto" ? "auto" : Number(e.target.value) })
                  }
                  className="rounded-lg border border-slate-700 bg-[#090d16] px-3 py-1.5 font-mono text-white"
                >
                  <option value="auto">auto</option>
                  {[1, 2, 3, 4, 6, 8, 12, 16].map((n) => (
                    <option key={n} value={n}>
                      {n} slots
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>
        </div>

        {/* Active Worktree Slots */}
        <section className="rounded-2xl border border-slate-800 bg-[#0e1526] p-5">
          <h2 className="mb-3 text-xs font-semibold uppercase tracking-wider text-slate-400">
            Active Isolated Worktree Slots ({runner?.activeSlots.length ?? 0})
          </h2>
          {!runner || runner.activeSlots.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-800 bg-[#090d16] p-6 text-center text-xs text-slate-500">
              Idle — waiting for signed jobs from Orchestrator...
            </div>
          ) : (
            <div className="grid gap-3 md:grid-cols-2">
              {runner.activeSlots.map((slot) => (
                <div key={slot.slot} className="rounded-xl border border-cyan-500/30 bg-[#090d16] p-3.5 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-mono font-bold text-cyan-300">
                      Slot #{slot.slot} · {slot.jobId}
                    </span>
                    <span className="rounded bg-cyan-500/15 px-2 py-0.5 font-mono text-[10px] text-cyan-200">
                      {slot.role} · {slot.model}
                    </span>
                  </div>
                  <div className="mt-1 truncate font-mono text-[11px] text-slate-400">{slot.worktreePath}</div>
                </div>
              ))}
            </div>
          )}
        </section>

        <TerminalFeed logs={logs} title="Worker Runner Live Output" heightClass="h-72" />
      </main>
    </div>
  );
}
