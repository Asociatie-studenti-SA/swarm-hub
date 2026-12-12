import { Laptop } from "lucide-react";
import type { PairingRequestRecord } from "../lib/types";
import { StatusDot } from "./apple/Primitives";

interface JoinApprovalBannerProps {
  pending: PairingRequestRecord[];
  onApprove: (requestId: string) => void;
  onReject: (requestId: string) => void;
}

export function JoinApprovalBanner({ pending, onApprove, onReject }: JoinApprovalBannerProps) {
  if (pending.length === 0) return null;

  return (
    <div
      className="px-5 py-3"
      style={{
        background: "var(--bg-cell)",
        borderBottom: "0.5px solid var(--separator)"
      }}
    >
      <div className="mx-auto max-w-6xl space-y-2">
        <div className="flex items-center justify-between">
          <StatusDot tone="warn" label={`${pending.length} Worker Requesting Access`} />
        </div>
        <div className="apple-list">
          {pending.map((req) => (
            <div key={req.request_id} className="apple-list-row">
              <div className="flex min-w-0 items-center gap-3">
                <Laptop className="h-4 w-4 shrink-0 text-[var(--label-2)]" aria-hidden="true" />
                <div className="min-w-0">
                  <div className="flex items-center gap-2 text-[14px] font-medium text-[var(--label)]">
                    <span className="truncate">{req.hostname}</span>
                    <span className="text-[12px] text-[var(--label-2)]">({req.os})</span>
                    {req.github_login && (
                      <span className="font-mono text-[12px] text-[var(--accent-text)]">@{req.github_login}</span>
                    )}
                  </div>
                  <div className="mt-0.5 font-mono text-[11px] text-[var(--label-2)]">
                    {req.cpus} CPUs · {req.free_ram_mb}/{req.total_ram_mb} MB free ·{" "}
                    {req.detected_clis.length > 0 ? req.detected_clis.join(", ") : "custom CLI"}
                  </div>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  onClick={() => onReject(req.request_id)}
                  className="apple-btn apple-btn--destructive"
                >
                  Decline
                </button>
                <button
                  type="button"
                  onClick={() => onApprove(req.request_id)}
                  className="apple-btn apple-btn--prominent"
                >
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
