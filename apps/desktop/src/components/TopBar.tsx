import { PanelLeft, QrCode, Stethoscope } from "lucide-react";
import type { ConnectivityMode, DoctorReport } from "../lib/types";
import { StatusDot } from "./apple/Primitives";

interface TopBarProps {
  title: string;
  subtitle?: string;
  connectivityMode?: ConnectivityMode;
  isFrozen?: boolean;
  showSidebarToggle?: boolean;
  sidebarOpen?: boolean;
  onToggleSidebar?: () => void;
  onToggleFreeze?: () => void;
  onShowInvite?: () => void;
  onOpenDoctor: () => void;
  onLeave?: () => void;
  leaveLabel?: string;
  doctor: DoctorReport | null;
}

const MODE_LABELS: Record<ConnectivityMode, string> = {
  offline: "Offline · 127.0.0.1",
  lan: "LAN",
  cloudflare: "Cloudflare",
  "ssh-reverse": "SSH",
  tailscale: "Tailscale"
};

export function TopBar({
  title,
  subtitle,
  connectivityMode,
  isFrozen,
  showSidebarToggle,
  sidebarOpen,
  onToggleSidebar,
  onToggleFreeze,
  onShowInvite,
  onOpenDoctor,
  onLeave,
  leaveLabel = "Stop",
  doctor
}: TopBarProps) {
  const missingCore = doctor
    ? doctor.checks.filter((c) => c.category === "core" && c.status === "missing").length
    : 0;

  return (
    <header className="glass apple-toolbar">
      <div className="flex min-w-0 items-center gap-3">
        {showSidebarToggle && onToggleSidebar && (
          <button
            type="button"
            onClick={onToggleSidebar}
            aria-label={sidebarOpen ? "Hide Sidebar" : "Show Sidebar"}
            title={sidebarOpen ? "Hide Sidebar" : "Show Sidebar"}
            className="apple-btn apple-btn--neutral"
            style={{ padding: "0 9px" }}
          >
            <PanelLeft className="h-4 w-4" />
          </button>
        )}
        <div className="min-w-0">
          <div className="flex items-center gap-2.5">
            <h1 className="truncate text-[15px] font-semibold text-[var(--label)]">{title}</h1>
            {connectivityMode && (
              <span className="text-[12px] font-medium text-[var(--label-2)]">
                · {MODE_LABELS[connectivityMode]}
              </span>
            )}
            {isFrozen !== undefined && (
              <StatusDot tone={isFrozen ? "error" : "ok"} label={isFrozen ? "Frozen" : "Active"} />
            )}
          </div>
          {subtitle && (
            <p className="truncate font-mono text-[11px] text-[var(--label-2)]">{subtitle}</p>
          )}
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-2">
        <button
          type="button"
          onClick={onOpenDoctor}
          aria-label="System Check"
          title="System Check"
          className="apple-btn apple-btn--neutral"
        >
          <Stethoscope className="h-3.5 w-3.5" />
          <span>{missingCore > 0 ? `Check (${missingCore})` : "System Check"}</span>
        </button>

        {onShowInvite && (
          <button type="button" onClick={onShowInvite} className="apple-btn apple-btn--tinted">
            <QrCode className="h-3.5 w-3.5" />
            <span>Invite...</span>
          </button>
        )}

        {onToggleFreeze && (
          <button
            type="button"
            onClick={onToggleFreeze}
            className={isFrozen ? "apple-btn apple-btn--prominent" : "apple-btn apple-btn--neutral"}
          >
            <span>{isFrozen ? "Resume Merges" : "Freeze"}</span>
          </button>
        )}

        {onLeave && (
          <button type="button" onClick={onLeave} className="apple-btn apple-btn--destructive">
            <span>{leaveLabel}</span>
          </button>
        )}
      </div>
    </header>
  );
}
