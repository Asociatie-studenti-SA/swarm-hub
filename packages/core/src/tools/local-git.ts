import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { LocalGitWorktreeHelper } from "../git-local.js";
import { jsonResult } from "./common.js";

export function registerLocalGitTools(server: McpServer, gitHelper: LocalGitWorktreeHelper): void {
  server.registerTool(
    "git_worktree_create",
    {
      title: "Create Isolated Git Worktree",
      description: "Create an isolated git worktree + branch from fresh origin/main.",
      inputSchema: {
        task_id: z.string().min(1),
        branch_name: z.string().min(1),
        base_ref: z.string().optional()
      }
    },
    async (args) => {
      try {
        return jsonResult(await gitHelper.createTaskWorktree(args));
      } catch (err) {
        return jsonResult({ ok: false, error: err instanceof Error ? err.message : String(err) }, true);
      }
    }
  );

  server.registerTool(
    "git_worktree_list",
    {
      title: "List Local Git Worktrees",
      description: "List active local git worktrees.",
      inputSchema: {}
    },
    async () => {
      try {
        return jsonResult(await gitHelper.listWorktrees());
      } catch (err) {
        return jsonResult({ ok: false, error: err instanceof Error ? err.message : String(err) }, true);
      }
    }
  );

  server.registerTool(
    "git_worktree_diff",
    {
      title: "Inspect Worktree Diff",
      description: "Return branch name, merge-base SHA, and normalized POSIX changed_files.",
      inputSchema: {
        worktree_path: z.string().min(1),
        base_ref: z.string().optional()
      }
    },
    async (args) => {
      try {
        return jsonResult({ ok: true, ...(await gitHelper.inspectWorktreeDiff(args.worktree_path, args.base_ref)) });
      } catch (err) {
        return jsonResult({ ok: false, error: err instanceof Error ? err.message : String(err) }, true);
      }
    }
  );

  server.registerTool(
    "git_worktree_remove",
    {
      title: "Remove Task Git Worktree",
      description: "Remove a single task's worktree directory atomically.",
      inputSchema: {
        task_id: z.string().min(1)
      }
    },
    async (args) => {
      try {
        return jsonResult(await gitHelper.removeTaskWorktree(args.task_id));
      } catch (err) {
        return jsonResult({ ok: false, error: err instanceof Error ? err.message : String(err) }, true);
      }
    }
  );
}
