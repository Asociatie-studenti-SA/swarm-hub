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
  private readonly repoPath: string;
  private readonly worktreeBaseDir: string;

  constructor(repoPath: string, worktreeBaseDir: string) {
    this.repoPath = path.resolve(repoPath);
    this.worktreeBaseDir = path.resolve(worktreeBaseDir);
  }

  private async git(args: string[], cwd = this.repoPath): Promise<string> {
    const { stdout } = await execFileAsync("git", args, {
      cwd,
      windowsHide: true,
      maxBuffer: 4 * 1024 * 1024
    });
    return stdout.trim();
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

    fs.mkdirSync(this.worktreeBaseDir, { recursive: true });
    const targetDir = path.join(this.worktreeBaseDir, safeDir);
    const baseRef = params.base_ref || "origin/main";

    try {
      await this.git(["fetch", "origin", "--prune"]);
    } catch {
      // Allow local-only repos without origin
    }

    let resolvedBase = baseRef;
    try {
      await this.git(["rev-parse", "--verify", resolvedBase]);
    } catch {
      resolvedBase = "main";
    }

    const baseSha = await this.git(["rev-parse", resolvedBase]);
    await this.git(["worktree", "add", "-b", params.branch_name, targetDir, resolvedBase]);

    return {
      ok: true,
      worktree_path: targetDir,
      branch_name: params.branch_name,
      base_commit_sha: baseSha
    };
  }

  public async removeTaskWorktree(task_id: string): Promise<{ ok: true; removed_path: string }> {
    const safeDir = task_id.replace(/[^a-zA-Z0-9._-]/g, "-");
    const targetDir = path.join(this.worktreeBaseDir, safeDir);
    await this.git(["worktree", "remove", "--force", targetDir]);
    return { ok: true, removed_path: targetDir };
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

  public async inspectWorktreeDiff(worktreePath: string, baseRef = "origin/main"): Promise<{
    branch: string;
    base_commit_sha: string;
    changed_files: string[];
  }> {
    const cwd = path.resolve(worktreePath);
    const branch = await this.git(["rev-parse", "--abbrev-ref", "HEAD"], cwd);
    let resolvedBase = baseRef;
    try {
      await this.git(["rev-parse", "--verify", resolvedBase], cwd);
    } catch {
      resolvedBase = "main";
    }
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
}
