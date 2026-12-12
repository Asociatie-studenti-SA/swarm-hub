import { Check, Laptop, ShieldQuestion, X } from "lucide-react";
import type { PairingRequestRecord } from "../lib/types";

interface JoinApprovalBannerProps {
  pending: PairingRequestRecord[];
  onApprove: (requestId: string) => void;
  onReject: (requestId: string) => void;
}

export function JoinApprovalBanner({ pending, onApprove, onReject }: JoinApprovalBannerProps) {
  if (pending.length === 0) return null;

  return (
    <div className="border-b border-amber-500/30 bg-amber-500/10 px-5 py-3">
      <div className="mx-auto flex max-w-7xl flex-col gap-2">
        <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-amber-300">
          <ShieldQuestion className="h-4 w-4" />
          <span>{pending.length} Worker(s) Requesting to Join Swarm</span>
        </div>
        <div className="grid gap-2 md:grid-cols-2">
          {pending.map((req) => (
            <div
              key={req.request_id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/30 bg-[#0d1322]/90 px-3.5 py-2.5"
            >
              <div className="flex items-start gap-2.5">
                <Laptop className="mt-0.5 h-4 w-4 text-cyan-400" />
                <div>
                  <div className="flex items-center gap-2 text-sm font-medium text-white">
                    <span>{req.hostname}</span>
                    <span className="font-mono text-[11px] text-slate-400">({req.os})</span>
                    {req.github_login && (
                      <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-cyan-300">
                        @{req.github_login}
                      </span>
                    )}
                  </div>
                  <div className="mt-0.5 font-mono text-[11px] text-slate-400">
                    {req.cpus} CPUs · {req.free_ram_mb}/{req.total_ram_mb} MB free · CLIs:{" "}
                    {req.detected_clis.length > 0 ? req.detected_clis.join(", ") : "custom"}
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => onReject(req.request_id)}
                  className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-500/10 px-2.5 py-1 text-xs font-medium text-rose-300 hover:bg-rose-500/20"
                >
                  <X className="h-3.5 w-3.5" />
                  Reject
                </button>
                <button
                  onClick={() => onApprove(req.request_id)}
                  className="inline-flex items-center gap-1 rounded-lg bg-emerald-500 px-3 py-1 text-xs font-semibold text-slate-950 hover:bg-emerald-400"
                >
                  <Check className="h-3.5 w-3.5" />
                  Approve
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
