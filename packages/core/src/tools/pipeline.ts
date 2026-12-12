import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { GitHubService } from "../github.js";
import type { SwarmEngine } from "../swarm.js";
import { fromEngineResult } from "./common.js";

export function registerPipelineTools(server: McpServer, swarm: SwarmEngine, github: GitHubService): void {
  server.registerTool(
    "sync_main_state",
    {
      title: "Sync Latest Main SHA",
      description: "Record latest main branch commit SHA and changed paths.",
      inputSchema: {
        agent_id: z.string().min(1),
        latest_main_sha: z.string().min(4),
        summary_of_changes: z.string().min(1),
        changed_paths: z.array(z.string()).default([])
      }
    },
    async (args) => fromEngineResult(swarm.syncMainState(args))
  );

  server.registerTool(
    "submit_deliverable",
    {
      title: "Submit Verified Deliverable",
      description: "Enforce the Verification Gate and transition task to READY_FOR_MERGE.",
      inputSchema: {
        agent_id: z.string().min(1),
        task_id: z.string().min(1),
        branch_name: z.string().min(1),
        pr_url: z.string().optional(),
        base_commit_sha: z.string(),
        changed_files: z.array(z.string().min(1)),
        verification_proof: z.object({
          commands_run: z.array(z.string()),
          tests_passed: z.boolean(),
          build_passed: z.boolean(),
          visual_or_artifact_verified: z.boolean(),
          notes: z.string()
        }),
        facts_version_checked: z.number().int().nonnegative()
      }
    },
    async (args) => fromEngineResult(swarm.submitDeliverable(args))
  );

  server.registerTool(
    "github_create_pr",
    {
      title: "Create GitHub Pull Request",
      description: "Run validate_changes first, then create a GitHub PR via Octokit.",
      inputSchema: {
        agent_id: z.string().min(1),
        task_id: z.string().min(1),
        head_branch: z.string().min(1),
        base_branch: z.string().default("main"),
        title: z.string().min(1),
        body: z.string().default(""),
        changed_files: z.array(z.string().min(1))
      }
    },
    async (args) => fromEngineResult(await github.createPr(swarm, args))
  );

  server.registerTool(
    "github_merge_pr",
    {
      title: "Merge GitHub Pull Request",
      description: "Merge a GitHub PR, update latest_main_sha, close task, and broadcast MAIN_UPDATED.",
      inputSchema: {
        agent_id: z.string().min(1),
        pr_number: z.number().int().positive(),
        task_id: z.string().min(1),
        merge_method: z.enum(["squash", "merge"]).optional(),
        override_freeze: z.boolean().optional()
      }
    },
    async (args) => fromEngineResult(await github.mergePr(swarm, args))
  );

  server.registerTool(
    "set_contest_state",
    {
      title: "Set Contest Phase & Merge Freeze State",
      description: "Orchestrator control for contest phase, merge freeze, auto_merge_enabled, and announcements.",
      inputSchema: {
        agent_id: z.string().min(1),
        phase: z.string().optional(),
        merge_freeze_at: z.string().optional(),
        is_frozen: z.boolean().optional(),
        auto_merge_enabled: z.boolean().optional(),
        announcement: z.string().optional(),
        force_takeover: z.boolean().optional()
      }
    },
    async (args) => fromEngineResult(swarm.setContestState(args))
  );
}
