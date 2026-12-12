import { AlertTriangle, CheckCircle2, RefreshCw, XCircle } from "lucide-react";
import { launchGhLoginTerminal } from "../lib/api";
import type { DoctorReport } from "../lib/types";
import { AppleRow, AppleSection, AppleSheet, StatusDot } from "./apple/Primitives";

interface DoctorDrawerProps {
  open: boolean;
  doctor: DoctorReport | null;
  loading: boolean;
  onRefresh: () => void;
  onClose: () => void;
}

export function DoctorDrawer({ open, doctor, loading, onRefresh, onClose }: DoctorDrawerProps) {
  const subtitle = doctor
    ? `${doctor.hostname} (${doctor.platform}/${doctor.arch}) · ${doctor.cpus} CPUs · ${doctor.freeRamMb}/${doctor.totalRamMb} MB free`
    : "Inspecting local environment...";

  return (
    <AppleSheet
      open={open}
      title="System Check"
      subtitle={subtitle}
      onClose={onClose}
      maxWidth="max-w-lg"
      headerAction={
        <button
          type="button"
          onClick={onRefresh}
          disabled={loading}
          aria-label="Re-run diagnostics"
          className="apple-btn apple-btn--neutral"
          style={{ padding: "0 10px" }}
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
        </button>
      }
    >
      {doctor && (
        <>
          <AppleSection title="Readiness">
            <AppleRow
              label="Host & Orchestrator"
              trailing={<StatusDot tone={doctor.readyForHost ? "ok" : "error"} label={doctor.readyForHost ? "Ready" : "Missing Tools"} />}
            />
            <AppleRow
              label="Worker Execution"
              trailing={<StatusDot tone={doctor.readyForWorker ? "ok" : "warn"} label={doctor.readyForWorker ? "Ready" : "No AI CLI Found"} />}
            />
          </AppleSection>

          {(["core", "coding-app", "ai-cli", "network"] as const).map((cat) => {
            const items = doctor.checks.filter((c) => c.category === cat);
            const title =
              cat === "core"
                ? "Core Toolchain"
                : cat === "coding-app"
                  ? "AI Coding Apps"
                  : cat === "ai-cli"
                    ? "CLI Runners"
                    : "Tunnel Utilities";

            return (
              <AppleSection key={cat} title={title}>
                {items.map((item) => (
                  <AppleRow
                    key={item.id}
                    label={item.label}
                    subtitle={
                      item.fixHint ? (
                        <span className="block space-y-1">
                          <span className="block">{item.detail}</span>
                          <code className="block text-[11px] text-[var(--accent-text)]">{item.fixHint}</code>
                        </span>
                      ) : (
                        item.detail
                      )
                    }
                    leading={
                      item.status === "ok" ? (
                        <CheckCircle2 className="h-4 w-4 text-[var(--green)]" aria-hidden="true" />
                      ) : item.status === "warn" ? (
                        <AlertTriangle className="h-4 w-4 text-[var(--orange)]" aria-hidden="true" />
                      ) : (
                        <XCircle className="h-4 w-4 text-[var(--red)]" aria-hidden="true" />
                      )
                    }
                    trailing={
                      <div className="flex shrink-0 items-center gap-2">
                        {item.version && (
                          <span
                            title={item.version}
                            className="max-w-[160px] truncate font-mono text-[11px] text-[var(--label-2)]"
                          >
                            {item.version}
                          </span>
                        )}
                        {item.id === "gh" && item.fixHint && (
                          <button
                            type="button"
                            onClick={() => void launchGhLoginTerminal()}
                            className="apple-btn apple-btn--tinted"
                          >
                            Sign In...
                          </button>
                        )}
                      </div>
                    }
                  />
                ))}
              </AppleSection>
            );
          })}
        </>
      )}
    </AppleSheet>
  );
}
