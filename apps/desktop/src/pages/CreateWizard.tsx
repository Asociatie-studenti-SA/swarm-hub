import { ChevronLeft, FolderOpen, Plus, RefreshCw, Upload } from "lucide-react";
import { useEffect, useState, type ChangeEvent, type DragEvent } from "react";
import {
  AppleRow,
  AppleSection,
  AppleSegmentedControl,
  AppleSheet,
  AppleSwitch
} from "../components/apple/Primitives";
import { PipelineEditor, makePipelinePreset } from "../components/PipelineEditor";
import { controlApi, pickFolderNative } from "../lib/api";
import type {
  ApprovalPolicy,
  CliAdapterId,
  CodingAppId,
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
  { id: "antigravity", label: "Antigravity" },
  { id: "kiro", label: "Kiro Crew" },
  { id: "codex", label: "Codex" },
  { id: "claude", label: "Claude Code" },
  { id: "cursor", label: "Cursor" }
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

  const [newRepoSheetOpen, setNewRepoSheetOpen] = useState(false);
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

  const [primaryCodingApp, setPrimaryCodingApp] = useState<CodingAppId>("antigravity");
  const [openCodingAppOnLaunch, setOpenCodingAppOnLaunch] = useState(false);
  const [externalIdes, setExternalIdes] = useState<ExternalIdeId[]>([
    "antigravity",
    "kiro",
    "codex",
    "claude"
  ]);
  const installedClis = doctor?.installedClis.filter((c) => c.installed) || [];
  const [orchCliEnabled, setOrchCliEnabled] = useState(false);
  const [orchCliAdapter, setOrchCliAdapter] = useState<CliAdapterId>(installedClis[0]?.id || "agy");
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
      // ignore if gh is not signed in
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
      setNewRepoSheetOpen(false);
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
        primaryCodingApp,
        openCodingAppOnLaunch,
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
    <div className="min-h-screen pb-16">
      <header className="glass apple-toolbar">
        <div className="flex items-center gap-3">
          <button type="button" onClick={onBack} className="apple-btn apple-btn--plain">
            <ChevronLeft className="h-4 w-4" aria-hidden="true" />
            <span>Back</span>
          </button>
          <h1 className="text-[16px] font-semibold text-[var(--label)]">New Swarm Session</h1>
        </div>
        <button
          type="button"
          onClick={() => void handleLaunch()}
          disabled={launching}
          data-testid="launch-swarm-btn"
          className="apple-btn apple-btn--prominent"
        >
          {launching ? "Starting Hub..." : "Launch Swarm"}
        </button>
      </header>

      <main className="mx-auto max-w-[740px] space-y-7 px-5 pt-6">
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

        <AppleSection
          title="Repository"
          action={
            <button
              type="button"
              onClick={() => setNewRepoSheetOpen(true)}
              className="apple-btn apple-btn--plain"
              style={{ minHeight: "22px", fontSize: "12px" }}
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>New Repo...</span>
            </button>
          }
        >
          <AppleRow
            label="Session Name"
            trailing={
              <input
                type="text"
                value={sessionName}
                onChange={(e) => setSessionName(e.target.value)}
                className="apple-field w-64"
              />
            }
          />
          <AppleRow
            label="GitHub Repository"
            trailing={
              <div className="flex items-center gap-2">
                <select
                  value=""
                  onChange={(e) => {
                    const url = e.target.value;
                    if (!url) return;
                    setRepoUrl(url);
                    void handleFetchReadme(url);
                  }}
                  className="apple-select w-56"
                >
                  <option value="">
                    {repos.length > 0 ? "Choose from gh..." : "Enter URL below"}
                  </option>
                  {repos.map((r) => (
                    <option key={r.nameWithOwner} value={r.url}>
                      {r.nameWithOwner} {r.isPrivate ? "(private)" : ""}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => void loadRepos()}
                  aria-label="Refresh GitHub repositories"
                  className="apple-btn apple-btn--neutral"
                  style={{ padding: "0 10px" }}
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${loadingRepos ? "animate-spin" : ""}`} />
                </button>
              </div>
            }
          />
          <div className="apple-list-row apple-list-row--stack">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[14px] font-medium text-[var(--label)]">Repository URL</span>
              <button
                type="button"
                onClick={() => void handleFetchReadme()}
                className="apple-btn apple-btn--tinted"
              >
                Load README
              </button>
            </div>
            <input
              type="text"
              placeholder="https://github.com/Asociatie-studenti-SA/swarm-hub"
              value={repoUrl}
              onChange={(e) => setRepoUrl(e.target.value)}
              data-testid="create-repo-url"
              className="apple-field font-mono text-[12px]"
            />
          </div>
          <div className="apple-list-row apple-list-row--stack">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[14px] font-medium text-[var(--label)]">
                Local Folder <span className="font-normal text-[var(--label-2)]">(optional)</span>
              </span>
              <button
                type="button"
                onClick={() => void handlePickLocalFolder()}
                className="apple-btn apple-btn--neutral"
              >
                <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Browse...</span>
              </button>
            </div>
            <input
              type="text"
              placeholder="/home/user/projects/my-repo"
              value={localRepoPath}
              onChange={(e) => setLocalRepoPath(e.target.value)}
              className="apple-field font-mono text-[12px]"
            />
          </div>
        </AppleSection>

        <AppleSection
          title="Project Brief"
          footer="Seeded into the Orchestrator prompt so every teammate and judge understands the architecture."
        >
          <div className="apple-list-row apple-list-row--stack">
            <span className="text-[14px] font-medium text-[var(--label)]">
              Description <span className="font-normal text-[var(--label-2)]">(optional)</span>
            </span>
            <textarea
              rows={3}
              placeholder="Describe the goal, tech stack, or constraints..."
              value={projectDescription}
              onChange={(e) => setProjectDescription(e.target.value)}
              className="apple-textarea"
            />
          </div>
          <div
            onDragOver={(e) => e.preventDefault()}
            onDrop={handleDropReadme}
            className="apple-list-row apple-list-row--stack"
          >
            <div className="flex items-center justify-between">
              <span className="text-[14px] font-medium text-[var(--label)]">
                README.md <span className="font-normal text-[var(--label-2)]">(optional — drop or import)</span>
              </span>
              <label className="apple-btn apple-btn--tinted cursor-pointer">
                <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Import File...</span>
                <input type="file" accept=".md,.txt" onChange={handleFileInput} className="hidden" />
              </label>
            </div>
            <textarea
              rows={4}
              placeholder="Paste or drop a README.md file..."
              value={readmeContent}
              onChange={(e) => setReadmeContent(e.target.value)}
              className="apple-textarea font-mono text-[12px]"
            />
          </div>
          <AppleRow
            label="Write ORCHESTRATOR_README.md"
            subtitle="Save brief into the local repository folder on launch"
            trailing={
              <AppleSwitch
                checked={scaffoldBrief}
                onChange={setScaffoldBrief}
                ariaLabel="Write ORCHESTRATOR_README.md"
              />
            }
          />
        </AppleSection>

        <section className="space-y-4">
          <div className="apple-list-header">
            <span>Pipeline</span>
          </div>
          <PipelineEditor value={pipeline} onChange={setPipeline} />
        </section>

        <AppleSection title="Connectivity & Access">
          <AppleRow
            label="Network Transport"
            subtitle={networks?.lan[0] ? `Local IP: ${networks.lan[0]}` : undefined}
            trailing={
              <AppleSegmentedControl<ConnectivityMode>
                ariaLabel="Network Transport"
                value={connectivityMode}
                onChange={setConnectivityMode}
                options={[
                  { value: "lan", label: "LAN" },
                  { value: "cloudflare", label: "Cloudflare" },
                  { value: "ssh-reverse", label: "SSH -R" },
                  { value: "tailscale", label: "Tailscale" }
                ]}
              />
            }
          />

          {connectivityMode === "ssh-reverse" && (
            <div className="apple-list-row apple-list-row--stack">
              <div className="grid gap-3 sm:grid-cols-2">
                <input
                  type="text"
                  placeholder="SSH Host or ~/.ssh/config alias"
                  value={sshConfig.host}
                  onChange={(e) => setSshConfig({ ...sshConfig, host: e.target.value })}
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
                  placeholder="Remote Port (8787)"
                  value={sshConfig.remotePort || 8787}
                  onChange={(e) => setSshConfig({ ...sshConfig, remotePort: Number(e.target.value) })}
                  className="apple-field font-mono"
                />
                <input
                  type="text"
                  placeholder="Identity Key Path (optional)"
                  value={sshConfig.keyPath || ""}
                  onChange={(e) => setSshConfig({ ...sshConfig, keyPath: e.target.value })}
                  className="apple-field font-mono text-[12px]"
                />
                <input
                  type="text"
                  placeholder="Public Base URL (optional)"
                  value={sshConfig.publicBaseUrl || ""}
                  onChange={(e) => setSshConfig({ ...sshConfig, publicBaseUrl: e.target.value })}
                  className="apple-field font-mono text-[12px] sm:col-span-2"
                />
              </div>
            </div>
          )}

          {connectivityMode === "tailscale" && (
            <AppleRow
              label="Tailscale / ZeroTier IP"
              trailing={
                <input
                  type="text"
                  placeholder="100.x.y.z"
                  value={tailscaleIp}
                  onChange={(e) => setTailscaleIp(e.target.value)}
                  className="apple-field w-48 font-mono"
                />
              }
            />
          )}

          <AppleRow
            label="Worker Approval"
            trailing={
              <AppleSegmentedControl<ApprovalPolicy>
                ariaLabel="Worker Approval"
                value={approvalPolicy}
                onChange={setApprovalPolicy}
                options={[
                  { value: "manual", label: "Manual" },
                  { value: "pin", label: "6-Digit PIN" },
                  { value: "github-collaborator", label: "GitHub" }
                ]}
              />
            }
          />

          {approvalPolicy === "pin" && (
            <AppleRow
              label="Custom PIN"
              subtitle="Leave blank to generate a random 6-digit PIN"
              trailing={
                <input
                  type="text"
                  maxLength={6}
                  placeholder="Auto"
                  value={customPin}
                  onChange={(e) => setCustomPin(e.target.value)}
                  className="apple-field w-28 text-center font-mono tracking-widest"
                />
              }
            />
          )}
        </AppleSection>

        <AppleSection title="Orchestrator (AI Coding Apps &amp; CLIs)">
          <AppleRow
            label="Primary AI Coding App"
            subtitle="Auto-configures MCP and seeds your session for this app"
            trailing={
              <AppleSegmentedControl<CodingAppId>
                ariaLabel="Primary AI Coding App"
                value={primaryCodingApp}
                onChange={setPrimaryCodingApp}
                options={[
                  { value: "antigravity", label: "Antigravity" },
                  { value: "kiro-crew", label: "Kiro Crew" },
                  { value: "codex", label: "Codex" },
                  { value: "claude-code", label: "Claude Code" }
                ]}
              />
            }
          />
          <AppleRow
            label="Open Coding App on Launch"
            subtitle="Launches the selected AI Coding App on your workspace when Hub starts"
            trailing={
              <AppleSwitch
                checked={openCodingAppOnLaunch}
                onChange={setOpenCodingAppOnLaunch}
                ariaLabel="Open Coding App on Launch"
              />
            }
          />
          <div className="apple-list-row apple-list-row--stack">
            <div className="text-[14px] font-medium text-[var(--label)]">Auto-Configure MCP for Apps</div>
            <div className="flex flex-wrap gap-2">
              {IDE_OPTIONS.map((ide) => {
                const active = externalIdes.includes(ide.id);
                return (
                  <button
                    key={ide.id}
                    type="button"
                    onClick={() => toggleIde(ide.id)}
                    aria-pressed={active}
                    className={`apple-btn ${active ? "apple-btn--tinted" : "apple-btn--neutral"}`}
                  >
                    {ide.label}
                  </button>
                );
              })}
            </div>
          </div>

          <AppleRow
            label="Auto-Launch Headless CLI"
            subtitle="Optionally runs an in-app headless CLI agent instead of controlling via GUI app"
            trailing={
              <AppleSwitch
                checked={orchCliEnabled}
                onChange={setOrchCliEnabled}
                ariaLabel="Auto-Launch Headless CLI"
              />
            }
          />

          {orchCliEnabled && (
            <>
              <AppleRow
                label="CLI Adapter"
                trailing={
                  <select
                    value={orchCliAdapter}
                    onChange={(e) => setOrchCliAdapter(e.target.value as CliAdapterId)}
                    className="apple-select w-52"
                  >
                    <option value="agy">Antigravity (agy)</option>
                    <option value="kiro-cli">Kiro Crew (kiro-cli)</option>
                    <option value="codex">Codex (codex)</option>
                    <option value="claude">Claude Code (claude)</option>
                    <option value="gemini">Gemini CLI</option>
                    <option value="cursor-agent">Cursor Agent</option>
                    <option value="opencode">OpenCode</option>
                    <option value="custom">Custom Command</option>
                  </select>
                }
              />
              <AppleRow
                label="Model Override"
                trailing={
                  <input
                    type="text"
                    placeholder="Default"
                    value={orchCliModel}
                    onChange={(e) => setOrchCliModel(e.target.value)}
                    className="apple-field w-48"
                  />
                }
              />
              {orchCliAdapter === "custom" && (
                <AppleRow
                  label="Custom Command"
                  trailing={
                    <input
                      type="text"
                      placeholder="my-agent {{prompt}}"
                      value={orchCustomCmd}
                      onChange={(e) => setOrchCustomCmd(e.target.value)}
                      className="apple-field w-64 font-mono text-[12px]"
                    />
                  }
                />
              )}
            </>
          )}
        </AppleSection>
      </main>

      <AppleSheet
        open={newRepoSheetOpen}
        onClose={() => setNewRepoSheetOpen(false)}
        title="New GitHub Repository"
        subtitle="Creates a repository via GitHub CLI (gh)"
        maxWidth="max-w-md"
      >
        <AppleSection>
          <AppleRow
            label="Name"
            trailing={
              <input
                type="text"
                placeholder="my-swarm-project"
                value={newRepoName}
                onChange={(e) => setNewRepoName(e.target.value)}
                className="apple-field w-56"
              />
            }
          />
          <AppleRow
            label="Private Repository"
            trailing={
              <AppleSwitch
                checked={newRepoPrivate}
                onChange={setNewRepoPrivate}
                ariaLabel="Private Repository"
              />
            }
          />
        </AppleSection>
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={() => setNewRepoSheetOpen(false)}
            className="apple-btn apple-btn--neutral"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void handleCreateRepo()}
            disabled={creatingRepo || !newRepoName.trim()}
            className="apple-btn apple-btn--prominent"
          >
            {creatingRepo ? "Creating..." : "Create Repository"}
          </button>
        </div>
      </AppleSheet>
    </div>
  );
}
