import { execFile } from "node:child_process";
import crypto from "node:crypto";
import { promisify } from "node:util";
import { parseGitHubRemoteUrl } from "./autoconfig.js";
import { normalizePaths } from "./paths.js";
import type { SwarmEngine } from "./swarm.js";

const execFileAsync = promisify(execFile);

export interface GitHubConfig {
  token: string;
  owner: string;
  repo: string;
  defaultBranch: string;
  webhookSecret?: string;
  pollIntervalSeconds?: number;
}

export interface GitHubApiAdapter {
  createPullRequest(params: {
    head: string;
    base: string;
    title: string;
    body: string;
  }): Promise<{ number: number; html_url: string; head_sha: string }>;
  mergePullRequest(params: {
    pull_number: number;
    merge_method: "squash" | "merge";
  }): Promise<{ merged: boolean; sha: string; message: string }>;
  getLatestMainSha(): Promise<{ sha: string; message: string }>;
  listPullRequestFiles(pull_number: number): Promise<string[]>;
}

export class OctokitGitHubAdapter implements GitHubApiAdapter {
  private octokitPromise: Promise<import("@octokit/rest").Octokit> | null = null;
  private readonly token: string;
  private readonly owner: string;
  private readonly repo: string;
  private readonly defaultBranch: string;

  constructor(cfg: { token: string; owner: string; repo: string; defaultBranch: string }) {
    this.token = cfg.token;
    this.owner = cfg.owner;
    this.repo = cfg.repo;
    this.defaultBranch = cfg.defaultBranch;
  }

  private async getOctokit(): Promise<import("@octokit/rest").Octokit> {
    if (!this.octokitPromise) {
      this.octokitPromise = import("@octokit/rest").then(({ Octokit }) => new Octokit({ auth: this.token }));
    }
    return this.octokitPromise;
  }

  public async createPullRequest(params: { head: string; base: string; title: string; body: string }) {
    const octokit = await this.getOctokit();
    const res = await octokit.pulls.create({
      owner: this.owner,
      repo: this.repo,
      head: params.head,
      base: params.base || this.defaultBranch,
      title: params.title,
      body: params.body
    });
    return {
      number: res.data.number,
      html_url: res.data.html_url,
      head_sha: res.data.head.sha
    };
  }

  public async mergePullRequest(params: { pull_number: number; merge_method: "squash" | "merge" }) {
    const octokit = await this.getOctokit();
    const res = await octokit.pulls.merge({
      owner: this.owner,
      repo: this.repo,
      pull_number: params.pull_number,
      merge_method: params.merge_method
    });
    return {
      merged: res.data.merged,
      sha: res.data.sha,
      message: res.data.message
    };
  }

  public async getLatestMainSha() {
    const octokit = await this.getOctokit();
    const res = await octokit.repos.getCommit({
      owner: this.owner,
      repo: this.repo,
      ref: this.defaultBranch
    });
    return {
      sha: res.data.sha,
      message: (res.data.commit.message || "").split("\n")[0] || "Update on main"
    };
  }

  public async listPullRequestFiles(pull_number: number): Promise<string[]> {
    const octokit = await this.getOctokit();
    const res = await octokit.pulls.listFiles({
      owner: this.owner,
      repo: this.repo,
      pull_number,
      per_page: 100
    });
    return normalizePaths(res.data.map((f) => f.filename));
  }
}

export function verifyGitHubWebhookSignature(
  rawBody: Buffer,
  signatureHeader: string | undefined,
  secret: string
): boolean {
  if (!secret) return true;
  if (!signatureHeader || !signatureHeader.startsWith("sha256=")) return false;
  const expected = `sha256=${crypto.createHmac("sha256", secret).update(rawBody).digest("hex")}`;
  const a = Buffer.from(signatureHeader, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * Resolves a GitHub token from explicit value, env, or `gh auth token`.
 */
export async function resolveGitHubToken(explicitToken?: string): Promise<string> {
  if (explicitToken && explicitToken.trim()) return explicitToken.trim();
  if (process.env.GITHUB_TOKEN?.trim()) return process.env.GITHUB_TOKEN.trim();
  try {
    const { stdout } = await execFileAsync("gh", ["auth", "token"], {
      windowsHide: true,
      timeout: 3000
    });
    return stdout.trim();
  } catch {
    return "";
  }
}

export async function listUserGitHubRepos(limit = 40): Promise<
  Array<{ nameWithOwner: string; url: string; description: string; isPrivate: boolean; updatedAt: string }>
> {
  try {
    const { stdout } = await execFileAsync(
      "gh",
      ["repo", "list", "--limit", String(limit), "--json", "nameWithOwner,url,description,isPrivate,updatedAt"],
      { windowsHide: true, timeout: 8000 }
    );
    const parsed = JSON.parse(stdout) as Array<{
      nameWithOwner: string;
      url: string;
      description?: string;
      isPrivate?: boolean;
      updatedAt?: string;
    }>;
    return parsed.map((r) => ({
      nameWithOwner: r.nameWithOwner,
      url: r.url,
      description: r.description || "",
      isPrivate: Boolean(r.isPrivate),
      updatedAt: r.updatedAt || ""
    }));
  } catch {
    return [];
  }
}

export async function createGitHubRepo(opts: {
  name: string;
  description?: string;
  isPrivate?: boolean;
}): Promise<{ url: string; nameWithOwner: string }> {
  const args = ["repo", "create", opts.name, opts.isPrivate ? "--private" : "--public", "--add-readme"];
  if (opts.description?.trim()) {
    args.push("--description", opts.description.trim());
  }
  const { stdout } = await execFileAsync("gh", args, { windowsHide: true, timeout: 15000 });
  const url = stdout.trim().split(/\r?\n/).find((l) => l.startsWith("http")) || stdout.trim();
  const parsed = parseGitHubRemoteUrl(url);
  return {
    url,
    nameWithOwner: parsed ? `${parsed.owner}/${parsed.repo}` : opts.name
  };
}

export async function fetchGitHubReadme(repoUrlOrSlug: string): Promise<string> {
  const parsed = parseGitHubRemoteUrl(repoUrlOrSlug);
  const slug = parsed ? `${parsed.owner}/${parsed.repo}` : repoUrlOrSlug.trim();
  if (!slug || !slug.includes("/")) return "";
  try {
    const { stdout } = await execFileAsync(
      "gh",
      ["api", `repos/${slug}/readme`, "-q", ".content"],
      { windowsHide: true, timeout: 6000 }
    );
    const b64 = stdout.replace(/\s+/g, "");
    if (!b64) return "";
    return Buffer.from(b64, "base64").toString("utf8");
  } catch {
    return "";
  }
}

export async function checkGitHubCollaboratorPushAccess(repoUrlOrSlug: string, username: string): Promise<boolean> {
  const parsed = parseGitHubRemoteUrl(repoUrlOrSlug);
  const slug = parsed ? `${parsed.owner}/${parsed.repo}` : repoUrlOrSlug.trim();
  const cleanUser = username.trim();
  if (!slug || !cleanUser || !/^[a-zA-Z0-9-]+$/.test(cleanUser)) return false;
  try {
    const { stdout } = await execFileAsync(
      "gh",
      ["api", `repos/${slug}/collaborators/${cleanUser}/permission`, "-q", ".permission"],
      { windowsHide: true, timeout: 5000 }
    );
    const perm = stdout.trim().toLowerCase();
    return perm === "admin" || perm === "maintain" || perm === "write";
  } catch {
    return false;
  }
}

export interface PullRequestSummary {
  number: number;
  title: string;
  url: string;
  headRefName: string;
  headRefOid: string;
  state: string;
  author: string;
  files: string[];
}

export async function listOpenPullRequests(repoUrlOrSlug: string): Promise<PullRequestSummary[]> {
  const parsed = parseGitHubRemoteUrl(repoUrlOrSlug);
  const slug = parsed ? `${parsed.owner}/${parsed.repo}` : repoUrlOrSlug.trim();
  if (!slug) return [];
  try {
    const { stdout } = await execFileAsync(
      "gh",
      [
        "pr",
        "list",
        "--repo",
        slug,
        "--state",
        "open",
        "--limit",
        "25",
        "--json",
        "number,title,url,headRefName,headRefOid,state,author,files"
      ],
      { windowsHide: true, timeout: 8000 }
    );
    const rows = JSON.parse(stdout) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      number: Number(r.number),
      title: String(r.title || ""),
      url: String(r.url || ""),
      headRefName: String(r.headRefName || ""),
      headRefOid: String(r.headRefOid || ""),
      state: String(r.state || "OPEN"),
      author: String((r.author as { login?: string } | undefined)?.login || ""),
      files: Array.isArray(r.files) ? (r.files as Array<{ path?: string }>).map((f) => String(f.path || "")) : []
    }));
  } catch {
    return [];
  }
}

export class GitHubService {
  private readonly adapter: GitHubApiAdapter | null;
  private readonly cfg: GitHubConfig;
  private pollTimer: NodeJS.Timeout | null = null;

  constructor(cfg: GitHubConfig, customAdapter?: GitHubApiAdapter) {
    this.cfg = cfg;
    if (customAdapter) {
      this.adapter = customAdapter;
    } else if (cfg.token && cfg.owner && cfg.repo) {
      this.adapter = new OctokitGitHubAdapter({
        token: cfg.token,
        owner: cfg.owner,
        repo: cfg.repo,
        defaultBranch: cfg.defaultBranch
      });
    } else {
      this.adapter = null;
    }
  }

  public isConfigured(): boolean {
    return this.adapter !== null;
  }

  public async createPr(
    swarm: SwarmEngine,
    input: {
      agent_id: string;
      task_id: string;
      head_branch: string;
      base_branch: string;
      title: string;
      body: string;
      changed_files: string[];
      base_commit_sha?: string;
    }
  ) {
    const contest = swarm.getContestState();
    const task = swarm.getTask(input.task_id);
    const baseSha = input.base_commit_sha || task?.base_commit_sha || contest.latest_main_sha;

    const validation = swarm.validateChanges({
      agent_id: input.agent_id,
      task_id: input.task_id,
      changed_files: input.changed_files,
      base_commit_sha: baseSha
    });

    if (!validation.valid) {
      return {
        ok: false,
        code: "VALIDATION_FAILED",
        error: "PR creation blocked by validate_changes guardrail.",
        issues: validation.issues
      };
    }

    if (!this.adapter) {
      return {
        ok: false,
        code: "GITHUB_NOT_CONFIGURED",
        error:
          "GitHub token/owner/repo are not configured on the hub. Authenticate with `gh auth login` or open the PR locally with `gh pr create`."
      };
    }

    const pr = await this.adapter.createPullRequest({
      head: input.head_branch,
      base: input.base_branch || this.cfg.defaultBranch,
      title: input.title,
      body: `${input.body}\n\n---\nTask: \`${input.task_id}\` | Agent: \`${input.agent_id}\``
    });

    swarm.attachPrToTask(input.task_id, pr.number, pr.html_url, input.head_branch);

    return {
      ok: true,
      task_id: input.task_id,
      pr_number: pr.number,
      pr_url: pr.html_url
    };
  }

  public async mergePr(
    swarm: SwarmEngine,
    input: {
      agent_id: string;
      pr_number: number;
      task_id: string;
      merge_method?: "squash" | "merge";
      override_freeze?: boolean;
    }
  ) {
    const contest = swarm.getContestState();
    const agent = swarm.getAgent(input.agent_id);
    const isOrch = agent?.role === "orchestrator" || input.agent_id.startsWith("orchestrator");

    if (contest.is_frozen && !(input.override_freeze && isOrch)) {
      return {
        ok: false,
        code: "MERGE_FROZEN",
        error: "Merge freeze is ACTIVE. PR merges are blocked unless orchestrator sets override_freeze=true."
      };
    }

    const task = swarm.getTask(input.task_id);
    if (task && task.status === "KILLED") {
      return {
        ok: false,
        code: "TASK_KILLED",
        error: `Task '${input.task_id}' was KILLED (${task.kill_reason || "removed"}).`
      };
    }

    if (!this.adapter) {
      return {
        ok: false,
        code: "GITHUB_NOT_CONFIGURED",
        error: "GitHub token/owner/repo are not configured on the hub."
      };
    }

    let changedPaths: string[] = task?.scope_paths ?? [];
    try {
      changedPaths = await this.adapter.listPullRequestFiles(input.pr_number);
    } catch {
      // Fallback to task scope_paths
    }

    const merged = await this.adapter.mergePullRequest({
      pull_number: input.pr_number,
      merge_method: input.merge_method ?? "squash"
    });

    if (!merged.merged) {
      return {
        ok: false,
        code: "GITHUB_MERGE_FAILED",
        error: `GitHub declined merge for PR #${input.pr_number}: ${merged.message}`
      };
    }

    return swarm.markTaskMerged({
      agent_id: input.agent_id,
      task_id: input.task_id,
      pr_number: input.pr_number,
      merged_sha: merged.sha,
      changed_paths: changedPaths
    });
  }

  public handleWebhookEvent(
    swarm: SwarmEngine,
    eventName: string,
    payload: Record<string, unknown>
  ): { handled: boolean; action?: string } {
    if (eventName === "push") {
      const ref = String(payload.ref || "");
      if (ref === `refs/heads/${this.cfg.defaultBranch}`) {
        const afterSha = String(payload.after || "");
        const commits = Array.isArray(payload.commits) ? (payload.commits as Array<Record<string, unknown>>) : [];
        const paths: string[] = [];
        for (const c of commits) {
          for (const key of ["added", "modified", "removed"] as const) {
            const arr = c[key];
            if (Array.isArray(arr)) {
              for (const p of arr) paths.push(String(p));
            }
          }
        }
        const headCommit = payload.head_commit as Record<string, unknown> | undefined;
        const summary = headCommit?.message
          ? String(headCommit.message).split("\n")[0]
          : `Push to ${this.cfg.defaultBranch}`;

        if (afterSha && afterSha !== "0000000000000000000000000000000000000000") {
          swarm.syncMainState({
            agent_id: "github-webhook",
            latest_main_sha: afterSha,
            summary_of_changes: summary,
            changed_paths: paths
          });
          return { handled: true, action: "main_synced" };
        }
      }
    }
    return { handled: false };
  }

  public startPolling(swarm: SwarmEngine): void {
    if (!this.adapter || this.pollTimer) return;
    const intervalMs = Math.max(10, this.cfg.pollIntervalSeconds ?? 30) * 1000;
    this.pollTimer = setInterval(async () => {
      try {
        const latest = await this.adapter!.getLatestMainSha();
        const prev = swarm.getContestState().latest_main_sha;
        if (latest.sha && latest.sha !== prev) {
          swarm.syncMainState({
            agent_id: "github-poller",
            latest_main_sha: latest.sha,
            summary_of_changes: latest.message,
            changed_paths: []
          });
        }
      } catch {
        // Ignore transient network errors
      }
    }, intervalMs);
    this.pollTimer.unref();
  }

  public stopPolling(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }
}
