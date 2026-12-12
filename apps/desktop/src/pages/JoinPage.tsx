import { Check, ChevronLeft, FolderOpen, Loader2, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import {
  AppleRow,
  AppleSection,
  AppleSegmentedControl,
  AppleSwitch
} from "../components/apple/Primitives";
import { controlApi, pickFolderNative } from "../lib/api";
import type {
  CliAdapterId,
  CodingAppId,
  ControlSnapshot,
  DiscoveredHub,
  DoctorReport,
  SshTunnelConfig,
  WorkerExecutionMode
} from "../lib/types";

interface JoinPageProps {
  doctor: DoctorReport | null;
  controlState: ControlSnapshot | null;
  initialInviteCode?: string;
  onBack: () => void;
  onCancelWait: () => void;
}

export function JoinPage({
  doctor,
  controlState,
  initialInviteCode,
  onBack,
  onCancelWait
}: JoinPageProps) {
  const [tab, setTab] = useState<"lan" | "remote">(initialInviteCode ? "remote" : "lan");
  const [hubs, setHubs] = useState<DiscoveredHub[]>([]);
  const [scanning, setScanning] = useState(false);

  const [inviteCode, setInviteCode] = useState(initialInviteCode || "");
  const [useSshTunnel, setUseSshTunnel] = useState(false);
  const [sshConfig, setSshConfig] = useState<SshTunnelConfig>({
    host: "",
    user: "ubuntu",
    port: 22,
    keyPath: "",
    sshConfigHost: "",
    remoteHubPort: 8787
  });

  const installedClis = doctor?.installedClis.filter((c) => c.installed) || [];
  const installedApps = doctor?.installedApps || [];
  const firstReadyApp =
    installedApps.find((a) => a.primary && (a.appInstalled || a.cliInstalled))?.id || "antigravity";

  const [executionMode, setExecutionMode] = useState<WorkerExecutionMode>("coding-app");
  const [codingApp, setCodingApp] = useState<CodingAppId>(firstReadyApp);
  const [autoRunWithAppCli, setAutoRunWithAppCli] = useState(true);
  const [cliAdapter, setCliAdapter] = useState<CliAdapterId>(installedClis[0]?.id || "agy");
  const [customCliCommand, setCustomCliCommand] = useState("");
  const [model, setModel] = useState("");
  const [workDir, setWorkDir] = useState("~/swarmhub-work");
  const [pin, setPin] = useState("");
  const [preferredRole, setPreferredRole] = useState("");
  const [reserveRamMb, setReserveRamMb] = useState(1536);
  const [maxSlots, setMaxSlots] = useState<number | "auto">("auto");

  const [joining, setJoining] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const scanLan = async () => {
    setScanning(true);
    try {
      const res = await controlApi.scanLanHubs();
      setHubs(res.hubs);
      if (res.hubs.length > 0 && !inviteCode) {
        setInviteCode(res.hubs[0].inviteCode);
      }
    } catch {
      // ignore
    } finally {
      setScanning(false);
    }
  };

  useEffect(() => {
    void scanLan();
  }, []);

  const handleBrowseWorkDir = async () => {
    const dir = await pickFolderNative("Enter local workspace directory for worker worktrees:");
    if (dir) setWorkDir(dir);
  };

  const handleJoin = async () => {
    if (!inviteCode.trim()) {
      setError("Select a discovered LAN hub or enter a swarmhub_... invite code.");
      return;
    }
    setError(null);
    setJoining(true);
    try {
      await controlApi.joinWorker({
        inviteCode: inviteCode.trim(),
        sshLocalConfig: useSshTunnel ? sshConfig : undefined,
        workDir: workDir.trim() || "~/swarmhub-work",
        executionMode,
        codingApp: executionMode === "coding-app" ? codingApp : undefined,
        autoRunWithAppCli: executionMode === "coding-app" ? autoRunWithAppCli : undefined,
        cliAdapter,
        customCliCommand: cliAdapter === "custom" ? customCliCommand : undefined,
        model: model.trim() || undefined,
        pin: pin.trim() || undefined,
        preferredRole: preferredRole.trim() || undefined,
        reserveRamMb,
        maxSlots
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setJoining(false);
    }
  };

  const pairing = controlState?.worker?.pairing;
  if (pairing && (pairing.state === "PAIRING" || pairing.state === "AWAITING_APPROVAL")) {
    return (
      <div className="flex min-h-screen items-center justify-center p-6">
        <div
          className="w-full max-w-md rounded-[20px] p-7 text-center"
          style={{
            background: "var(--bg-cell)",
            border: "0.5px solid var(--separator)",
            boxShadow: "0 18px 48px rgba(0, 0, 0, 0.12)"
          }}
        >
          <Loader2 className="mx-auto h-8 w-8 animate-spin text-[var(--accent)]" aria-hidden="true" />
          <h2 className="mt-4 text-[18px] font-semibold text-[var(--label)]">Waiting for Host Approval</h2>
          <p className="mt-1.5 font-mono text-[12px] text-[var(--label-2)]">{pairing.hubUrl}</p>
          {pairing.requestId && (
            <p className="mt-1 font-mono text-[11px] text-[var(--label-2)]">Request: {pairing.requestId}</p>
          )}
          <p className="mt-4 text-[13px] text-[var(--label-2)]">
            Ask the Host to click Approve. This laptop will sync the repository and open its Worker Console automatically.
          </p>
          <button
            type="button"
            onClick={onCancelWait}
            className="apple-btn apple-btn--neutral mt-5"
          >
            Cancel Request
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen pb-16">
      <header className="glass apple-toolbar">
        <div className="flex items-center gap-3">
          <button type="button" onClick={onBack} className="apple-btn apple-btn--plain">
            <ChevronLeft className="h-4 w-4" aria-hidden="true" />
            <span>Back</span>
          </button>
          <h1 className="text-[16px] font-semibold text-[var(--label)]">Join Swarm</h1>
        </div>
        <button
          type="button"
          onClick={() => void handleJoin()}
          disabled={joining}
          data-testid="join-connect-btn"
          className="apple-btn apple-btn--prominent"
        >
          {joining ? "Connecting..." : "Connect"}
        </button>
      </header>

      <main className="mx-auto max-w-[720px] space-y-7 px-5 pt-6">
        {error && (
          <div
            className="rounded-[12px] px-4 py-3 text-[13px]"
            style={{
              background: "var(--bg-cell)",
              border: "0.5px solid var(--red)",
              color: "var(--red-text)"
            }}
          >
            {error}
          </div>
        )}

        {pairing?.state === "REJECTED" && (
          <div
            className="rounded-[12px] px-4 py-3 text-[13px]"
            style={{
              background: "var(--bg-cell)",
              border: "0.5px solid var(--red)",
              color: "var(--red-text)"
            }}
          >
            Host declined previous request: {pairing.error}
          </div>
        )}

        <AppleSection
          title="Connection"
          action={
            <AppleSegmentedControl<"lan" | "remote">
              ariaLabel="Connection Method"
              value={tab}
              onChange={setTab}
              options={[
                { value: "lan", label: `Nearby LAN (${hubs.length})` },
                { value: "remote", label: "Invite Code / SSH" }
              ]}
            />
          }
        >
          {tab === "lan" && (
            <>
              <AppleRow
                label="Local Network Discovery"
                subtitle="Broadcasts on UDP port 41234"
                trailing={
                  <button
                    type="button"
                    onClick={() => void scanLan()}
                    disabled={scanning}
                    className="apple-btn apple-btn--neutral"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${scanning ? "animate-spin" : ""}`} aria-hidden="true" />
                    <span>{scanning ? "Scanning..." : "Scan"}</span>
                  </button>
                }
              />
              {hubs.length === 0 ? (
                <div className="px-4 py-4 text-[13px] text-[var(--label-2)]">
                  {scanning ? "Searching local network..." : "No SwarmHub hosts answered on this LAN."}
                </div>
              ) : (
                hubs.map((hub) => {
                  const selected = inviteCode === hub.inviteCode;
                  return (
                    <AppleRow
                      key={hub.hubUrl}
                      testId={`lan-hub-${hub.port}`}
                      onClick={() => setInviteCode(hub.inviteCode)}
                      label={hub.sessionName}
                      subtitle={`${hub.hubUrl} · ${hub.repo || "local"} · ${hub.workersOnline} online`}
                      trailing={selected ? <Check className="h-4 w-4 text-[var(--accent)]" /> : undefined}
                    />
                  );
                })
              )}
            </>
          )}

          <div className="apple-list-row apple-list-row--stack">
            <span className="text-[14px] font-medium text-[var(--label)]">Invite Code</span>
            <textarea
              rows={2}
              placeholder="swarmhub_..."
              value={inviteCode}
              onChange={(e) => setInviteCode(e.target.value)}
              data-testid="join-invite-input"
              className="apple-textarea font-mono text-[12px]"
            />
          </div>

          <AppleRow
            label="Route through SSH Local Tunnel (ssh -L)"
            subtitle="Connect securely to a remote Host behind SSH without opening public ports"
            trailing={
              <AppleSwitch
                checked={useSshTunnel}
                onChange={setUseSshTunnel}
                ariaLabel="Route through SSH Local Tunnel"
              />
            }
          />

          {useSshTunnel && (
            <div className="apple-list-row apple-list-row--stack">
              <div className="grid gap-3 sm:grid-cols-2">
                <input
                  type="text"
                  placeholder="Host IP or ~/.ssh/config alias"
                  value={sshConfig.sshConfigHost || sshConfig.host}
                  onChange={(e) => setSshConfig({ ...sshConfig, host: e.target.value, sshConfigHost: "" })}
                  className="apple-field"
                />
                <input
                  type="text"
                  placeholder="SSH User (e.g. ubuntu)"
                  value={sshConfig.user || ""}
                  onChange={(e) => setSshConfig({ ...sshConfig, user: e.target.value })}
                  className="apple-field"
                />
                <input
                  type="number"
                  placeholder="SSH Port (22)"
                  value={sshConfig.port || 22}
                  onChange={(e) => setSshConfig({ ...sshConfig, port: Number(e.target.value) })}
                  className="apple-field font-mono"
                />
                <input
                  type="number"
                  placeholder="Remote Hub Port (8787)"
                  value={sshConfig.remoteHubPort || 8787}
                  onChange={(e) => setSshConfig({ ...sshConfig, remoteHubPort: Number(e.target.value) })}
                  className="apple-field font-mono"
                />
                <input
                  type="text"
                  placeholder="Identity Key Path (optional)"
                  value={sshConfig.keyPath || ""}
                  onChange={(e) => setSshConfig({ ...sshConfig, keyPath: e.target.value })}
                  className="apple-field font-mono text-[12px] sm:col-span-2"
                />
              </div>
            </div>
          )}
        </AppleSection>

        <AppleSection title="Worker Node">
          <div className="apple-list-row apple-list-row--stack">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[14px] font-medium text-[var(--label)]">Local Workspace Folder</span>
              <button
                type="button"
                onClick={() => void handleBrowseWorkDir()}
                className="apple-btn apple-btn--neutral"
              >
                <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Browse...</span>
              </button>
            </div>
            <input
              type="text"
              value={workDir}
              onChange={(e) => setWorkDir(e.target.value)}
              className="apple-field font-mono text-[12px]"
            />
          </div>

          <AppleRow
            label="Execution Mode"
            subtitle="Use an AI Coding App (MCP + optional auto-CLI) or a pure Headless CLI"
            trailing={
              <AppleSegmentedControl<WorkerExecutionMode>
                ariaLabel="Worker Execution Mode"
                value={executionMode}
                onChange={setExecutionMode}
                options={[
                  { value: "coding-app", label: "AI Coding App" },
                  { value: "headless-cli", label: "Headless CLI" }
                ]}
              />
            }
          />

          {executionMode === "coding-app" ? (
            <>
              <AppleRow
                label="AI Coding App"
                trailing={
                  <select
                    value={codingApp}
                    onChange={(e) => setCodingApp(e.target.value as CodingAppId)}
                    className="apple-select w-56"
                  >
                    {(installedApps.length > 0
                      ? installedApps
                      : [
                          { id: "antigravity" as const, name: "Antigravity", appInstalled: false, cliInstalled: false },
                          { id: "kiro-crew" as const, name: "Kiro Crew", appInstalled: false, cliInstalled: false },
                          { id: "codex" as const, name: "Codex", appInstalled: false, cliInstalled: false },
                          { id: "claude-code" as const, name: "Claude Code", appInstalled: false, cliInstalled: false },
                          { id: "cursor" as const, name: "Cursor", appInstalled: false, cliInstalled: false }
                        ]
                    ).map((app) => (
                      <option key={app.id} value={app.id}>
                        {app.name} {app.appInstalled || app.cliInstalled ? "(detected)" : ""}
                      </option>
                    ))}
                  </select>
                }
              />
              <AppleRow
                label="Auto-Run Jobs via App CLI"
                subtitle="Automatically executes signed jobs using the app's CLI while keeping MCP configured for the GUI app"
                trailing={
                  <AppleSwitch
                    checked={autoRunWithAppCli}
                    onChange={setAutoRunWithAppCli}
                    ariaLabel="Auto-Run Jobs via App CLI"
                  />
                }
              />
            </>
          ) : (
            <AppleRow
              label="CLI Runner"
              trailing={
                <select
                  value={cliAdapter}
                  onChange={(e) => setCliAdapter(e.target.value as CliAdapterId)}
                  className="apple-select w-56"
                >
                  {(doctor?.installedClis || []).map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} {c.installed ? "(installed)" : "(missing)"}
                    </option>
                  ))}
                  <option value="custom">Custom Command</option>
                </select>
              }
            />
          )}

          {executionMode === "headless-cli" && cliAdapter === "custom" && (
            <AppleRow
              label="Custom CLI Command"
              trailing={
                <input
                  type="text"
                  placeholder="node my-agent.mjs {{prompt}}"
                  value={customCliCommand}
                  onChange={(e) => setCustomCliCommand(e.target.value)}
                  className="apple-field w-64 font-mono text-[12px]"
                />
              }
            />
          )}

          <AppleRow
            label="Default Model"
            subtitle="Optional override"
            trailing={
              <input
                type="text"
                placeholder="Auto"
                value={model}
                onChange={(e) => setModel(e.target.value)}
                className="apple-field w-44"
              />
            }
          />

          <AppleRow
            label="Host PIN"
            subtitle="Required if Host uses PIN policy"
            trailing={
              <input
                type="text"
                maxLength={6}
                placeholder="Optional"
                value={pin}
                onChange={(e) => setPin(e.target.value)}
                className="apple-field w-32 text-center font-mono tracking-widest"
              />
            }
          />

          <AppleRow
            label="Preferred Role"
            trailing={
              <input
                type="text"
                placeholder="Auto"
                value={preferredRole}
                onChange={(e) => setPreferredRole(e.target.value)}
                className="apple-field w-44"
              />
            }
          />

          <div className="apple-list-row apple-list-row--stack">
            <div className="flex items-center justify-between text-[14px]">
              <span className="font-medium text-[var(--label)]">Safety RAM Reserve Floor</span>
              <span className="font-mono text-[13px] font-semibold text-[var(--accent-text)]">
                {reserveRamMb} MB
              </span>
            </div>
            <input
              type="range"
              min={512}
              max={6144}
              step={256}
              value={reserveRamMb}
              onChange={(e) => setReserveRamMb(Number(e.target.value))}
              aria-label="Safety RAM Reserve Floor"
              className="w-full accent-[var(--accent)]"
            />
          </div>

          <AppleRow
            label="Max Parallel Worktree Slots"
            trailing={
              <select
                value={String(maxSlots)}
                onChange={(e) => setMaxSlots(e.target.value === "auto" ? "auto" : Number(e.target.value))}
                className="apple-select w-48 whitespace-nowrap font-mono"
              >
                <option value="auto">Auto (RAM/CPU)</option>
                {[1, 2, 3, 4, 6, 8, 12, 16].map((n) => (
                  <option key={n} value={n}>
                    {n} slots
                  </option>
                ))}
              </select>
            }
          />
        </AppleSection>
      </main>
    </div>
  );
}
