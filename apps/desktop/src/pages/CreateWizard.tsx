import {
  ArrowLeft,
  Cloud,
  FileText,
  FolderOpen,
  GitBranch,
  Globe,
  KeyRound,
  Network,
  Play,
  Plus,
  RefreshCw,
  Shield,
  Terminal,
  Upload,
  Wifi
} from "lucide-react";
import { useEffect, useState, type ChangeEvent, type DragEvent } from "react";
import { PipelineEditor, makePipelinePreset } from "../components/PipelineEditor";
import { controlApi, pickFolderNative } from "../lib/api";
import type {
  ApprovalPolicy,
  CliAdapterId,
  ConnectivityMode,
  DoctorReport,
  ExternalIdeId,
  GitHubRepoItem,
  NetworkInterfacesSummary,
  PipelineConfig,
  SshTunnelConfig
} from "../lib/types";

interface CreateWizardProps {
  doctor: DoctorReport | null;
  initialSessionName?: string;
  initialRepoUrl?: string;
  onBack: () => void;
  onLaunched: () => void;
}

const IDE_OPTIONS: Array<{ id: ExternalIdeId; label: string }> = [
  { id: "kiro", label: "Kiro" },
  { id: "claude", label: "Claude Code" },
  { id: "cursor", label: "Cursor" },
  { id: "antigravity", label: "Antigravity" },
  { id: "codex", label: "Codex" }
];

export function CreateWizard({
  doctor,
  initialSessionName,
  initialRepoUrl,
  onBack,
  onLaunched
}: CreateWizardProps) {
  const [sessionName, setSessionName] = useState(initialSessionName || "SwarmHub Session");
  const [repoUrl, setRepoUrl] = useState(initialRepoUrl || "");
  const [localRepoPath, setLocalRepoPath] = useState("");
  const [repos, setRepos] = useState<GitHubRepoItem[]>([]);
  const [loadingRepos, setLoadingRepos] = useState(false);

  const [showNewRepo, setShowNewRepo] = useState(false);
  const [newRepoName, setNewRepoName] = useState("");
  const [newRepoPrivate, setNewRepoPrivate] = useState(false);
  const [creatingRepo, setCreatingRepo] = useState(false);

  const [readmeContent, setReadmeContent] = useState("");
  const [projectDescription, setProjectDescription] = useState("");
  const [scaffoldBrief, setScaffoldBrief] = useState(true);
  const [pipeline, setPipeline] = useState<PipelineConfig>(() => makePipelinePreset("full-swarm"));

  const [connectivityMode, setConnectivityMode] = useState<ConnectivityMode>("lan");
  const [networks, setNetworks] = useState<NetworkInterfacesSummary | null>(null);
  const [tailscaleIp, setTailscaleIp] = useState("");
  const [sshConfig, setSshConfig] = useState<SshTunnelConfig>({
    host: "",
    user: "ubuntu",
    port: 22,
    keyPath: "",
    sshConfigHost: "",
    remoteBindHost: "0.0.0.0",
    remotePort: 8787,
    publicBaseUrl: ""
  });

  const [approvalPolicy, setApprovalPolicy] = useState<ApprovalPolicy>("manual");
  const [customPin, setCustomPin] = useState("");

  const [externalIdes, setExternalIdes] = useState<ExternalIdeId[]>(["kiro", "cursor", "claude", "antigravity"]);
  const installedClis = doctor?.installedClis.filter((c) => c.installed) || [];
  const [orchCliEnabled, setOrchCliEnabled] = useState(false);
  const [orchCliAdapter, setOrchCliAdapter] = useState<CliAdapterId>(installedClis[0]?.id || "claude");
  const [orchCliModel, setOrchCliModel] = useState("");
  const [orchCustomCmd, setOrchCustomCmd] = useState("");

  const [launching, setLaunching] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void controlApi.getNetworks().then((n) => {
      setNetworks(n);
      if (n.tailscale) setTailscaleIp(n.tailscale);
    });
    void loadRepos();
  }, []);

  const loadRepos = async () => {
    setLoadingRepos(true);
    try {
      const res = await controlApi.listGitHubRepos();
      setRepos(res.repos);
    } catch {
      // Ignore if gh not authenticated
    } finally {
      setLoadingRepos(false);
    }
  };

  const handleFetchReadme = async (urlOverride?: string, localOverride?: string) => {
    try {
      const res = await controlApi.fetchReadme({
        repoUrl: urlOverride ?? repoUrl,
        localPath: localOverride ?? localRepoPath
      });
      if (res.content) setReadmeContent(res.content);
    } catch {
      // ignore
    }
  };

  const handlePickLocalFolder = async () => {
    const folder = await pickFolderNative("Enter local git repository folder path:");
    if (!folder) return;
    setLocalRepoPath(folder);
    try {
      const info = await controlApi.getLocalGitInfo(folder);
      if (info.remoteUrl && !repoUrl) setRepoUrl(info.remoteUrl);
      if (info.readmeContent && !readmeContent) setReadmeContent(info.readmeContent);
    } catch {
      // ignore
    }
  };

  const handleCreateRepo = async () => {
    if (!newRepoName.trim()) return;
    setCreatingRepo(true);
    setError(null);
    try {
      const res = await controlApi.createGitHubRepo({
        name: newRepoName.trim(),
        description: projectDescription.trim(),
        isPrivate: newRepoPrivate
      });
      setRepoUrl(res.repo.url);
      setShowNewRepo(false);
      setNewRepoName("");
      await loadRepos();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setCreatingRepo(false);
    }
  };

  const handleReadmeUpload = async (file: File) => {
    const text = await file.text();
    setReadmeContent(text);
  };

  const handleDropReadme = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    const file = e.dataTransfer.files?.[0];
    if (file) void handleReadmeUpload(file);
  };

  const handleFileInput = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) void handleReadmeUpload(file);
  };

  const toggleIde = (id: ExternalIdeId) => {
    setExternalIdes((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const handleLaunch = async () => {
    setError(null);
    setLaunching(true);
    try {
      await controlApi.startHost({
        sessionName: sessionName.trim() || "SwarmHub Session",
        repoUrl: repoUrl.trim(),
        localRepoPath: localRepoPath.trim() || undefined,
        readmeContent,
        projectDescription,
        pipeline,
        connectivityMode,
        sshConfig: connectivityMode === "ssh-reverse" ? sshConfig : undefined,
        tailscaleIp: connectivityMode === "tailscale" ? tailscaleIp : undefined,
        approvalPolicy,
        pin: approvalPolicy === "pin" && customPin.trim() ? customPin.trim() : undefined,
        externalIdes,
        orchestratorCli: orchCliEnabled
          ? {
              enabled: true,
              adapter: orchCliAdapter,
              model: orchCliModel.trim() || undefined,
              customCommand: orchCliAdapter === "custom" ? orchCustomCmd : undefined,
              autoStart: true
            }
          : undefined,
        scaffoldBrief
      });
      onLaunched();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLaunching(false);
    }
  };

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
            <h1 className="text-base font-bold text-white">Create Swarm Session</h1>
            <p className="text-xs text-slate-400">Configure repository, README brief, pipeline, network, and orchestrator</p>
          </div>
        </div>
        <button
          onClick={() => void handleLaunch()}
          disabled={launching}
          data-testid="launch-swarm-btn"
          className="inline-flex items-center gap-2 rounded-xl bg-cyan-400 px-5 py-2 text-sm font-bold text-slate-950 transition hover:bg-cyan-300 disabled:opacity-50"
        >
          <Play className="h-4 w-4 fill-current" />
          <span>{launching ? "Starting Hub..." : "Launch Swarm Hub"}</span>
        </button>
      </header>

      <main className="mx-auto grid max-w-7xl gap-6 px-6 pt-6 lg:grid-cols-[1fr_320px]">
        <div className="space-y-6">
          {error && (
            <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-sm text-rose-200">
              {error}
            </div>
          )}

          {/* 1. Repository & Session */}
          <section className="rounded-2xl border border-slate-800 bg-[#0e1526] p-5">
            <div className="mb-4 flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-semibold text-white">
                <GitBranch className="h-4 w-4 text-cyan-400" />
                <span>1. Target Repository &amp; Session</span>
              </div>
              <button
                type="button"
                onClick={() => setShowNewRepo((v) => !v)}
                className="inline-flex items-center gap-1 rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-2.5 py-1 text-xs font-medium text-cyan-300 hover:bg-cyan-500/20"
              >
                <Plus className="h-3.5 w-3.5" />
                New GitHub Repo
              </button>
            </div>

            {showNewRepo && (
              <div className="mb-4 flex flex-wrap items-end gap-3 rounded-xl border border-cyan-500/30 bg-[#090d16] p-3.5">
                <label className="flex-1 text-xs">
                  <span className="text-slate-400">Repo Name (or org/name)</span>
                  <input
                    type="text"
                    placeholder="my-hackathon-app"
                    value={newRepoName}
                    onChange={(e) => setNewRepoName(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-sm text-white focus:border-cyan-400 focus:outline-none"
                  />
                </label>
                <label className="flex items-center gap-2 pb-2 text-xs text-slate-300">
                  <input
                    type="checkbox"
                    checked={newRepoPrivate}
                    onChange={(e) => setNewRepoPrivate(e.target.checked)}
                    className="accent-cyan-400"
                  />
                  Private
                </label>
                <button
                  type="button"
                  onClick={() => void handleCreateRepo()}
                  disabled={creatingRepo}
                  className="rounded-lg bg-cyan-400 px-3.5 py-1.5 text-xs font-bold text-slate-950 hover:bg-cyan-300"
                >
                  {creatingRepo ? "Creating..." : "Create on GitHub"}
                </button>
              </div>
            )}

            <div className="grid gap-4 sm:grid-cols-2">
              <label className="text-xs">
                <span className="font-medium text-slate-300">Session Name</span>
                <input
                  type="text"
                  value={sessionName}
                  onChange={(e) => setSessionName(e.target.value)}
                  className="mt-1.5 w-full rounded-xl border border-slate-800 bg-[#090d16] px-3.5 py-2 text-sm text-white focus:border-cyan-400 focus:outline-none"
                />
              </label>

              <div className="text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-medium text-slate-300">Pick from your GitHub Repos</span>
                  <button
                    type="button"
                    onClick={() => void loadRepos()}
                    className="text-cyan-400 hover:text-cyan-300"
                  >
                    <RefreshCw className={`inline h-3 w-3 ${loadingRepos ? "animate-spin" : ""}`} />
                  </button>
                </div>
                <select
                  value=""
                  onChange={(e) => {
                    const url = e.target.value;
                    if (!url) return;
                    setRepoUrl(url);
                    void handleFetchReadme(url);
                  }}
                  className="mt-1.5 w-full rounded-xl border border-slate-800 bg-[#090d16] px-3 py-2 text-sm text-slate-200 focus:border-cyan-400 focus:outline-none"
                >
                  <option value="">
                    {repos.length > 0 ? "Select a GitHub repository..." : "No gh repos listed (or enter URL manually)"}
                  </option>
                  {repos.map((r) => (
                    <option key={r.nameWithOwner} value={r.url}>
                      {r.nameWithOwner} {r.isPrivate ? "(private)" : ""}
                    </option>
                  ))}
                </select>
              </div>

              <label className="text-xs sm:col-span-2">
                <span className="font-medium text-slate-300">GitHub Repository URL (or local git path)</span>
                <div className="mt-1.5 flex gap-2">
                  <input
                    type="text"
                    placeholder="https://github.com/Asociatie-studenti-SA/swarm-hub"
                    value={repoUrl}
                    onChange={(e) => setRepoUrl(e.target.value)}
                    data-testid="create-repo-url"
                    className="flex-1 rounded-xl border border-slate-800 bg-[#090d16] px-3.5 py-2 font-mono text-xs text-white focus:border-cyan-400 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => void handleFetchReadme()}
                    className="rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-300 hover:text-white"
                  >
                    Load README
                  </button>
                </div>
              </label>

              <label className="text-xs sm:col-span-2">
                <span className="font-medium text-slate-300">Local Host Workspace Folder (Optional — for local IDE MCP &amp; brief files)</span>
                <div className="mt-1.5 flex gap-2">
                  <input
                    type="text"
                    placeholder="/home/user/projects/my-repo"
                    value={localRepoPath}
                    onChange={(e) => setLocalRepoPath(e.target.value)}
                    className="flex-1 rounded-xl border border-slate-800 bg-[#090d16] px-3.5 py-2 font-mono text-xs text-slate-200 focus:border-cyan-400 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => void handlePickLocalFolder()}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-200 hover:border-cyan-400/50"
                  >
                    <FolderOpen className="h-3.5 w-3.5 text-cyan-400" />
                    Browse
                  </button>
                </div>
              </label>
            </div>
          </section>

          {/* 2. Project Brief & Pipeline */}
          <section className="rounded-2xl border border-slate-800 bg-[#0e1526] p-5">
            <div className="mb-4 flex items-center gap-2 text-sm font-semibold text-white">
              <FileText className="h-4 w-4 text-cyan-400" />
              <span>2. Project Brief (README.md / Description) &amp; Pipeline</span>
            </div>

            <div className="mb-5 grid gap-4 md:grid-cols-2">
              <div className="text-xs">
                <span className="font-medium text-slate-300">Project Description / Goal (Optional)</span>
                <textarea
                  rows={6}
                  placeholder="Describe what the swarm should build, key constraints, stack preferences, or hackathon goals..."
                  value={projectDescription}
                  onChange={(e) => setProjectDescription(e.target.value)}
                  className="mt-1.5 w-full rounded-xl border border-slate-800 bg-[#090d16] p-3 text-xs text-slate-100 focus:border-cyan-400 focus:outline-none"
                />
              </div>

              <div
                onDragOver={(e) => e.preventDefault()}
                onDrop={handleDropReadme}
                className="flex flex-col text-xs"
              >
                <div className="flex items-center justify-between">
                  <span className="font-medium text-slate-300">README.md Context (Optional — Drop or Upload)</span>
                  <label className="inline-flex cursor-pointer items-center gap-1 text-cyan-400 hover:text-cyan-300">
                    <Upload className="h-3 w-3" />
                    <span>Import .md</span>
                    <input type="file" accept=".md,.txt" onChange={handleFileInput} className="hidden" />
                  </label>
                </div>
                <textarea
                  rows={6}
                  placeholder="Paste or drop a README.md file here. Auto-seeded into the Orchestrator prompt..."
                  value={readmeContent}
                  onChange={(e) => setReadmeContent(e.target.value)}
                  className="mt-1.5 w-full rounded-xl border border-dashed border-slate-700 bg-[#090d16] p-3 font-mono text-[11px] text-slate-200 focus:border-cyan-400 focus:outline-none"
                />
              </div>
            </div>

            <label className="mb-5 flex cursor-pointer items-center gap-2 text-xs text-slate-300">
              <input
                type="checkbox"
                checked={scaffoldBrief}
                onChange={(e) => setScaffoldBrief(e.target.checked)}
                className="accent-cyan-400"
              />
              <span>Write <code>ORCHESTRATOR_README.md</code> into local repo directory on start</span>
            </label>

            <PipelineEditor value={pipeline} onChange={setPipeline} />
          </section>

          {/* 3. Network Connectivity & Access Policy */}
          <section className="rounded-2xl border border-slate-800 bg-[#0e1526] p-5">
            <div className="mb-4 flex items-center gap-2 text-sm font-semibold text-white">
              <Network className="h-4 w-4 text-cyan-400" />
              <span>3. Network Connectivity &amp; Security</span>
            </div>

            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {[
                {
                  id: "lan" as const,
                  title: "LAN Auto-Discovery",
                  desc: `Local Wi-Fi UDP (${networks?.lan[0] || "auto"})`,
                  icon: Wifi
                },
                {
                  id: "cloudflare" as const,
                  title: "Cloudflare Tunnel",
                  desc: "Zero-account public HTTPS URL",
                  icon: Cloud
                },
                {
                  id: "ssh-reverse" as const,
                  title: "SSH Reverse (-R)",
                  desc: "Expose via your VPS / jump host",
                  icon: Terminal
                },
                {
                  id: "tailscale" as const,
                  title: "Tailscale / Mesh",
                  desc: networks?.tailscale ? `Detected ${networks.tailscale}` : "Enter VPN IP",
                  icon: Globe
                }
              ].map((opt) => {
                const Icon = opt.icon;
                const active = connectivityMode === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setConnectivityMode(opt.id)}
                    className={`rounded-xl border p-3.5 text-left transition ${
                      active
                        ? "border-cyan-400 bg-cyan-500/10"
                        : "border-slate-800 bg-[#0b1120] hover:border-slate-700"
                    }`}
                  >
                    <Icon className={`h-4 w-4 ${active ? "text-cyan-300" : "text-slate-400"}`} />
                    <div className="mt-2 text-xs font-semibold text-white">{opt.title}</div>
                    <div className="mt-0.5 text-[11px] text-slate-400">{opt.desc}</div>
                  </button>
                );
              })}
            </div>

            {connectivityMode === "ssh-reverse" && (
              <div className="mt-4 grid gap-3 rounded-xl border border-slate-800 bg-[#090d16] p-4 sm:grid-cols-3">
                <label className="text-xs">
                  <span className="text-slate-400">SSH Host (or ~/.ssh/config alias)</span>
                  <input
                    type="text"
                    placeholder="vps.example.com"
                    value={sshConfig.host}
                    onChange={(e) => setSshConfig({ ...sshConfig, host: e.target.value })}
                    className="mt-1 w-full rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1.5 text-xs text-white"
                  />
                </label>
                <label className="text-xs">
                  <span className="text-slate-400">SSH User</span>
                  <input
                    type="text"
                    value={sshConfig.user || ""}
                    onChange={(e) => setSshConfig({ ...sshConfig, user: e.target.value })}
                    className="mt-1 w-full rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1.5 text-xs text-white"
                  />
                </label>
                <label className="text-xs">
                  <span className="text-slate-400">Remote Bind Port</span>
                  <input
                    type="number"
                    value={sshConfig.remotePort || 8787}
                    onChange={(e) => setSshConfig({ ...sshConfig, remotePort: Number(e.target.value) })}
                    className="mt-1 w-full rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1.5 text-xs text-white"
                  />
                </label>
                <label className="text-xs sm:col-span-2">
                  <span className="text-slate-400">Public Base URL (optional, e.g. https://hub.mydomain.com)</span>
                  <input
                    type="text"
                    placeholder="http://vps.example.com:8787"
                    value={sshConfig.publicBaseUrl || ""}
                    onChange={(e) => setSshConfig({ ...sshConfig, publicBaseUrl: e.target.value })}
                    className="mt-1 w-full rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1.5 text-xs text-white"
                  />
                </label>
                <label className="text-xs">
                  <span className="text-slate-400">Identity Key Path (optional)</span>
                  <input
                    type="text"
                    placeholder="~/.ssh/id_ed25519"
                    value={sshConfig.keyPath || ""}
                    onChange={(e) => setSshConfig({ ...sshConfig, keyPath: e.target.value })}
                    className="mt-1 w-full rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1.5 text-xs text-white"
                  />
                </label>
              </div>
            )}

            {connectivityMode === "tailscale" && (
              <div className="mt-4 rounded-xl border border-slate-800 bg-[#090d16] p-3.5 text-xs">
                <label>
                  <span className="text-slate-400">Tailscale / ZeroTier IP Address</span>
                  <input
                    type="text"
                    placeholder="100.x.y.z"
                    value={tailscaleIp}
                    onChange={(e) => setTailscaleIp(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-1.5 font-mono text-white"
                  />
                </label>
              </div>
            )}

            <div className="mt-4 grid gap-3 sm:grid-cols-3">
              {[
                { id: "manual" as const, label: "Host Manual Approval", desc: "Click Approve on Host for each joining worker" },
                { id: "pin" as const, label: "6-Digit PIN Auto-Approve", desc: "Workers with the PIN join immediately" },
                {
                  id: "github-collaborator" as const,
                  label: "GitHub Collaborator Auto",
                  desc: "Auto-approve teammates with push access on repo"
                }
              ].map((pol) => (
                <button
                  key={pol.id}
                  type="button"
                  onClick={() => setApprovalPolicy(pol.id)}
                  className={`rounded-xl border p-3 text-left text-xs ${
                    approvalPolicy === pol.id
                      ? "border-emerald-400/70 bg-emerald-500/10"
                      : "border-slate-800 bg-[#0b1120] hover:border-slate-700"
                  }`}
                >
                  <div className="flex items-center gap-1.5 font-semibold text-white">
                    <KeyRound className="h-3.5 w-3.5 text-emerald-400" />
                    {pol.label}
                  </div>
                  <p className="mt-1 text-[11px] text-slate-400">{pol.desc}</p>
                </button>
              ))}
            </div>

            {approvalPolicy === "pin" && (
              <div className="mt-3 flex items-center gap-3 text-xs">
                <span className="text-slate-400">Custom PIN (leave blank to auto-generate):</span>
                <input
                  type="text"
                  maxLength={6}
                  placeholder="482910"
                  value={customPin}
                  onChange={(e) => setCustomPin(e.target.value)}
                  className="w-28 rounded-lg border border-slate-700 bg-[#090d16] px-2.5 py-1 font-mono text-amber-300"
                />
              </div>
            )}
          </section>

          {/* 4. Hybrid Orchestrator */}
          <section className="rounded-2xl border border-slate-800 bg-[#0e1526] p-5">
            <div className="mb-4 flex items-center gap-2 text-sm font-semibold text-white">
              <Shield className="h-4 w-4 text-cyan-400" />
              <span>4. Hybrid Orchestrator Mode</span>
            </div>

            <div className="space-y-4 text-xs">
              <div>
                <div className="font-medium text-slate-300">Auto-Configure MCP for External IDEs (when local repo folder is set)</div>
                <div className="mt-2 flex flex-wrap gap-2">
                  {IDE_OPTIONS.map((ide) => {
                    const checked = externalIdes.includes(ide.id);
                    return (
                      <button
                        key={ide.id}
                        type="button"
                        onClick={() => toggleIde(ide.id)}
                        className={`rounded-lg border px-3 py-1.5 font-medium transition ${
                          checked
                            ? "border-cyan-400/60 bg-cyan-500/15 text-cyan-200"
                            : "border-slate-800 bg-[#090d16] text-slate-400"
                        }`}
                      >
                        {ide.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="rounded-xl border border-slate-800 bg-[#090d16] p-4">
                <label className="flex cursor-pointer items-center justify-between">
                  <div>
                    <span className="font-semibold text-white">Auto-Launch In-App Orchestrator AI CLI</span>
                    <p className="text-[11px] text-slate-400">
                      Spawns a local AI CLI inside SwarmHub seeded with your pipeline and README brief.
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    checked={orchCliEnabled}
                    onChange={(e) => setOrchCliEnabled(e.target.checked)}
                    className="h-4 w-4 accent-cyan-400"
                  />
                </label>

                {orchCliEnabled && (
                  <div className="mt-3 grid gap-3 sm:grid-cols-2">
                    <label>
                      <span className="text-slate-400">Orchestrator CLI Adapter</span>
                      <select
                        value={orchCliAdapter}
                        onChange={(e) => setOrchCliAdapter(e.target.value as CliAdapterId)}
                        className="mt-1 w-full rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1.5 text-white"
                      >
                        {["kiro-cli", "claude", "codex", "gemini", "cursor-agent", "opencode", "custom"].map((id) => (
                          <option key={id} value={id}>
                            {id}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      <span className="text-slate-400">Model Override (optional)</span>
                      <input
                        type="text"
                        placeholder="e.g. claude-sonnet-4"
                        value={orchCliModel}
                        onChange={(e) => setOrchCliModel(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1.5 text-white"
                      />
                    </label>
                    {orchCliAdapter === "custom" && (
                      <label className="sm:col-span-2">
                        <span className="text-slate-400">Custom Command Template</span>
                        <input
                          type="text"
                          placeholder="my-agent --prompt {{prompt}}"
                          value={orchCustomCmd}
                          onChange={(e) => setOrchCustomCmd(e.target.value)}
                          className="mt-1 w-full rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1.5 font-mono text-white"
                        />
                      </label>
                    )}
                  </div>
                )}
              </div>
            </div>
          </section>
        </div>

        {/* Summary Rail */}
        <aside className="h-fit space-y-4 rounded-2xl border border-slate-800 bg-[#0e1526] p-5 lg:sticky lg:top-20">
          <h2 className="text-sm font-bold text-white">Launch Summary</h2>
          <dl className="space-y-2.5 text-xs">
            <div>
              <dt className="text-slate-500">Session</dt>
              <dd className="font-medium text-slate-200">{sessionName || "SwarmHub Session"}</dd>
            </div>
            <div>
              <dt className="text-slate-500">Repository</dt>
              <dd className="truncate font-mono text-cyan-300">{repoUrl || "(none set yet)"}</dd>
            </div>
            <div>
              <dt className="text-slate-500">Pipeline Preset</dt>
              <dd className="font-medium text-emerald-300">
                {pipeline.preset} ({pipeline.stages.filter((s) => s.enabled).length} stages)
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">Judges &amp; Threshold</dt>
              <dd className="font-mono text-slate-200">
                {pipeline.judgeCount} judges · ≥ {pipeline.scoreThreshold}/10
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">Connectivity</dt>
              <dd className="font-medium text-slate-200">{connectivityMode}</dd>
            </div>
            <div>
              <dt className="text-slate-500">Security Policy</dt>
              <dd className="font-medium text-slate-200">{approvalPolicy}</dd>
            </div>
          </dl>
          <button
            type="button"
            onClick={() => void handleLaunch()}
            disabled={launching}
            className="w-full rounded-xl bg-cyan-400 py-2.5 text-sm font-bold text-slate-950 transition hover:bg-cyan-300 disabled:opacity-50"
          >
            {launching ? "Starting Hub..." : "Launch Swarm Hub"}
          </button>
        </aside>
      </main>
    </div>
  );
}
