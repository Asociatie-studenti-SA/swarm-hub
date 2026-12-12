import {
  ArrowRight,
  Cpu,
  FolderGit2,
  Network,
  PlusCircle,
  Radio,
  ShieldCheck,
  Stethoscope,
  Terminal
} from "lucide-react";
import type { DoctorReport } from "../lib/types";

export interface RecentSessionItem {
  sessionName: string;
  repoUrl: string;
  connectivityMode: string;
  savedAt: number;
}

interface LandingPageProps {
  doctor: DoctorReport | null;
  recentSessions: RecentSessionItem[];
  onCreate: () => void;
  onJoin: () => void;
  onOpenDoctor: () => void;
  onSelectRecent: (item: RecentSessionItem) => void;
}

export function LandingPage({
  doctor,
  recentSessions,
  onCreate,
  onJoin,
  onOpenDoctor,
  onSelectRecent
}: LandingPageProps) {
  const installedCount = doctor ? doctor.installedClis.filter((c) => c.installed).length : 0;

  return (
    <div className="flex min-h-screen flex-col bg-[radial-gradient(ellipse_at_top,#0f1b33_0%,#090d16_58%)]">
      <header className="flex items-center justify-between border-b border-slate-800/70 px-6 py-4">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-cyan-400/40 bg-cyan-500/15 text-cyan-300">
            <Cpu className="h-5 w-5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="text-base font-bold tracking-tight text-white">SwarmHub</span>
              <span className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 font-mono text-[10px] text-cyan-300">
                v0.1
              </span>
            </div>
            <p className="text-xs text-slate-400">Multi-Laptop AI Agent Swarm Orchestration</p>
          </div>
        </div>

        <button
          onClick={onOpenDoctor}
          className="inline-flex items-center gap-2 rounded-xl border border-slate-700/80 bg-slate-900/80 px-3.5 py-2 text-xs font-medium text-slate-200 transition hover:border-cyan-500/50 hover:text-white"
        >
          <Stethoscope className="h-4 w-4 text-cyan-400" />
          <span>Prerequisite Doctor</span>
          {doctor && (
            <span
              className={`rounded-full px-2 py-0.5 font-mono text-[10px] font-semibold ${
                doctor.readyForHost ? "bg-emerald-500/15 text-emerald-300" : "bg-rose-500/15 text-rose-300"
              }`}
            >
              {doctor.githubUser ? `@${doctor.githubUser}` : "Local"} · {installedCount} AI CLIs
            </span>
          )}
        </button>
      </header>

      <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col justify-center px-6 py-10">
        <div className="mb-8 text-center">
          <div className="inline-flex items-center gap-2 rounded-full border border-cyan-500/30 bg-cyan-500/10 px-3 py-1 text-xs font-medium text-cyan-300">
            <Network className="h-3.5 w-3.5" />
            <span>LAN Auto-Discovery · Cloudflare HTTPS · SSH Tunnels · Tailscale</span>
          </div>
          <h1 className="mt-4 text-3xl font-bold tracking-tight text-white sm:text-4xl">
            Coordinate AI Agents Across Every Laptop
          </h1>
          <p className="mx-auto mt-2.5 max-w-2xl text-sm text-slate-400">
            Launch a unified Orchestrator Hub on one machine and pool parallel git-worktree execution slots from teammates
            on Windows &amp; Linux — locally on LAN or securely over SSH and tunnels.
          </p>
        </div>

        {/* 2 Primary Entry Options: Create & Join */}
        <div className="grid gap-6 md:grid-cols-2">
          <button
            onClick={onCreate}
            data-testid="landing-create-btn"
            className="group relative flex flex-col justify-between rounded-2xl border border-slate-800 bg-[#0e1526]/90 p-7 text-left transition hover:-translate-y-0.5 hover:border-cyan-400/60 hover:bg-[#111b30] hover:shadow-[0_20px_50px_-15px_rgba(34,211,238,0.22)]"
          >
            <div>
              <div className="flex items-center justify-between">
                <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-cyan-400/30 bg-cyan-500/15 text-cyan-300">
                  <PlusCircle className="h-6 w-6" />
                </div>
                <span className="rounded-full border border-cyan-500/30 bg-cyan-500/10 px-2.5 py-0.5 text-[11px] font-semibold text-cyan-300">
                  Orchestrator / Host
                </span>
              </div>
              <h2 className="mt-5 text-2xl font-bold text-white">Create Swarm</h2>
              <p className="mt-2 text-sm leading-relaxed text-slate-400">
                Start a Hub on LAN, Cloudflare Quick Tunnel, SSH Reverse Tunnel, or Tailscale. Configure your GitHub
                repo, optional <code className="text-cyan-300">README.md</code> brief, and build/review pipeline.
              </p>
            </div>

            <div className="mt-6 flex items-center justify-between border-t border-slate-800/80 pt-4 text-xs font-semibold text-cyan-300">
              <span className="flex items-center gap-2">
                <ShieldCheck className="h-4 w-4" />
                Hybrid IDE MCP + In-App Orchestrator
              </span>
              <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-1" />
            </div>
          </button>

          <button
            onClick={onJoin}
            data-testid="landing-join-btn"
            className="group relative flex flex-col justify-between rounded-2xl border border-slate-800 bg-[#0e1526]/90 p-7 text-left transition hover:-translate-y-0.5 hover:border-emerald-400/60 hover:bg-[#111b30] hover:shadow-[0_20px_50px_-15px_rgba(16,185,129,0.2)]"
          >
            <div>
              <div className="flex items-center justify-between">
                <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-emerald-400/30 bg-emerald-500/15 text-emerald-300">
                  <Radio className="h-6 w-6" />
                </div>
                <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-300">
                  Worker Node
                </span>
              </div>
              <h2 className="mt-5 text-2xl font-bold text-white">Join Swarm</h2>
              <p className="mt-2 text-sm leading-relaxed text-slate-400">
                Auto-discover a swarm on the same LAN, paste an Invite Code, or connect over an SSH Local Tunnel.
                Scales parallel AI slots while keeping 1.5 GB RAM free.
              </p>
            </div>

            <div className="mt-6 flex items-center justify-between border-t border-slate-800/80 pt-4 text-xs font-semibold text-emerald-300">
              <span className="flex items-center gap-2">
                <Terminal className="h-4 w-4" />
                Isolated Git Worktrees &amp; HMAC Security
              </span>
              <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-1" />
            </div>
          </button>
        </div>

        {recentSessions.length > 0 && (
          <div className="mt-8 rounded-2xl border border-slate-800/80 bg-[#0c1220]/80 p-4">
            <div className="mb-3 flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-400">
              <FolderGit2 className="h-3.5 w-3.5 text-cyan-400" />
              <span>Recent Host Configurations</span>
            </div>
            <div className="grid gap-2 sm:grid-cols-3">
              {recentSessions.slice(0, 3).map((item, idx) => (
                <button
                  key={`${item.sessionName}-${idx}`}
                  onClick={() => onSelectRecent(item)}
                  className="rounded-xl border border-slate-800 bg-[#090d16] p-3 text-left transition hover:border-cyan-500/40"
                >
                  <div className="truncate text-sm font-medium text-white">{item.sessionName}</div>
                  <div className="mt-0.5 truncate font-mono text-[11px] text-slate-400">
                    {item.repoUrl || "No repo URL"}
                  </div>
                  <div className="mt-1 text-[10px] text-cyan-400">{item.connectivityMode}</div>
                </button>
              ))}
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
