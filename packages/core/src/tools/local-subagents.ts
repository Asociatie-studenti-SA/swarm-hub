import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { LocalGitWorktreeHelper } from "../git-local.js";
import type { LocalSubagentPool } from "../local-pool.js";
import type { SwarmEngine } from "../swarm.js";
import { fromEngineResult, jsonResult } from "./common.js";

const codingAppEnum = z.enum(["antigravity", "kiro-crew", "codex", "claude-code", "cursor"]);
const cliAdapterEnum = z.enum([
  "agy",
  "kiro-cli",
  "codex",
  "claude",
  "gemini",
  "cursor-agent",
  "opencode",
  "custom"
]);
const difficultyEnum = z.enum(["TRIVIAL", "SIMPLE", "MEDIUM", "HARD", "ARCHITECTURAL"]);
const priorityEnum = z.enum(["CRITICAL", "HIGH", "MEDIUM", "LOW"]);

export function registerLocalSubagentTools(
  server: McpServer,
  swarm: SwarmEngine,
  localPool: LocalSubagentPool,
  localGit: LocalGitWorktreeHelper
): void {
  server.registerTool(
    "get_local_capabilities",
    {
      title: "Get Local Coding Apps & RAM Capabilities",
      description:
        "Inspect installed/enabled AI coding apps (Antigravity, Kiro Crew, Codex, Claude Code, Cursor), available CLIs, free RAM, slot headroom, and local Git base branch.",
      inputSchema: {}
    },
    async () => jsonResult(await localPool.getCapabilities())
  );

  server.registerTool(
    "spawn_local_subagent",
    {
      title: "Spawn Local Subagent",
      description:
        "Create an isolated git worktree, configure MCP, and launch a local AI coding app/CLI subagent for a task or role.",
      inputSchema: {
        role: z.string().min(1),
        prompt: z.string().min(1),
        coding_app: codingAppEnum.optional(),
        cli_adapter: cliAdapterEnum.optional(),
        model: z.string().optional(),
        custom_command: z.string().optional(),
        task_id: z.string().optional(),
        difficulty: difficultyEnum.optional(),
        priority: priorityEnum.optional(),
        scope_paths: z.array(z.string().min(1)).optional(),
        mode: z.enum(["auto-cli", "gui-only"]).default("auto-cli"),
        open_gui: z.boolean().optional(),
        force: z.boolean().optional()
      }
    },
    async (args) => jsonResult(await localPool.spawnSubagent(args))
  );

  server.registerTool(
    "list_local_subagents",
    {
      title: "List Local Subagents",
      description: "List active and finished local subagents with status, coding app, model, worktree branch, and recent log tail.",
      inputSchema: {}
    },
    async () => jsonResult({ ok: true, subagents: localPool.listSubagents() })
  );

  server.registerTool(
    "stop_local_subagent",
    {
      title: "Stop Local Subagent",
      description: "Terminate a running local subagent process and release its locks.",
      inputSchema: {
        subagent_id: z.string().min(1)
      }
    },
    async (args) => jsonResult(localPool.stopSubagent(args.subagent_id))
  );

  server.registerTool(
    "local_merge_branch",
    {
      title: "Merge Local Worktree Branch",
      description:
        "Validate changes against task scope/locks/facts, merge the worktree branch into the local base branch, mark the task MERGED, and remove the temporary worktree.",
      inputSchema: {
        agent_id: z.string().min(1),
        task_id: z.string().optional(),
        branch_name: z.string().min(1),
        worktree_path: z.string().optional(),
        subagent_id: z.string().optional(),
        method: z.enum(["squash", "merge"]).default("squash"),
        commit_message: z.string().optional(),
        override_freeze: z.boolean().optional(),
        keep_worktree: z.boolean().optional()
      }
    },
    async (args) => {
      const state = swarm.getSwarmStatus().contest_state;
      if (state.is_frozen && !args.override_freeze) {
        return jsonResult(
          { ok: false, code: "MERGE_FROZEN", error: "Swarm merges are frozen. Pass override_freeze=true to override." },
          true
        );
      }

      if (!state.auto_merge_enabled && !args.override_freeze) {
        return jsonResult(
          {
            ok: false,
            code: "MANUAL_APPROVAL_REQUIRED",
            error:
              "Auto-merge is disabled. The worktree is ready for manual inspection & merge in SwarmHub Offline Dashboard (Worktrees & Merge), or pass override_freeze=true if explicitly approved."
          },
          true
        );
      }

      const worktreePath =
        args.worktree_path ||
        (args.subagent_id ? localPool.getSubagent(args.subagent_id)?.worktree_path : undefined);

      if (args.task_id) {
        const task = swarm.getTask(args.task_id);
        if (worktreePath) {
          const diff = await localGit.inspectWorktreeDiff(worktreePath);
          const validation = swarm.validateChanges({
            agent_id: args.agent_id,
            task_id: args.task_id,
            changed_files: diff.changed_files,
            base_commit_sha: task?.base_commit_sha || diff.base_commit_sha
          });
          if (!validation.valid) {
            return jsonResult({ ok: false, code: "VALIDATION_FAILED", issues: validation.issues }, true);
          }
        }
      }

      const mergeRes = await localGit.mergeLocalBranch({
        branch_name: args.branch_name,
        method: args.method,
        commit_message: args.commit_message,
        worktree_path: worktreePath
      });

      if (!mergeRes.ok) {
        return jsonResult(mergeRes, true);
      }

      if (args.task_id) {
        const marked = swarm.markTaskMergedLocally({
          agent_id: args.agent_id,
          task_id: args.task_id,
          head_sha: mergeRes.head_sha || "",
          changed_paths: mergeRes.changed_files || [],
          summary: args.commit_message || `Merged ${args.branch_name} into ${mergeRes.target_branch}`,
          branch_name: args.branch_name
        });
        if (!marked.ok) {
          return fromEngineResult(marked);
        }
      }

      if (!args.keep_worktree) {
        const key = args.task_id || args.subagent_id || args.branch_name;
        await localGit
          .discardTaskWorktree({
            task_id: key,
            worktree_path: worktreePath,
            branch_name: args.branch_name
          })
          .catch(() => {});
      }

      return jsonResult({
        ...mergeRes,
        ok: true,
        task_id: args.task_id || null
      });
    }
  );

  server.registerTool(
    "local_run_judge_panel",
    {
      title: "Run Local Multi-Judge Review",
      description:
        "Run read-only local review subagents across installed coding apps on a worktree diff and score readiness before local merge.",
      inputSchema: {
        task_id: z.string().min(1),
        worktree_path: z.string().min(1),
        judge_count: z.number().int().min(1).max(5).optional(),
        score_threshold: z.number().min(1).max(10).optional()
      }
    },
    async (args) => jsonResult(await localPool.runLocalJudgePanel(args))
  );
}
