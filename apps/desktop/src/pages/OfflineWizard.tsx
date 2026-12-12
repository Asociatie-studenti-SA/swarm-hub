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
  CliAdapterId,
  CodingAppId,
  DoctorReport,
  GitHubRepoItem,
  PipelineConfig
} from "../lib/types";

interface OfflineWizardProps {
  doctor: DoctorReport | null;
  initialSessionName?: string;
  initialLocalRepoPath?: string;
  initialRepoUrl?: string;
  onBack: () => void;
  onLaunched: () => void;
}

const APP_CHOICES: Array<{ id: CodingAppId; label: string }> = [
  { id: "antigravity", label: "Antigravity" },
  { id: "kiro-crew", label: "Kiro Crew" },
  { id: "codex", label: "Codex" },
  { id: "claude-code", label: "Claude Code" },
  { id: "cursor", label: "Cursor" }
];

export function OfflineWizard({
  doctor,
  initialSessionName,
  initialLocalRepoPath,
  initialRepoUrl,
  onBack,
  onLaunched
}: OfflineWizardProps) {
  const [sessionName, setSessionName] = useState(initialSessionName || "Local Offline Swarm");
  const [projectSource, setProjectSource] = useState<"local" | "github">(
    initialRepoUrl && !initialLocalRepoPath ? "github" : "local"
  );
  const [localRepoPath, setLocalRepoPath] = useState(initialLocalRepoPath || "~/swarmhub-projects/local-app");
  const [repoUrl, setRepoUrl] = useState(initialRepoUrl || "");
  const [autoInitGit, setAutoInitGit] = useState(true);

  const [repos, setRepos] = useState<GitHubRepoItem[]>([]);
  const [loadingRepos, setLoadingRepos] = useState(false);
  const [newRepoSheetOpen, setNewRepoSheetOpen] = useState(false);
  const [newRepoName, setNewRepoName] = useState("");
  const [newRepoPrivate, setNewRepoPrivate] = useState(false);
  const [creatingRepo, setCreatingRepo] = useState(false);

  const [projectDescription, setProjectDescription] = useState("");
  const [readmeContent, setReadmeContent] = useState("");
  const [pipeline, setPipeline] = useState<PipelineConfig>(() => makePipelinePreset("full-swarm"));

  const [primaryCodingApp, setPrimaryCodingApp] = useState<CodingAppId>("antigravity");
  const [openCodingAppOnLaunch, setOpenCodingAppOnLaunch] = useState(false);
  const [enabledApps, setEnabledApps] = useState<CodingAppId[]>([
    "antigravity",
    "kiro-crew",
    "codex",
    "claude-code"
  ]);

  const installedClis = doctor?.installedClis.filter((c) => c.installed) || [];
  const [autoLaunchOrchCli, setAutoLaunchOrchCli] = useState(false);
  const [orchCliAdapter, setOrchCliAdapter] = useState<CliAdapterId>(installedClis[0]?.id || "agy");
  const [orchCliModel, setOrchCliModel] = useState("");
  const [orchCustomCmd, setOrchCustomCmd] = useState("");

  const [maxSubagents, setMaxSubagents] = useState<number | "auto">("auto");
  const [reserveRamMb, setReserveRamMb] = useState(1536);

  const [launching, setLaunching] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadRepos = async () => {
    setLoadingRepos(true);
    try {
      const res = await controlApi.listGitHubRepos();
      setRepos(res.repos);
    } catch {
      // offline or gh not logged in — completely fine
    } finally {
      setLoadingRepos(false);
    }
  };

  useEffect(() => {
    void loadRepos();
  }, []);

  const deriveCloneFolder = (url: string) => {
    const clean = url.trim().replace(/\.git$/i, "").replace(/\/+$/, "");
    const name = clean.split(/[/:]/).filter(Boolean).pop() || "github-project";
    return `~/swarmhub-projects/${name}`;
  };

  const handleFetchReadme = async (urlOverride?: string, localOverride?: string) => {
    try {
      const res = await controlApi.fetchReadme({
        repoUrl: urlOverride ?? repoUrl,
        localPath: localOverride ?? localRepoPath
      });
      if (res.content) setReadmeContent(res.content);
    } catch {
      // ignore if unreachable offline
    }
  };

  const handlePickLocalFolder = async () => {
    const folder = await pickFolderNative("Enter local project folder path:");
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
      setLocalRepoPath(deriveCloneFolder(res.repo.url));
      setNewRepoSheetOpen(false);
      setNewRepoName("");
      await loadRepos();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setCreatingRepo(false);
    }
  };

  const handleFileInput = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setReadmeContent(await file.text());
  };

  const handleDropReadme = async (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    const file = e.dataTransfer.files?.[0];
    if (!file) return;
    setReadmeContent(await file.text());
  };

  const toggleApp = (appId: CodingAppId) => {
    setEnabledApps((prev) =>
      prev.includes(appId) ? prev.filter((x) => x !== appId) : [...prev, appId]
    );
  };

  const handleLaunch = async () => {
    if (!localRepoPath.trim() && !(projectSource === "github" && repoUrl.trim())) {
      setError("Choose a local project folder or a GitHub repository.");
      return;
    }
    if (projectSource === "github" && !repoUrl.trim()) {
      setError("Enter or select a GitHub repository URL.");
      return;
    }
    setLaunching(true);
    setError(null);
    try {
      const finalApps = enabledApps.includes(primaryCodingApp)
        ? enabledApps
        : [primaryCodingApp, ...enabledApps];

      await controlApi.startOffline({
        sessionName: sessionName.trim() || "Offline Swarm",
        projectSource,
        localRepoPath: localRepoPath.trim() || deriveCloneFolder(repoUrl),
        repoUrl: repoUrl.trim() || undefined,
        autoInitGit,
        readmeContent,
        projectDescription,
        pipeline: { ...pipeline, reserveRamMb },
        primaryCodingApp,
        openCodingAppOnLaunch,
        enabledApps: finalApps,
        autoLaunchOrchestratorCli: autoLaunchOrchCli,
        orchestratorCliAdapter: orchCliAdapter,
        orchestratorCliModel: orchCliModel.trim() || undefined,
        orchestratorCustomCommand: orchCustomCmd.trim() || undefined,
        maxSubagents,
        reserveRamMb
      });
      onLaunched();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLaunching(false);
    }
  };

  const appStatusLabel = (appId: CodingAppId): string => {
    const info = doctor?.installedApps.find((a) => a.id === appId);
    if (!info) return "Ready";
    if (info.appInstalled && info.cliInstalled) return "App + CLI";
    if (info.appInstalled) return "App only";
    if (info.cliInstalled) return "CLI only";
    return "Not detected";
  };

  return (
    <div className="flex min-h-screen flex-col">
      <header className="glass apple-toolbar">
        <div className="flex items-center gap-3">
          <button type="button" onClick={onBack} className="apple-btn apple-btn--plain" style={{ paddingLeft: 0 }}>
            <ChevronLeft className="h-4 w-4" />
            <span>Back</span>
          </button>
          <h1 className="text-[15px] font-semibold text-[var(--label)]">Offline Swarm</h1>
          <span className="apple-badge apple-badge--neutral">Local · 127.0.0.1</span>
        </div>

        <button
          type="button"
          onClick={() => void handleLaunch()}
          disabled={launching}
          data-testid="offline-launch-btn"
          className="apple-btn apple-btn--prominent"
        >
          <span>{launching ? "Starting..." : "Start Offline"}</span>
        </button>
      </header>

      <main className="mx-auto w-full max-w-[780px] flex-1 space-y-6 px-6 py-8">
        {error && (
          <div
            className="rounded-[10px] px-4 py-3 text-[13px]"
            style={{
              background: "var(--fill-2)",
              color: "var(--red-text)",
              border: "0.5px solid var(--separator)"
            }}
          >
            {error}
          </div>
        )}

        {/* Section 1: Project Source (Local Folder OR GitHub Repo) */}
        <AppleSection
          title="Project"
          footer="Run purely against a local folder (auto git-init + isolated worktrees) or clone/attach a GitHub repository."
        >
          <AppleRow
            label="Project Source"
            trailing={
              <AppleSegmentedControl
                value={projectSource}
                onChange={(next) => {
                  setProjectSource(next);
                  if (next === "github" && repoUrl.trim()) {
                    setLocalRepoPath(deriveCloneFolder(repoUrl));
                  }
                }}
                options={[
                  { value: "local", label: "Local Folder" },
                  { value: "github", label: "GitHub Repo" }
                ]}
              />
            }
          />

          <AppleRow
            label="Session Name"
            trailing={
              <input
                type="text"
                value={sessionName}
                onChange={(e) => setSessionName(e.target.value)}
                data-testid="offline-session-name"
                className="apple-field w-64 text-right"
              />
            }
          />

          {projectSource === "github" && (
            <>
              <AppleRow
                label="GitHub Repository"
                trailing={
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setNewRepoSheetOpen(true)}
                      data-testid="offline-new-repo-btn"
                      className="apple-btn apple-btn--neutral"
                    >
                      <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>New Repo...</span>
                    </button>
                    <select
                      value={repoUrl}
                      onChange={(e) => {
                        const url = e.target.value;
                        if (!url) return;
                        setRepoUrl(url);
                        setLocalRepoPath(deriveCloneFolder(url));
                        void handleFetchReadme(url);
                      }}
                      className="apple-select w-48"
                    >
                      <option value="">
                        {repos.length > 0 ? "Choose from gh..." : "Paste URL below"}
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
                  <span className="text-[14px] font-medium text-[var(--label)]">GitHub URL</span>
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
                  placeholder="https://github.com/org/repo"
                  value={repoUrl}
                  onChange={(e) => {
                    const url = e.target.value;
                    setRepoUrl(url);
                    if (url.trim()) setLocalRepoPath(deriveCloneFolder(url));
                  }}
                  data-testid="offline-github-url"
                  className="apple-field font-mono text-[12px]"
                />
              </div>
            </>
          )}

          <div className="apple-list-row apple-list-row--stack">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[14px] font-medium text-[var(--label)]">
                {projectSource === "github" ? "Local Clone Folder" : "Local Project Folder"}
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
              placeholder="/home/user/projects/my-app"
              value={localRepoPath}
              onChange={(e) => setLocalRepoPath(e.target.value)}
              data-testid="offline-local-path"
              className="apple-field font-mono text-[12px]"
            />
          </div>

          {projectSource === "local" && (
            <AppleRow
              label="Optional GitHub Remote URL"
              subtitle="Leave empty for 100% offline, or attach an origin URL"
              trailing={
                <input
                  type="text"
                  placeholder="https://github.com/..."
                  value={repoUrl}
                  onChange={(e) => setRepoUrl(e.target.value)}
                  className="apple-field w-64 font-mono text-[12px]"
                />
              }
            />
          )}

          <AppleRow
            label="Auto-initialize Git repository"
            subtitle="Initialize git + initial commit automatically if the folder is not a repo yet"
            trailing={
              <AppleSwitch
                checked={autoInitGit}
                onChange={setAutoInitGit}
                ariaLabel="Auto-initialize Git repository"
              />
            }
          />
        </AppleSection>

        <AppleSection
          title="Orchestrator Brief"
          footer="Seeded into the autonomous local Orchestrator so it decomposes tasks by priority & difficulty across your coding apps."
        >
          <div className="apple-list-row apple-list-row--stack">
            <span className="text-[14px] font-medium text-[var(--label)]">
              Goal & Instructions <span className="font-normal text-[var(--label-2)]">(optional)</span>
            </span>
            <textarea
              rows={3}
              placeholder="Describe features, priorities, architecture rules..."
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
                README.md <span className="font-normal text-[var(--label-2)]">(auto-read or drop)</span>
              </span>
              <label className="apple-btn apple-btn--tinted cursor-pointer">
                <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Import File...</span>
                <input type="file" accept=".md,.txt" onChange={handleFileInput} className="hidden" />
              </label>
            </div>
            <textarea
              rows={4}
              placeholder="Loaded automatically from your project folder or paste README.md..."
              value={readmeContent}
              onChange={(e) => setReadmeContent(e.target.value)}
              className="apple-textarea font-mono text-[12px]"
            />
          </div>
        </AppleSection>

        {/* Section 2: Orchestrator & Multi-App Pool */}
        <AppleSection
          title="Orchestrator & AI Coding Apps"
          footer="The Orchestrator autonomously queries installed apps and spawns subagents per task difficulty & priority via MCP."
        >
          <div className="apple-list-row apple-list-row--stack">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[14px] font-medium text-[var(--label)]">Primary Orchestrator App</span>
              <span className="text-[12px] text-[var(--label-2)]">Lead coordinator</span>
            </div>
            <AppleSegmentedControl
              value={primaryCodingApp}
              onChange={(v) => setPrimaryCodingApp(v)}
              options={[
                { value: "antigravity", label: "Antigravity" },
                { value: "kiro-crew", label: "Kiro Crew" },
                { value: "codex", label: "Codex" },
                { value: "claude-code", label: "Claude Code" }
              ]}
            />
          </div>

          <AppleRow
            label="Open Orchestrator App on Launch"
            subtitle="Open the primary GUI app directly in the project folder"
            trailing={
              <AppleSwitch
                checked={openCodingAppOnLaunch}
                onChange={setOpenCodingAppOnLaunch}
                ariaLabel="Open Orchestrator App on Launch"
              />
            }
          />

          <div className="apple-list-row apple-list-row--stack">
            <span className="text-[14px] font-medium text-[var(--label)]">
              Participating Coding Apps for Subagents
            </span>
            <div className="flex flex-wrap gap-2 pt-1">
              {APP_CHOICES.map((app) => {
                const active = enabledApps.includes(app.id);
                return (
                  <button
                    key={app.id}
                    type="button"
                    onClick={() => toggleApp(app.id)}
                    className={`apple-btn ${active ? "apple-btn--tinted" : "apple-btn--neutral"}`}
                  >
                    <span>{app.label}</span>
                    <span className="font-mono text-[11px] opacity-75">· {appStatusLabel(app.id)}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <AppleRow
            label="Auto-Launch Headless Orchestrator CLI"
            subtitle="Start an autonomous CLI loop immediately without opening GUI manually"
            trailing={
              <AppleSwitch
                checked={autoLaunchOrchCli}
                onChange={setAutoLaunchOrchCli}
                ariaLabel="Auto-Launch Headless Orchestrator CLI"
              />
            }
          />

          {autoLaunchOrchCli && (
            <>
              <AppleRow
                label="CLI Adapter"
                trailing={
                  <select
                    value={orchCliAdapter}
                    onChange={(e) => setOrchCliAdapter(e.target.value as CliAdapterId)}
                    className="apple-select w-52"
                  >
                    <option value="agy">Antigravity CLI (agy)</option>
                    <option value="kiro-cli">Kiro Crew CLI (kiro-cli)</option>
                    <option value="codex">Codex CLI (codex)</option>
                    <option value="claude">Claude Code CLI (claude)</option>
                    <option value="gemini">Gemini CLI</option>
                    <option value="cursor-agent">Cursor Agent</option>
                    <option value="opencode">OpenCode</option>
                    <option value="custom">Custom Command</option>
                  </select>
                }
              />
              {orchCliAdapter === "custom" ? (
                <AppleRow
                  label="Custom Command"
                  trailing={
                    <input
                      type="text"
                      placeholder="my-cli -p {{prompt}}"
                      value={orchCustomCmd}
                      onChange={(e) => setOrchCustomCmd(e.target.value)}
                      className="apple-field w-64 font-mono text-[12px]"
                    />
                  }
                />
              ) : (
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
              )}
            </>
          )}
        </AppleSection>

        {/* Section 3: Local Merge & Resource Guardrails */}
        <AppleSection
          title="Local Merge & Resources"
          footer="Subagents work inside isolated git worktrees. Verified branches merge locally into your main branch."
        >
          <AppleRow
            label="Auto-Merge Verified Branches Locally"
            subtitle="Allow Orchestrator to merge passing branches automatically, or review manually in UI"
            trailing={
              <AppleSwitch
                checked={pipeline.autoMerge}
                onChange={(v) => setPipeline((prev) => ({ ...prev, autoMerge: v }))}
                ariaLabel="Auto-Merge Verified Branches Locally"
              />
            }
          />
          <AppleRow
            label="Max Concurrent Subagents"
            trailing={
              <select
                value={String(maxSubagents)}
                onChange={(e) => setMaxSubagents(e.target.value === "auto" ? "auto" : Number(e.target.value))}
                className="apple-select w-40"
              >
                <option value="auto">Auto (CPU & RAM)</option>
                <option value="1">1 subagent</option>
                <option value="2">2 parallel</option>
                <option value="3">3 parallel</option>
                <option value="4">4 parallel</option>
                <option value="6">6 parallel</option>
                <option value="8">8 parallel</option>
              </select>
            }
          />
          <AppleRow
            label="Reserve RAM Floor (MB)"
            subtitle="Minimum free RAM kept untouched by local subagents"
            trailing={
              <input
                type="number"
                min={512}
                step={256}
                value={reserveRamMb}
                onChange={(e) => setReserveRamMb(Math.max(512, Number(e.target.value) || 1536))}
                className="apple-field w-32 text-right font-mono text-[12px]"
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
      </main>

      <AppleSheet
        open={newRepoSheetOpen}
        onClose={() => setNewRepoSheetOpen(false)}
        title="New GitHub Repository"
        subtitle="Creates a remote repository with gh CLI and clones it locally on start"
      >
        <div className="space-y-4">
          <AppleSection>
            <AppleRow
              label="Repository Name"
              trailing={
                <input
                  type="text"
                  placeholder="my-offline-swarm-app"
                  value={newRepoName}
                  onChange={(e) => setNewRepoName(e.target.value)}
                  className="apple-field w-56"
                />
              }
            />
            <AppleRow
              label="Private Repository"
              trailing={
                <AppleSwitch checked={newRepoPrivate} onChange={setNewRepoPrivate} ariaLabel="Private Repository" />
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
              {creatingRepo ? "Creating..." : "Create"}
            </button>
          </div>
        </div>
      </AppleSheet>
    </div>
  );
}
