import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, describe, expect, it } from "vitest";
import { SwarmDatabase } from "../src/db.js";
import { LocalGitWorktreeHelper } from "../src/git-local.js";
import { createDefaultPipeline } from "../src/pipeline.js";
import { startHubServer } from "../src/server.js";
import { SwarmEngine } from "../src/swarm.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore cleanup failures on Windows locks
    }
  }
});

function parseToolText(res: { content?: Array<{ type: string; text?: string }> }): Record<string, unknown> {
  const text = res.content?.[0]?.text || "{}";
  return JSON.parse(text) as Record<string, unknown>;
}

describe("Offline Mode: Local Git Auto-Init, Priority x Difficulty, LocalSubagentPool & MCP Merge", () => {
  it("initializes non-git folder cleanly, excludes .swarmhub-worktrees, and merges parallel branches locally with conflict abort protection", async () => {
    const repoDir = makeTempDir("swarmhub-offline-git-");
    fs.writeFileSync(path.join(repoDir, "README.md"), "# Local Offline App\n", "utf8");
    fs.writeFileSync(path.join(repoDir, "shared.txt"), "base-line\n", "utf8");

    const git = new LocalGitWorktreeHelper(repoDir, path.join(repoDir, ".swarmhub-worktrees"));
    const init = await git.ensureLocalGitRepo({ autoInit: true });
    expect(init.initialized).toBe(true);
    expect(init.baseBranch).toBe("main");
    expect(init.headSha.length).toBeGreaterThanOrEqual(7);

    const excludeContent = fs.readFileSync(path.join(repoDir, ".git", "info", "exclude"), "utf8");
    expect(excludeContent).toContain(".swarmhub-worktrees/");

    // Two disjoint worktrees editing separate files
    const wtA = await git.createTaskWorktree({ task_id: "TASK-A", branch_name: "swarm/task-a" });
    const wtB = await git.createTaskWorktree({ task_id: "TASK-B", branch_name: "swarm/task-b" });

    fs.writeFileSync(path.join(wtA.worktree_path, "feature-a.ts"), "export const a = 1;\n", "utf8");
    execFileSync("git", ["add", "feature-a.ts"], { cwd: wtA.worktree_path });
    execFileSync("git", ["commit", "-m", "feat: add a"], { cwd: wtA.worktree_path });

    fs.writeFileSync(path.join(wtB.worktree_path, "feature-b.ts"), "export const b = 2;\n", "utf8");
    execFileSync("git", ["add", "feature-b.ts"], { cwd: wtB.worktree_path });
    execFileSync("git", ["commit", "-m", "feat: add b"], { cwd: wtB.worktree_path });

    const diffA = await git.getWorktreeDetailedDiff(wtA.worktree_path);
    expect(diffA.changed_files).toContain("feature-a.ts");
    expect(diffA.diff_preview).toContain("export const a = 1;");

    const mergeA = await git.mergeLocalBranch({
      branch_name: wtA.branch_name,
      method: "squash",
      commit_message: "merge feature a"
    });
    expect(mergeA.ok).toBe(true);
    expect(fs.existsSync(path.join(repoDir, "feature-a.ts"))).toBe(true);

    const mergeB = await git.mergeLocalBranch({
      branch_name: wtB.branch_name,
      method: "merge",
      commit_message: "merge feature b"
    });
    expect(mergeB.ok).toBe(true);
    expect(fs.existsSync(path.join(repoDir, "feature-b.ts"))).toBe(true);

    // Deliberate conflict test -> must abort cleanly and preserve main working tree
    const wtC1 = await git.createTaskWorktree({ task_id: "TASK-C1", branch_name: "swarm/c1" });
    const wtC2 = await git.createTaskWorktree({ task_id: "TASK-C2", branch_name: "swarm/c2" });

    fs.writeFileSync(path.join(wtC1.worktree_path, "shared.txt"), "branch-c1-change\n", "utf8");
    execFileSync("git", ["commit", "-am", "c1 edit"], { cwd: wtC1.worktree_path });
    const mC1 = await git.mergeLocalBranch({ branch_name: wtC1.branch_name, method: "merge" });
    expect(mC1.ok).toBe(true);

    fs.writeFileSync(path.join(wtC2.worktree_path, "shared.txt"), "conflicting-c2-change\n", "utf8");
    execFileSync("git", ["commit", "-am", "c2 edit"], { cwd: wtC2.worktree_path });
    const mC2 = await git.mergeLocalBranch({ branch_name: wtC2.branch_name, method: "merge" });
    expect(mC2.ok).toBe(false);
    expect(mC2.conflicts).toContain("shared.txt");

    // Verify main working tree is completely clean after conflict abort
    const cleanStatus = execFileSync("git", ["status", "--porcelain"], { cwd: repoDir }).toString().trim();
    expect(cleanStatus).toBe("");
  });

  it("migrates legacy tasks table without difficulty column and sorts deterministically by Priority x Difficulty", () => {
    const tmp = makeTempDir("swarmhub-db-mig-");
    const dbPath = path.join(tmp, "legacy.db");

    // Seed an older schema DB lacking difficulty, recommended_app, recommended_model
    const rawDb = new DatabaseSync(dbPath);
    rawDb.exec(`
      CREATE TABLE tasks (
        task_id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        description TEXT NOT NULL,
        owner_role TEXT NOT NULL,
        scope_paths TEXT NOT NULL,
        priority TEXT NOT NULL DEFAULT 'MEDIUM',
        status TEXT NOT NULL DEFAULT 'OPEN',
        depends_on TEXT NOT NULL DEFAULT '[]',
        acceptance_criteria TEXT NOT NULL DEFAULT '[]',
        claimed_by TEXT,
        claimed_at INTEGER,
        branch_name TEXT,
        pr_number INTEGER,
        pr_url TEXT,
        base_commit_sha TEXT,
        verification_proof TEXT,
        facts_version_checked INTEGER,
        handoff_notes TEXT,
        kill_reason TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);
    rawDb.close();

    const db = new SwarmDatabase(dbPath);
    const engine = new SwarmEngine(db);

    engine.createTask({
      title: "Critical Simple",
      description: "s",
      owner_role: "ui",
      scope_paths: ["src/a.ts"],
      priority: "CRITICAL",
      difficulty: "SIMPLE",
      acceptance_criteria: []
    });
    engine.createTask({
      title: "Critical Architectural",
      description: "a",
      owner_role: "core",
      scope_paths: ["src/b.ts"],
      priority: "CRITICAL",
      difficulty: "ARCHITECTURAL",
      recommended_app: "claude-code",
      acceptance_criteria: []
    });
    engine.createTask({
      title: "High Hard",
      description: "h",
      owner_role: "backend",
      scope_paths: ["src/c.ts"],
      priority: "HIGH",
      difficulty: "HARD",
      acceptance_criteria: []
    });
    engine.createTask({
      title: "Low Trivial",
      description: "t",
      owner_role: "docs",
      scope_paths: ["README.md"],
      priority: "LOW",
      difficulty: "TRIVIAL",
      acceptance_criteria: []
    });

    const listed = engine.listTasks();
    expect(listed.tasks.map((t) => t.title)).toEqual([
      "Critical Architectural",
      "Critical Simple",
      "High Hard",
      "Low Trivial"
    ]);
    expect(listed.tasks[0].recommended_app).toBe("claude-code");
    db.close();
  });

  it("spawns isolated local subagents, streams logs, executes MCP tools on 127.0.0.1, and merges worktree locally", async () => {
    const tmp = makeTempDir("swarmhub-offline-mcp-");
    const repoDir = path.join(tmp, "project");
    fs.mkdirSync(repoDir, { recursive: true });
    fs.writeFileSync(path.join(repoDir, "README.md"), "# Offline MCP Project\n", "utf8");

    const gitHelper = new LocalGitWorktreeHelper(repoDir, path.join(repoDir, ".swarmhub-worktrees"));
    await gitHelper.ensureLocalGitRepo({ autoInit: true });

    const pipeline = createDefaultPipeline("fast-mode");
    pipeline.autoMerge = true;

    const hub = await startHubServer(
      {
        port: 0,
        dbPath: path.join(tmp, "offline.db"),
        sessionName: "Offline Test Session",
        repoUrl: "",
        localRepoPath: repoDir,
        pipeline,
        connectivityMode: "offline",
        approvalPolicy: "manual",
        coreEntryPath: path.resolve("src/index.ts"),
        enabledApps: ["antigravity", "kiro-crew", "codex", "claude-code"],
        maxSubagents: 4
      },
      { localGit: gitHelper }
    );

    const mockWorkerScript = path.join(tmp, "mock-subagent.mjs");
    fs.writeFileSync(
      mockWorkerScript,
      [
        `import { execFileSync } from "node:child_process";`,
        `import fs from "node:fs";`,
        `fs.writeFileSync("offline-module.ts", "export const offlineReady = true;\\n", "utf8");`,
        `execFileSync("git", ["add", "offline-module.ts"]);`,
        `execFileSync("git", ["commit", "-m", "feat: add offline module"]);`,
        `console.log("SUBAGENT_DONE_IN_" + process.cwd());`
      ].join("\n"),
      "utf8"
    );

    const client = new Client({ name: "orchestrator-test", version: "0.1.0" });
    try {
      await client.connect(
        new StreamableHTTPClientTransport(new URL(`${hub.localUrl}/mcp`), {
          requestInit: {
            headers: {
              Authorization: `Bearer ${hub.adminToken}`,
              "X-Agent-Id": "orchestrator-host",
              "X-Agent-Role": "orchestrator"
            }
          }
        })
      );

      // Register orchestrator & inspect local capabilities
      await client.callTool({
        name: "register_agent",
        arguments: {
          agent_id: "orchestrator-host",
          laptop_id: "local-offline",
          role: "orchestrator",
          allowed_paths: ["**"],
          capabilities: ["orchestrator"]
        }
      });

      const capsRes = parseToolText(
        (await client.callTool({ name: "get_local_capabilities", arguments: {} })) as {
          content: Array<{ type: string; text?: string }>;
        }
      );
      expect(capsRes.baseBranch).toBe("main");
      expect(Array.isArray(capsRes.apps)).toBe(true);
      expect((capsRes.apps as Array<{ id: string }>).map((a) => a.id)).toEqual([
        "antigravity",
        "kiro-crew",
        "codex",
        "claude-code",
        "cursor"
      ]);

      // Create a HARD + HIGH task via MCP
      const taskRes = parseToolText(
        (await client.callTool({
          name: "create_task",
          arguments: {
            title: "Implement offline module",
            description: "Create offline-module.ts and commit locally",
            owner_role: "builder",
            scope_paths: ["offline-module.ts"],
            priority: "HIGH",
            difficulty: "HARD",
            recommended_app: "claude-code",
            acceptance_criteria: ["offline-module.ts exists"]
          }
        })) as { content: Array<{ type: string; text?: string }> }
      );
      const taskObj = taskRes.task as { task_id: string; difficulty: string };
      expect(taskObj.difficulty).toBe("HARD");

      // Spawn a local subagent executing inside its isolated worktree
      const spawnRes = parseToolText(
        (await client.callTool({
          name: "spawn_local_subagent",
          arguments: {
            role: "builder",
            task_id: taskObj.task_id,
            coding_app: "claude-code",
            cli_adapter: "custom",
            custom_command: `node "${mockWorkerScript.replace(/\\/g, "/")}"`,
            prompt: "Build offline module"
          }
        })) as { content: Array<{ type: string; text?: string }> }
      );
      expect(spawnRes.ok).toBe(true);
      const sub = spawnRes.subagent as {
        subagent_id: string;
        worktree_path: string;
        branch_name: string;
      };
      expect(fs.existsSync(path.join(sub.worktree_path, ".mcp.json"))).toBe(true);

      // Wait for mock subagent to complete (typically < 300ms)
      let doneSub: { status: string; exit_code: number | null; logs_tail?: Array<{ line: string }> } | undefined;
      for (let i = 0; i < 40; i += 1) {
        const listRes = parseToolText(
          (await client.callTool({ name: "list_local_subagents", arguments: {} })) as {
            content: Array<{ type: string; text?: string }>;
          }
        );
        const subs = listRes.subagents as Array<{
          subagent_id: string;
          status: string;
          exit_code: number | null;
          logs_tail?: Array<{ line: string }>;
        }>;
        doneSub = subs.find((s) => s.subagent_id === sub.subagent_id);
        if (doneSub && (doneSub.status === "COMPLETED" || doneSub.status === "FAILED")) break;
        await new Promise((r) => setTimeout(r, 100));
      }

      expect(doneSub?.status).toBe("COMPLETED");
      expect(doneSub?.logs_tail?.some((l) => l.line.includes("SUBAGENT_DONE_IN_"))).toBe(true);

      // Merge subagent branch locally via MCP local_merge_branch
      const mergeRes = parseToolText(
        (await client.callTool({
          name: "local_merge_branch",
          arguments: {
            agent_id: "orchestrator-host",
            task_id: taskObj.task_id,
            branch_name: sub.branch_name,
            subagent_id: sub.subagent_id,
            method: "squash"
          }
        })) as { content: Array<{ type: string; text?: string }> }
      );
      expect(mergeRes.ok).toBe(true);
      expect(fs.existsSync(path.join(repoDir, "offline-module.ts"))).toBe(true);
      expect(hub.swarm.getTask(taskObj.task_id)?.status).toBe("MERGED");
    } finally {
      await client.close().catch(() => {});
      await hub.close();
    }
  });
});
