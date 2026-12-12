import {
  ArrowLeft,
  Cpu,
  FolderOpen,
  KeyRound,
  Loader2,
  Network,
  Radio,
  RefreshCw,
  Terminal,
  Wifi
} from "lucide-react";
import { useEffect, useState } from "react";
import { controlApi, pickFolderNative } from "../lib/api";
import type {
  CliAdapterId,
  ControlSnapshot,
  DiscoveredHub,
  DoctorReport,
  SshTunnelConfig
} from "../lib/types";

interface JoinPageProps {
  doctor: DoctorReport | null;
  controlState: ControlSnapshot | null;
  onBack: () => void;
  onCancelWait: () => void;
}

export function JoinPage({ doctor, controlState, onBack, onCancelWait }: JoinPageProps) {
  const [tab, setTab] = useState<"lan" | "remote">("lan");
  const [hubs, setHubs] = useState<DiscoveredHub[]>([]);
  const [scanning, setScanning] = useState(false);

  const [inviteCode, setInviteCode] = useState("");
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
  const [cliAdapter, setCliAdapter] = useState<CliAdapterId>(installedClis[0]?.id || "claude");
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
      setError("Select a discovered LAN hub or paste a swarmhub_... Invite Code.");
      return;
    }
    setError(null);
    setJoining(true);
    try {
      await controlApi.joinWorker({
        inviteCode: inviteCode.trim(),
        sshLocalConfig: useSshTunnel ? sshConfig : undefined,
        workDir: workDir.trim() || "~/swarmhub-work",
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
      <div className="flex min-h-screen flex-col items-center justify-center bg-[#090d16] p-6">
        <div className="w-full max-w-md rounded-2xl border border-cyan-500/30 bg-[#0e1526] p-7 text-center shadow-2xl">
          <Loader2 className="mx-auto h-10 w-10 animate-spin text-cyan-400" />
          <h2 className="mt-4 text-xl font-bold text-white">Waiting for Host Approval</h2>
          <p className="mt-2 text-xs text-slate-400">
            Connected to <code className="text-cyan-300">{pairing.hubUrl}</code>
            <br />
            Request ID: <code className="text-slate-300">{pairing.requestId || "..."}</code>
          </p>
          <p className="mt-4 rounded-xl border border-slate-800 bg-[#090d16] p-3 text-xs text-slate-300">
            Ask the Host to click <strong>Approve</strong> in Mission Control. Once approved, this laptop will sync the
            repo and open its Worker Console automatically.
          </p>
          <button
            onClick={onCancelWait}
            className="mt-5 rounded-xl border border-slate-700 bg-slate-900 px-4 py-2 text-xs font-medium text-slate-300 hover:text-white"
          >
            Cancel Join Request
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#090d16] pb-16">
      <header className="sticky top-0 z-20 flex items-center justify-between border-b border-slate-800 bg-[#0b101d]/95 px-6 py-3.5 backdrop-blur">
        <div className="flex items-center gap-3">
          <button
            onClick={onBack}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-300 hover:text-white"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Back
          </button>
          <div>
            <h1 className="text-base font-bold text-white">Join Swarm as Worker</h1>
            <p className="text-xs text-slate-400">Connect via LAN auto-discovery, Invite Code, or SSH Local Tunnel</p>
          </div>
        </div>
        <button
          onClick={() => void handleJoin()}
          disabled={joining}
          data-testid="join-connect-btn"
          className="inline-flex items-center gap-2 rounded-xl bg-emerald-500 px-5 py-2 text-sm font-bold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-50"
        >
          <Radio className="h-4 w-4" />
          <span>{joining ? "Connecting..." : "Connect Worker"}</span>
        </button>
      </header>

      <main className="mx-auto grid max-w-6xl gap-6 px-6 pt-6 lg:grid-cols-2">
        {/* Left: Target Swarm Selection */}
        <section className="space-y-4 rounded-2xl border border-slate-800 bg-[#0e1526] p-5">
          <div className="flex items-center gap-2 border-b border-slate-800 pb-3">
            <button
              onClick={() => setTab("lan")}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold ${
                tab === "lan" ? "bg-cyan-500/20 text-cyan-300" : "text-slate-400 hover:text-white"
              }`}
            >
              <Wifi className="h-3.5 w-3.5" />
              LAN Discovery ({hubs.length})
            </button>
            <button
              onClick={() => setTab("remote")}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold ${
                tab === "remote" ? "bg-cyan-500/20 text-cyan-300" : "text-slate-400 hover:text-white"
              }`}
            >
              <Network className="h-3.5 w-3.5" />
              Invite Code / SSH Tunnel
            </button>
          </div>

          {error && (
            <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200">
              {error}
            </div>
          )}
          {pairing?.state === "REJECTED" && (
            <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200">
              Host rejected previous request: {pairing.error}
            </div>
          )}

          {tab === "lan" && (
            <div className="space-y-3">
              <div className="flex items-center justify-between text-xs">
                <span className="text-slate-400">Scanning UDP port 41234 for nearby SwarmHub Hosts</span>
                <button
                  type="button"
                  onClick={() => void scanLan()}
                  disabled={scanning}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-slate-300 hover:text-white"
                >
                  <RefreshCw className={`h-3 w-3 ${scanning ? "animate-spin" : ""}`} />
                  Scan
                </button>
              </div>

              {hubs.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-800 bg-[#090d16] p-6 text-center text-xs text-slate-400">
                  {scanning
                    ? "Scanning LAN..."
                    : "No SwarmHub hosts answered on this LAN. Use the 'Invite Code / SSH Tunnel' tab if the host is remote or LAN broadcast is blocked."}
                </div>
              ) : (
                <div className="space-y-2.5">
                  {hubs.map((hub) => {
                    const selected = inviteCode === hub.inviteCode;
                    return (
                      <button
                        key={hub.hubUrl}
                        type="button"
                        onClick={() => setInviteCode(hub.inviteCode)}
                        data-testid={`lan-hub-${hub.port}`}
                        className={`w-full rounded-xl border p-3.5 text-left transition ${
                          selected
                            ? "border-emerald-400 bg-emerald-500/10"
                            : "border-slate-800 bg-[#090d16] hover:border-slate-700"
                        }`}
                      >
                        <div className="flex items-center justify-between">
                          <span className="text-sm font-semibold text-white">{hub.sessionName}</span>
                          <span className="rounded-full bg-slate-800 px-2 py-0.5 font-mono text-[10px] text-emerald-300">
                            {hub.workersOnline} online · {hub.hostOs}
                          </span>
                        </div>
                        <div className="mt-1 truncate font-mono text-[11px] text-cyan-300">{hub.hubUrl}</div>
                        <div className="mt-0.5 truncate text-[11px] text-slate-400">
                          Repo: {hub.repo || "(local)"}
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          <div className="space-y-3 pt-2">
            <label className="block text-xs">
              <span className="font-medium text-slate-300">Invite Code (<code>swarmhub_...</code>)</span>
              <textarea
                rows={3}
                placeholder="Paste swarmhub_... invite code from Host"
                value={inviteCode}
                onChange={(e) => setInviteCode(e.target.value)}
                data-testid="join-invite-input"
                className="mt-1.5 w-full rounded-xl border border-slate-800 bg-[#090d16] p-3 font-mono text-[11px] text-cyan-300 focus:border-cyan-400 focus:outline-none"
              />
            </label>

            <div className="rounded-xl border border-slate-800 bg-[#090d16] p-3.5 text-xs">
              <label className="flex cursor-pointer items-center justify-between">
                <span className="flex items-center gap-2 font-medium text-slate-200">
                  <Terminal className="h-3.5 w-3.5 text-cyan-400" />
                  Route through SSH Local Tunnel (<code>ssh -L</code>)
                </span>
                <input
                  type="checkbox"
                  checked={useSshTunnel}
                  onChange={(e) => setUseSshTunnel(e.target.checked)}
                  className="accent-cyan-400"
                />
              </label>

              {useSshTunnel && (
                <div className="mt-3 grid gap-2.5 sm:grid-cols-2">
                  <input
                    type="text"
                    placeholder="Host IP or ~/.ssh/config alias"
                    value={sshConfig.sshConfigHost || sshConfig.host}
                    onChange={(e) => setSshConfig({ ...sshConfig, host: e.target.value, sshConfigHost: "" })}
                    className="rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1.5 text-white"
                  />
                  <input
                    type="text"
                    placeholder="SSH User (e.g. ubuntu)"
                    value={sshConfig.user || ""}
                    onChange={(e) => setSshConfig({ ...sshConfig, user: e.target.value })}
                    className="rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1.5 text-white"
                  />
                  <input
                    type="number"
                    placeholder="SSH Port (22)"
                    value={sshConfig.port || 22}
                    onChange={(e) => setSshConfig({ ...sshConfig, port: Number(e.target.value) })}
                    className="rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1.5 text-white"
                  />
                  <input
                    type="number"
                    placeholder="Remote Hub Port (8787)"
                    value={sshConfig.remoteHubPort || 8787}
                    onChange={(e) => setSshConfig({ ...sshConfig, remoteHubPort: Number(e.target.value) })}
                    className="rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1.5 text-white"
                  />
                  <input
                    type="text"
                    placeholder="Identity Key Path (optional)"
                    value={sshConfig.keyPath || ""}
                    onChange={(e) => setSshConfig({ ...sshConfig, keyPath: e.target.value })}
                    className="rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1.5 text-white sm:col-span-2"
                  />
                </div>
              )}
            </div>
          </div>
        </section>

        {/* Right: Worker Execution & Resource Config */}
        <section className="space-y-4 rounded-2xl border border-slate-800 bg-[#0e1526] p-5">
          <div className="flex items-center gap-2 border-b border-slate-800 pb-3 text-sm font-semibold text-white">
            <Cpu className="h-4 w-4 text-emerald-400" />
            <span>Worker Node Configuration</span>
          </div>

          <div className="space-y-4 text-xs">
            <label className="block">
              <span className="font-medium text-slate-300">Local Workspace Folder</span>
              <div className="mt-1.5 flex gap-2">
                <input
                  type="text"
                  value={workDir}
                  onChange={(e) => setWorkDir(e.target.value)}
                  className="flex-1 rounded-xl border border-slate-800 bg-[#090d16] px-3 py-2 font-mono text-white"
                />
                <button
                  type="button"
                  onClick={() => void handleBrowseWorkDir()}
                  className="inline-flex items-center gap-1 rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-slate-200 hover:border-cyan-400/50"
                >
                  <FolderOpen className="h-3.5 w-3.5 text-cyan-400" />
                  Browse
                </button>
              </div>
            </label>

            <div className="grid gap-3 sm:grid-cols-2">
              <label>
                <span className="font-medium text-slate-300">AI Coding CLI</span>
                <select
                  value={cliAdapter}
                  onChange={(e) => setCliAdapter(e.target.value as CliAdapterId)}
                  className="mt-1.5 w-full rounded-xl border border-slate-800 bg-[#090d16] px-3 py-2 text-white"
                >
                  {(doctor?.installedClis || []).map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} {c.installed ? "(installed)" : "(not found)"}
                    </option>
                  ))}
                  <option value="custom">Custom CLI Command</option>
                </select>
              </label>

              <label>
                <span className="font-medium text-slate-300">Default Model (optional)</span>
                <input
                  type="text"
                  placeholder="auto / sonnet / gemini-2.5-pro"
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                  className="mt-1.5 w-full rounded-xl border border-slate-800 bg-[#090d16] px-3 py-2 text-white"
                />
              </label>
            </div>

            {cliAdapter === "custom" && (
              <label className="block">
                <span className="font-medium text-slate-300">Custom CLI Command</span>
                <input
                  type="text"
                  placeholder="e.g. node my-agent.mjs {{prompt}}"
                  value={customCliCommand}
                  onChange={(e) => setCustomCliCommand(e.target.value)}
                  className="mt-1.5 w-full rounded-xl border border-slate-800 bg-[#090d16] px-3 py-2 font-mono text-white"
                />
              </label>
            )}

            <div className="grid gap-3 sm:grid-cols-2">
              <label>
                <span className="flex items-center gap-1 font-medium text-slate-300">
                  <KeyRound className="h-3 w-3 text-amber-400" />
                  Host PIN (if required)
                </span>
                <input
                  type="text"
                  maxLength={6}
                  placeholder="6-digit PIN"
                  value={pin}
                  onChange={(e) => setPin(e.target.value)}
                  className="mt-1.5 w-full rounded-xl border border-slate-800 bg-[#090d16] px-3 py-2 font-mono text-amber-300"
                />
              </label>
              <label>
                <span className="font-medium text-slate-300">Preferred Role (optional)</span>
                <input
                  type="text"
                  placeholder="auto (frontend / backend / qa)"
                  value={preferredRole}
                  onChange={(e) => setPreferredRole(e.target.value)}
                  className="mt-1.5 w-full rounded-xl border border-slate-800 bg-[#090d16] px-3 py-2 text-white"
                />
              </label>
            </div>

            <div className="rounded-xl border border-slate-800 bg-[#090d16] p-4 space-y-3">
              <div>
                <div className="flex justify-between">
                  <span className="font-medium text-slate-300">Safety RAM Reserve Floor</span>
                  <span className="font-mono font-semibold text-cyan-300">{reserveRamMb} MB</span>
                </div>
                <input
                  type="range"
                  min={512}
                  max={6144}
                  step={256}
                  value={reserveRamMb}
                  onChange={(e) => setReserveRamMb(Number(e.target.value))}
                  className="mt-2 w-full accent-cyan-400"
                />
              </div>

              <div className="flex items-center justify-between pt-1">
                <span className="font-medium text-slate-300">Max Parallel Worktree Slots</span>
                <select
                  value={String(maxSlots)}
                  onChange={(e) => setMaxSlots(e.target.value === "auto" ? "auto" : Number(e.target.value))}
                  className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 font-mono text-white"
                >
                  <option value="auto">auto (RAM/CPU)</option>
                  {[1, 2, 3, 4, 6, 8, 12, 16].map((n) => (
                    <option key={n} value={n}>
                      {n} slots
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}
