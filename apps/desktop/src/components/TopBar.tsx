import {
  Activity,
  Cpu,
  Flame,
  Network,
  Power,
  QrCode,
  ShieldAlert,
  ShieldCheck,
  Stethoscope
} from "lucide-react";
import type { ConnectivityMode, DoctorReport } from "../lib/types";

interface TopBarProps {
  title: string;
  subtitle?: string;
  modeLabel?: string;
  connectivityMode?: ConnectivityMode;
  isFrozen?: boolean;
  onToggleFreeze?: () => void;
  onShowInvite?: () => void;
  onOpenDoctor: () => void;
  onLeave?: () => void;
  leaveLabel?: string;
  doctor: DoctorReport | null;
}

const MODE_LABELS: Record<ConnectivityMode, string> = {
  lan: "LAN Auto",
  cloudflare: "Cloudflare HTTPS",
  "ssh-reverse": "SSH Reverse",
  tailscale: "Tailscale VPN"
};

export function TopBar({
  title,
  subtitle,
  modeLabel,
  connectivityMode,
  isFrozen,
  onToggleFreeze,
  onShowInvite,
  onOpenDoctor,
  onLeave,
  leaveLabel = "Stop Session",
  doctor
}: TopBarProps) {
  const missingCore = doctor ? doctor.checks.filter((c) => c.category === "core" && c.status === "missing").length : 0;

  return (
    <header className="sticky top-0 z-30 flex flex-wrap items-center justify-between gap-3 border-b border-slate-800/80 bg-[#0b101d]/95 px-5 py-3 backdrop-blur">
      <div className="flex items-center gap-3">
        <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-cyan-500/40 bg-cyan-500/10 text-cyan-400">
          <Cpu className="h-5 w-5" />
        </div>
        <div>
          <div className="flex items-center gap-2">
            <span className="text-sm font-semibold tracking-wide text-slate-100">{title}</span>
            {modeLabel && (
              <span className="rounded-full border border-cyan-500/30 bg-cyan-500/10 px-2 py-0.5 text-[11px] font-medium text-cyan-300">
                {modeLabel}
              </span>
            )}
            {connectivityMode && (
              <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-300">
                <Network className="h-3 w-3" />
                {MODE_LABELS[connectivityMode]}
              </span>
            )}
          </div>
          {subtitle && <p className="font-mono text-xs text-slate-400">{subtitle}</p>}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          onClick={onOpenDoctor}
          className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
            missingCore > 0
              ? "border-amber-500/40 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20"
              : "border-slate-700 bg-slate-900/70 text-slate-300 hover:border-slate-600 hover:text-white"
          }`}
          title="System Prerequisites & AI CLI Doctor"
        >
          <Stethoscope className="h-3.5 w-3.5" />
          <span>Doctor</span>
          {doctor && (
            <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-emerald-400">
              {doctor.installedClis.filter((c) => c.installed).length} CLIs
            </span>
          )}
        </button>

        {onShowInvite && (
          <button
            onClick={onShowInvite}
            className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-3 py-1.5 text-xs font-semibold text-cyan-300 transition hover:bg-cyan-500/25"
          >
            <QrCode className="h-3.5 w-3.5" />
            <span>Share Invite / QR</span>
          </button>
        )}

        {onToggleFreeze && (
          <button
            onClick={onToggleFreeze}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition ${
              isFrozen
                ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25"
                : "border-rose-500/40 bg-rose-500/15 text-rose-300 hover:bg-rose-500/25"
            }`}
          >
            {isFrozen ? <ShieldCheck className="h-3.5 w-3.5" /> : <ShieldAlert className="h-3.5 w-3.5" />}
            <span>{isFrozen ? "Resume Merges" : "Freeze Swarm"}</span>
          </button>
        )}

        {onLeave && (
          <button
            onClick={onLeave}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:border-rose-500/50 hover:text-rose-300"
          >
            <Power className="h-3.5 w-3.5" />
            <span>{leaveLabel}</span>
          </button>
        )}
      </div>
    </header>
  );
}

export function StatusPill({
  ok,
  label
}: {
  ok: boolean;
  label: string;
}) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium ${
        ok
          ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
          : "border-amber-500/30 bg-amber-500/10 text-amber-300"
      }`}
    >
      {ok ? <Activity className="h-3 w-3" /> : <Flame className="h-3 w-3" />}
      {label}
    </span>
  );
}
