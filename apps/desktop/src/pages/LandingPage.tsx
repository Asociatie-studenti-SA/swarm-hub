import { FolderGit2, Laptop, Plus, Radio, RefreshCw, Stethoscope } from "lucide-react";
import { useEffect, useState } from "react";
import { AppleRow, AppleSection, StatusDot } from "../components/apple/Primitives";
import { controlApi } from "../lib/api";
import type { DiscoveredHub, DoctorReport } from "../lib/types";

export interface RecentSessionItem {
  sessionName: string;
  repoUrl: string;
  localRepoPath?: string;
  connectivityMode: string;
  savedAt: number;
}

interface LandingPageProps {
  doctor: DoctorReport | null;
  recentSessions: RecentSessionItem[];
  onOffline: () => void;
  onCreate: () => void;
  onJoin: (inviteCode?: string) => void;
  onOpenDoctor: () => void;
  onSelectRecent: (item: RecentSessionItem) => void;
}

function SwarmHubAppMark() {
  return (
    <div
      className="flex h-14 w-14 items-center justify-center rounded-[14px]"
      style={{
        background: "var(--accent-fill)",
        color: "#ffffff",
        boxShadow: "0 4px 14px rgba(0, 113, 236, 0.25)"
      }}
      aria-hidden="true"
    >
      <svg width="30" height="30" viewBox="0 0 32 32" fill="none">
        <line x1="16" y1="7" x2="8" y2="23" stroke="currentColor" strokeWidth="2" strokeOpacity="0.7" />
        <line x1="16" y1="7" x2="24" y2="23" stroke="currentColor" strokeWidth="2" strokeOpacity="0.7" />
        <line x1="8" y1="23" x2="24" y2="23" stroke="currentColor" strokeWidth="2" strokeOpacity="0.7" />
        <circle cx="16" cy="7" r="3.2" fill="currentColor" />
        <circle cx="8" cy="23" r="3" fill="currentColor" />
        <circle cx="24" cy="23" r="3" fill="currentColor" />
      </svg>
    </div>
  );
}

export function LandingPage({
  doctor,
  recentSessions,
  onOffline,
  onCreate,
  onJoin,
  onOpenDoctor,
  onSelectRecent
}: LandingPageProps) {
  const [nearbyHubs, setNearbyHubs] = useState<DiscoveredHub[]>([]);
  const [scanning, setScanning] = useState(false);

  const scan = async () => {
    setScanning(true);
    try {
      const res = await controlApi.scanLanHubs();
      setNearbyHubs(res.hubs);
    } catch {
      // ignore if control server is still starting
    } finally {
      setScanning(false);
    }
  };

  useEffect(() => {
    void scan();
  }, []);

  const installedCount = doctor ? doctor.installedClis.filter((c) => c.installed).length : 0;

  return (
    <div className="flex min-h-screen items-center justify-center p-6">
      <div
        className="grid w-full max-w-[840px] overflow-hidden rounded-[20px] md:grid-cols-[1.05fr_0.95fr]"
        style={{
          background: "var(--bg-cell)",
          border: "0.5px solid var(--separator)",
          boxShadow: "0 18px 48px rgba(0, 0, 0, 0.12)"
        }}
      >
        {/* Left Column: App Identity & Primary Actions */}
        <div className="flex min-w-0 flex-col justify-between p-8">
          <div>
            <SwarmHubAppMark />
            <h1 className="mt-4 text-[26px] font-semibold tracking-tight text-[var(--label)]">
              SwarmHub
            </h1>
            <p className="mt-0.5 text-[13px] text-[var(--label-2)]">
              Version 0.1 · Multi-Laptop Agent Coordinator
            </p>

            <div className="mt-7">
              <AppleSection>
                <AppleRow
                  testId="landing-offline-btn"
                  onClick={onOffline}
                  chevron
                  leading={
                    <div
                      className="flex h-8 w-8 items-center justify-center rounded-[8px] text-white"
                      style={{ background: "var(--green)" }}
                    >
                      <Laptop className="h-4 w-4" aria-hidden="true" />
                    </div>
                  }
                  label="Offline Swarm..."
                  subtitle="Orchestrate multiple AI coding apps on one local project"
                />
                <AppleRow
                  testId="landing-create-btn"
                  onClick={onCreate}
                  chevron
                  leading={
                    <div
                      className="flex h-8 w-8 items-center justify-center rounded-[8px] text-white"
                      style={{ background: "var(--accent-fill)" }}
                    >
                      <Plus className="h-4 w-4" aria-hidden="true" />
                    </div>
                  }
                  label="Create Swarm..."
                  subtitle="Host a session on LAN, Cloudflare, SSH, or Tailscale"
                />
                <AppleRow
                  testId="landing-join-btn"
                  onClick={() => onJoin()}
                  chevron
                  leading={
                    <div
                      className="flex h-8 w-8 items-center justify-center rounded-[8px]"
                      style={{ background: "var(--fill-2)", color: "var(--accent-text)" }}
                    >
                      <Radio className="h-4 w-4" aria-hidden="true" />
                    </div>
                  }
                  label="Join Swarm..."
                  subtitle="Connect as an autonomous worker laptop"
                />
              </AppleSection>
            </div>
          </div>

          <div className="mt-6 flex items-center justify-between pt-4" style={{ borderTop: "0.5px solid var(--separator)" }}>
            <button
              type="button"
              onClick={onOpenDoctor}
              className="apple-btn apple-btn--plain"
              style={{ paddingLeft: 0 }}
            >
              <Stethoscope className="h-3.5 w-3.5" aria-hidden="true" />
              <span>System Check...</span>
            </button>
            {doctor && (
              <StatusDot
                tone={doctor.readyForHost ? "ok" : "warn"}
                label={
                  doctor.githubUser
                    ? `@${doctor.githubUser} · ${installedCount} CLIs`
                    : `${installedCount} AI CLIs`
                }
              />
            )}
          </div>
        </div>

        {/* Right Column: Nearby LAN & Recent Sessions */}
        <div
          className="flex min-w-0 flex-col gap-6 p-7"
          style={{
            background: "var(--bg-grouped)",
            borderLeft: "0.5px solid var(--separator)"
          }}
        >
          <AppleSection
            title="Nearby on LAN"
            action={
              <button
                type="button"
                onClick={() => void scan()}
                disabled={scanning}
                className="apple-btn apple-btn--plain"
                style={{ minHeight: "22px", fontSize: "12px" }}
              >
                <RefreshCw className={`h-3 w-3 ${scanning ? "animate-spin" : ""}`} aria-hidden="true" />
                <span>{scanning ? "Scanning" : "Scan"}</span>
              </button>
            }
          >
            {nearbyHubs.length === 0 ? (
              <div className="px-4 py-5 text-center text-[13px] text-[var(--label-2)]">
                No active hubs detected on local network
              </div>
            ) : (
              nearbyHubs.map((hub) => (
                <AppleRow
                  key={hub.hubUrl}
                  onClick={() => onJoin(hub.inviteCode)}
                  chevron
                  label={hub.sessionName}
                  subtitle={`${hub.hubUrl} · ${hub.workersOnline} online`}
                />
              ))
            )}
          </AppleSection>

          <AppleSection title="Recent Sessions">
            {recentSessions.length === 0 ? (
              <div className="px-4 py-5 text-center text-[13px] text-[var(--label-2)]">
                No recent host configurations
              </div>
            ) : (
              recentSessions.slice(0, 4).map((item, idx) => (
                <AppleRow
                  key={`${item.sessionName}-${idx}`}
                  onClick={() => onSelectRecent(item)}
                  chevron
                  leading={<FolderGit2 className="h-4 w-4 text-[var(--label-2)]" aria-hidden="true" />}
                  label={item.sessionName}
                  subtitle={item.localRepoPath || item.repoUrl || "Local repository"}
                  trailing={
                    <span className="text-[12px] text-[var(--label-2)]">{item.connectivityMode}</span>
                  }
                />
              ))
            )}
          </AppleSection>
        </div>
      </div>
    </div>
  );
}
