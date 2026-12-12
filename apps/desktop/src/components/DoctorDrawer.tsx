import { AlertTriangle, CheckCircle2, RefreshCw, Terminal, X, XCircle } from "lucide-react";
import { launchGhLoginTerminal } from "../lib/api";
import type { DoctorReport } from "../lib/types";

interface DoctorDrawerProps {
  open: boolean;
  doctor: DoctorReport | null;
  loading: boolean;
  onRefresh: () => void;
  onClose: () => void;
}

export function DoctorDrawer({ open, doctor, loading, onRefresh, onClose }: DoctorDrawerProps) {
  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/60 backdrop-blur-xs">
      <div className="flex h-full w-full max-w-lg flex-col border-l border-slate-800 bg-[#0d1322] shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-4">
          <div>
            <h2 className="text-base font-semibold text-white">Prerequisite &amp; CLI Doctor</h2>
            <p className="text-xs text-slate-400">
              {doctor
                ? `${doctor.hostname} (${doctor.platform}/${doctor.arch}) · ${doctor.cpus} CPUs · ${doctor.freeRamMb}/${doctor.totalRamMb} MB free RAM`
                : "Inspecting local environment..."}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={onRefresh}
              disabled={loading}
              className="rounded-lg border border-slate-700 bg-slate-900 p-2 text-slate-300 hover:text-white disabled:opacity-50"
              title="Re-run diagnostics"
            >
              <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
            </button>
            <button
              onClick={onClose}
              className="rounded-lg border border-slate-700 bg-slate-900 p-2 text-slate-300 hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto p-5">
          {doctor && (
            <>
              <div className="grid grid-cols-2 gap-3">
                <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-3">
                  <div className="text-[11px] uppercase tracking-wider text-slate-400">Host Ready</div>
                  <div className={`mt-1 text-sm font-semibold ${doctor.readyForHost ? "text-emerald-400" : "text-rose-400"}`}>
                    {doctor.readyForHost ? "Ready to Create Swarm" : "Missing Core Tooling"}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-3">
                  <div className="text-[11px] uppercase tracking-wider text-slate-400">Worker Ready</div>
                  <div className={`mt-1 text-sm font-semibold ${doctor.readyForWorker ? "text-emerald-400" : "text-amber-400"}`}>
                    {doctor.readyForWorker ? "Ready to Execute Jobs" : "Install at least 1 AI CLI"}
                  </div>
                </div>
              </div>

              {(["core", "network", "ai-cli"] as const).map((cat) => {
                const items = doctor.checks.filter((c) => c.category === cat);
                const title =
                  cat === "core"
                    ? "Core Toolchain"
                    : cat === "network"
                      ? "Remote Tunnels (Optional)"
                      : "Detected AI Coding CLIs";
                return (
                  <div key={cat} className="space-y-2">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">{title}</h3>
                    <div className="space-y-2">
                      {items.map((item) => (
                        <div
                          key={item.id}
                          className="rounded-xl border border-slate-800/90 bg-slate-900/50 p-3"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="flex items-center gap-2">
                              {item.status === "ok" ? (
                                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
                              ) : item.status === "warn" ? (
                                <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
                              ) : (
                                <XCircle className="h-4 w-4 shrink-0 text-rose-400" />
                              )}
                              <span className="text-sm font-medium text-slate-100">{item.label}</span>
                            </div>
                            {item.version && (
                              <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-[11px] text-cyan-300">
                                {item.version}
                              </span>
                            )}
                          </div>
                          <p className="mt-1 pl-6 text-xs text-slate-400">{item.detail}</p>
                          {item.fixHint && (
                            <div className="mt-2 ml-6 flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-[#090d16] px-2.5 py-1.5">
                              <code className="text-[11px] text-amber-300">{item.fixHint}</code>
                              {item.id === "gh" && (
                                <button
                                  onClick={() => void launchGhLoginTerminal()}
                                  className="inline-flex shrink-0 items-center gap-1 rounded bg-cyan-500/20 px-2 py-0.5 text-[11px] font-medium text-cyan-300 hover:bg-cyan-500/30"
                                >
                                  <Terminal className="h-3 w-3" />
                                  Auth
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
