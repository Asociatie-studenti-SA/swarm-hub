import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { normalizePaths } from "./paths.js";

const execFileAsync = promisify(execFile);

const SAFE_BRANCH_RE = /^[a-zA-Z0-9._/-]+$/;
const SAFE_NAME_RE = /^[a-zA-Z0-9._-]+$/;

/**
 * Atomic, explicit, shell-free Git helper using `execFile('git', args)`.
 */
export class LocalGitWorktreeHelper {
  public readonly repoPath: string;
  public readonly worktreeBaseDir: string;

  constructor(repoPath: string, worktreeBaseDir: string) {
    this.repoPath = path.resolve(repoPath);
    this.worktreeBaseDir = path.resolve(worktreeBaseDir);
  }

  private async git(args: string[], cwd = this.repoPath): Promise<string> {
    const { stdout } = await execFileAsync("git", args, {
      cwd,
      windowsHide: true,
      maxBuffer: 8 * 1024 * 1024
    });
    return stdout.trim();
  }

  private async resolveBaseRef(preferred?: string): Promise<string> {
    const candidates = [preferred, "HEAD", "main", "master", "origin/main"].filter(
      (c): c is string => Boolean(c && c.trim())
    );
    for (const ref of candidates) {
      if (ref === "HEAD") {
        try {
          const branch = await this.git(["rev-parse", "--abbrev-ref", "HEAD"]);
          if (branch && branch !== "HEAD") {
            await this.git(["rev-parse", "--verify", branch]);
            return branch;
          }
          await this.git(["rev-parse", "--verify", "HEAD"]);
          return "HEAD";
        } catch {
          continue;
        }
      }
      try {
        await this.git(["rev-parse", "--verify", ref]);
        return ref;
      } catch {
        continue;
      }
    }
    return "HEAD";
  }

  private ensureWorktreeExcluded(): void {
    const gitDir = path.join(this.repoPath, ".git");
    if (!fs.existsSync(gitDir)) return;
    try {
      const stat = fs.statSync(gitDir);
      if (!stat.isDirectory()) return;
      const infoDir = path.join(gitDir, "info");
      fs.mkdirSync(infoDir, { recursive: true });
      const excludePath = path.join(infoDir, "exclude");
      const current = fs.existsSync(excludePath) ? fs.readFileSync(excludePath, "utf8") : "";
      const marker = ".swarmhub-worktrees/";
      if (!current.split(/\r?\n/).some((line) => line.trim() === marker || line.trim() === ".swarmhub-worktrees")) {
        const prefix = current.length > 0 && !current.endsWith("\n") ? "\n" : "";
        fs.appendFileSync(excludePath, `${prefix}${marker}\n`, "utf8");
      }
    } catch {
      // ignore non-critical exclude failure
    }
  }

  /**
   * Ensures `this.repoPath` is a valid Git repository with at least one commit
   * so isolated worktrees can branch cleanly offline. Optionally clones a
   * GitHub repository first if `repoUrl` is supplied and the folder is empty.
   */
  public async ensureLocalGitRepo(opts: { autoInit?: boolean; repoUrl?: string } = {}): Promise<{
    initialized: boolean;
    cloned: boolean;
    baseBranch: string;
    headSha: string;
    remoteUrl: string;
  }> {
    const autoInit = opts.autoInit !== false;
    const repoUrl = opts.repoUrl?.trim() || "";
    let initialized = false;
    let cloned = false;

    fs.mkdirSync(path.dirname(this.repoPath), { recursive: true });
    const hasGit = fs.existsSync(path.join(this.repoPath, ".git"));

    if (!hasGit && repoUrl) {
      const folderExists = fs.existsSync(this.repoPath);
      const entries = folderExists ? fs.readdirSync(this.repoPath) : [];
      if (!folderExists || entries.length === 0) {
        fs.mkdirSync(this.repoPath, { recursive: true });
        await execFileAsync("git", ["clone", repoUrl, this.repoPath], {
          cwd: path.dirname(this.repoPath),
          windowsHide: true,
          maxBuffer: 8 * 1024 * 1024
        });
        cloned = true;
      }
    }

    fs.mkdirSync(this.repoPath, { recursive: true });
    let isGitRepo = false;
    try {
      const inside = await this.git(["rev-parse", "--is-inside-work-tree"]);
      isGitRepo = inside === "true";
    } catch {
      isGitRepo = false;
    }

    if (!isGitRepo) {
      if (!autoInit) {
        throw new Error(`Directory '${this.repoPath}' is not a Git repository and auto-init is disabled.`);
      }
      try {
        await this.git(["init", "-b", "main"]);
      } catch {
        await this.git(["init"]);
        await this.git(["checkout", "-B", "main"]).catch(() => {});
      }
      initialized = true;
    }

    if (repoUrl) {
      try {
        await this.git(["remote", "get-url", "origin"]);
      } catch {
        await this.git(["remote", "add", "origin", repoUrl]).catch(() => {});
      }
    }

    this.ensureWorktreeExcluded();

    // Guarantee local identity only when neither global nor local git config has one
    let hasName = false;
    let hasEmail = false;
    try {
      hasName = Boolean(await this.git(["config", "user.name"]));
    } catch {
      hasName = false;
    }
    try {
      hasEmail = Boolean(await this.git(["config", "user.email"]));
    } catch {
      hasEmail = false;
    }
    if (!hasName) {
      await this.git(["config", "user.name", "SwarmHub Local"]);
    }
    if (!hasEmail) {
      await this.git(["config", "user.email", "local@swarmhub.dev"]);
    }

    // Check if repo has at least one commit; create initial commit if unborn HEAD
    let hasCommit = false;
    try {
      await this.git(["rev-parse", "--verify", "HEAD"]);
      hasCommit = true;
    } catch {
      hasCommit = false;
    }

    if (!hasCommit) {
      await this.git(["add", "-A"]);
      const staged = await this.git(["diff", "--cached", "--name-only"]);
      if (staged.length > 0) {
        await this.git(["commit", "-m", "chore: initial commit before SwarmHub offline session"]);
      } else {
        await this.git(["commit", "--allow-empty", "-m", "chore: initial commit before SwarmHub offline session"]);
      }
      initialized = true;
    }

    let baseBranch = "main";
    try {
      const abbrev = await this.git(["rev-parse", "--abbrev-ref", "HEAD"]);
      if (abbrev && abbrev !== "HEAD") baseBranch = abbrev;
    } catch {
      baseBranch = "main";
    }
    const headSha = await this.git(["rev-parse", "HEAD"]);
    let remoteUrl = repoUrl;
    try {
      remoteUrl = await this.git(["remote", "get-url", "origin"]);
    } catch {
      // offline/no origin
    }

    return {
      initialized,
      cloned,
      baseBranch,
      headSha,
      remoteUrl
    };
  }

  public async createTaskWorktree(params: {
    task_id: string;
    branch_name: string;
    base_ref?: string;
  }): Promise<{ ok: true; worktree_path: string; branch_name: string; base_commit_sha: string }> {
    if (!SAFE_BRANCH_RE.test(params.branch_name) || params.branch_name.includes("..")) {
      throw new Error(`Invalid branch_name '${params.branch_name}'.`);
    }
    const safeDir = params.task_id.replace(/[^a-zA-Z0-9._-]/g, "-");
    if (!SAFE_NAME_RE.test(safeDir)) {
      throw new Error(`Invalid task_id '${params.task_id}'.`);
    }

    this.ensureWorktreeExcluded();
    fs.mkdirSync(this.worktreeBaseDir, { recursive: true });
    let targetDir = path.join(this.worktreeBaseDir, safeDir);
    if (fs.existsSync(targetDir)) {
      targetDir = path.join(this.worktreeBaseDir, `${safeDir}-${Date.now().toString(36)}`);
    }

    try {
      await this.git(["worktree", "prune"]);
    } catch {
      // ignore
    }

    try {
      await this.git(["fetch", "origin", "--prune"]);
    } catch {
      // Allow local-only / offline repos without origin
    }

    const resolvedBase = await this.resolveBaseRef(params.base_ref);
    const baseSha = await this.git(["rev-parse", resolvedBase]);

    let branchName = params.branch_name;
    try {
      await this.git(["rev-parse", "--verify", `refs/heads/${branchName}`]);
      branchName = `${params.branch_name}-${Date.now().toString(36)}`;
    } catch {
      // Branch does not exist yet — good
    }

    await this.git(["worktree", "add", "-b", branchName, targetDir, baseSha]);

    return {
      ok: true,
      worktree_path: targetDir,
      branch_name: branchName,
      base_commit_sha: baseSha
    };
  }

  public async removeTaskWorktree(task_id: string, worktreePathOverride?: string): Promise<{ ok: true; removed_path: string }> {
    const safeDir = task_id.replace(/[^a-zA-Z0-9._-]/g, "-");
    const targetDir = worktreePathOverride ? path.resolve(worktreePathOverride) : path.join(this.worktreeBaseDir, safeDir);
    try {
      await this.git(["worktree", "remove", "--force", targetDir]);
    } catch {
      if (fs.existsSync(targetDir)) {
        fs.rmSync(targetDir, { recursive: true, force: true });
      }
      await this.git(["worktree", "prune"]).catch(() => {});
    }
    return { ok: true, removed_path: targetDir };
  }

  public async deleteLocalBranch(branchName: string): Promise<void> {
    if (!SAFE_BRANCH_RE.test(branchName) || branchName.includes("..")) return;
    await this.git(["branch", "-D", branchName]).catch(() => {});
  }

  public async discardTaskWorktree(params: {
    task_id: string;
    worktree_path?: string;
    branch_name?: string;
  }): Promise<{ ok: true; removed_path: string }> {
    const res = await this.removeTaskWorktree(params.task_id, params.worktree_path);
    if (params.branch_name) {
      await this.deleteLocalBranch(params.branch_name);
    }
    return res;
  }

  public async listWorktrees(): Promise<{ ok: true; worktrees: Array<{ path: string; head: string; branch: string }> }> {
    const raw = await this.git(["worktree", "list", "--porcelain"]);
    const entries: Array<{ path: string; head: string; branch: string }> = [];
    let current: { path: string; head: string; branch: string } | null = null;

    for (const line of raw.split(/\r?\n/)) {
      if (line.startsWith("worktree ")) {
        if (current) entries.push(current);
        current = { path: line.slice("worktree ".length).trim(), head: "", branch: "" };
      } else if (current && line.startsWith("HEAD ")) {
        current.head = line.slice("HEAD ".length).trim();
      } else if (current && line.startsWith("branch ")) {
        current.branch = line.slice("branch ".length).trim().replace(/^refs\/heads\//, "");
      }
    }
    if (current) entries.push(current);
    return { ok: true, worktrees: entries };
  }

  public async inspectWorktreeDiff(worktreePath: string, baseRef?: string): Promise<{
    branch: string;
    base_commit_sha: string;
    changed_files: string[];
  }> {
    const cwd = path.resolve(worktreePath);
    if (!fs.existsSync(cwd)) {
      return { branch: "", base_commit_sha: "", changed_files: [] };
    }
    const branch = await this.git(["rev-parse", "--abbrev-ref", "HEAD"], cwd);
    const resolvedBase = await this.resolveBaseRef(baseRef);
    const baseSha = await this.git(["merge-base", resolvedBase, "HEAD"], cwd);
    const diffOut = await this.git(["diff", "--name-only", `${baseSha}...HEAD`], cwd);
    const statusOut = await this.git(["status", "--porcelain"], cwd);

    const files: string[] = [];
    for (const line of diffOut.split(/\r?\n/)) {
      if (line.trim()) files.push(line.trim());
    }
    for (const line of statusOut.split(/\r?\n/)) {
      if (line.length > 3) files.push(line.slice(3).trim());
    }
    return {
      branch,
      base_commit_sha: baseSha,
      changed_files: normalizePaths(files)
    };
  }

  public async getWorktreeDetailedDiff(worktreePath: string, baseRef?: string): Promise<{
    branch: string;
    base_commit_sha: string;
    changed_files: string[];
    stat: string;
    diff_preview: string;
  }> {
    const cwd = path.resolve(worktreePath);
    const summary = await this.inspectWorktreeDiff(cwd, baseRef);
    if (!summary.base_commit_sha) {
      return { ...summary, stat: "", diff_preview: "" };
    }
    const stat = await this.git(["diff", "--stat", `${summary.base_commit_sha}...HEAD`], cwd).catch(() => "");
    let diffPreview = await this.git(["diff", `${summary.base_commit_sha}...HEAD`], cwd).catch(() => "");
    const statusOut = await this.git(["status", "--porcelain"], cwd).catch(() => "");
    if (statusOut) {
      const workingDiff = await this.git(["diff", "HEAD"], cwd).catch(() => "");
      if (workingDiff) {
        diffPreview = `${diffPreview}\n${workingDiff}`.trim();
      }
    }
    const maxBytes = 64 * 1024;
    if (diffPreview.length > maxBytes) {
      diffPreview = `${diffPreview.slice(0, maxBytes)}\n\n...(diff truncated at 64 KB)`;
    }
    return {
      ...summary,
      stat,
      diff_preview: diffPreview
    };
  }

  /**
   * Atomically merges a worktree branch into `target_branch` (default current base branch)
   * on the local repository. Aborts cleanly if merge conflicts occur.
   */
  public async mergeLocalBranch(params: {
    branch_name: string;
    target_branch?: string;
    method?: "squash" | "merge";
    commit_message?: string;
    worktree_path?: string;
  }): Promise<{
    ok: boolean;
    head_sha?: string;
    target_branch?: string;
    changed_files?: string[];
    conflicts?: string[];
    error?: string;
  }> {
    if (!SAFE_BRANCH_RE.test(params.branch_name) || params.branch_name.includes("..")) {
      return { ok: false, error: `Invalid branch_name '${params.branch_name}'.` };
    }

    // Auto-commit uncommitted work inside the worktree if worktree_path is supplied
    if (params.worktree_path && fs.existsSync(params.worktree_path)) {
      try {
        const wtStatus = await this.git(["status", "--porcelain"], params.worktree_path);
        if (wtStatus.trim().length > 0) {
          await this.git(["add", "-A"], params.worktree_path);
          await this.git(
            ["commit", "-m", params.commit_message || `chore: finalize changes on ${params.branch_name}`],
            params.worktree_path
          ).catch(() => {});
        }
      } catch {
        // continue with existing commits on branch
      }
    }

    // Ensure main workspace has no conflicting uncommitted changes
    const dirtyLines = (await this.git(["status", "--porcelain"]))
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !l.includes(".swarmhub-worktrees"));
    if (dirtyLines.length > 0) {
      return {
        ok: false,
        error: `Local main working tree has uncommitted changes (${dirtyLines.slice(0, 5).join(", ")}). Commit or stash them before merging.`
      };
    }

    const targetBranch = params.target_branch || (await this.resolveBaseRef());
    if (targetBranch && targetBranch !== "HEAD") {
      await this.git(["checkout", targetBranch]);
    }
    const beforeSha = await this.git(["rev-parse", "HEAD"]);
    const method = params.method || "squash";
    const commitMsg = params.commit_message || `swarm: merge ${params.branch_name} into ${targetBranch}`;

    try {
      if (method === "squash") {
        await this.git(["merge", "--squash", params.branch_name]);
        const staged = await this.git(["diff", "--cached", "--name-only"]);
        if (staged.trim().length > 0) {
          await this.git(["commit", "-m", commitMsg]);
        }
      } else {
        await this.git(["merge", "--no-ff", "-m", commitMsg, params.branch_name]);
      }
    } catch (err) {
      let conflicts: string[] = [];
      try {
        const u = await this.git(["diff", "--name-only", "--diff-filter=U"]);
        conflicts = u.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      } catch {
        conflicts = [];
      }
      await this.git(["merge", "--abort"]).catch(async () => {
        await this.git(["reset", "--merge"]).catch(() => {});
      });
      return {
        ok: false,
        conflicts,
        error:
          conflicts.length > 0
            ? `Merge conflict in ${conflicts.join(", ")} (merge aborted cleanly).`
            : err instanceof Error
              ? err.message
              : String(err)
      };
    }

    const headSha = await this.git(["rev-parse", "HEAD"]);
    let changedFiles: string[] = [];
    if (beforeSha !== headSha) {
      const changedOut = await this.git(["diff", "--name-only", `${beforeSha}..${headSha}`]).catch(() => "");
      changedFiles = normalizePaths(changedOut.split(/\r?\n/).map((s) => s.trim()).filter(Boolean));
    }

    return {
      ok: true,
      head_sha: headSha,
      target_branch: targetBranch,
      changed_files: changedFiles
    };
  }

  public async pushToRemote(remote = "origin", branch?: string): Promise<{ ok: boolean; branch: string; output: string }> {
    const resolvedBranch = branch || (await this.resolveBaseRef());
    const output = await this.git(["push", "-u", remote, resolvedBranch]);
    return { ok: true, branch: resolvedBranch, output };
  }
}
