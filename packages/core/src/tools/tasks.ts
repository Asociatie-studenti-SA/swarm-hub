import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { SwarmEngine } from "../swarm.js";
import { fromEngineResult, jsonResult } from "./common.js";

export function registerTaskTools(server: McpServer, swarm: SwarmEngine): void {
  server.registerTool(
    "create_task",
    {
      title: "Create Task",
      description:
        "Create a scoped task on the shared swarm board with owner_role, scope_paths globs, priority, depends_on, and acceptance_criteria.",
      inputSchema: {
        title: z.string().min(1),
        description: z.string().min(1),
        owner_role: z.string().min(1),
        scope_paths: z.array(z.string().min(1)).min(1),
        priority: z.enum(["CRITICAL", "HIGH", "MEDIUM", "LOW"]).default("MEDIUM"),
        difficulty: z.enum(["TRIVIAL", "SIMPLE", "MEDIUM", "HARD", "ARCHITECTURAL"]).default("MEDIUM"),
        recommended_app: z.enum(["antigravity", "kiro-crew", "codex", "claude-code", "cursor"]).optional(),
        recommended_model: z.string().optional(),
        depends_on: z.array(z.string()).optional(),
        acceptance_criteria: z.array(z.string()).default([])
      }
    },
    async (args) => fromEngineResult(swarm.createTask(args))
  );

  server.registerTool(
    "list_tasks",
    {
      title: "List Tasks",
      description: "List tasks on the board filtered optionally by status, role, and whether killed tasks are included.",
      inputSchema: {
        status: z.enum(["OPEN", "CLAIMED", "READY_FOR_MERGE", "MERGED", "KILLED"]).optional(),
        role: z.string().optional(),
        difficulty: z.enum(["TRIVIAL", "SIMPLE", "MEDIUM", "HARD", "ARCHITECTURAL"]).optional(),
        include_killed: z.boolean().optional()
      }
    },
    async (args) => jsonResult(swarm.listTasks(args))
  );

  server.registerTool(
    "claim_task",
    {
      title: "Claim Task (Atomic)",
      description: "Atomically claim an OPEN task, verify dependencies/RBAC/locks, and acquire scope locks.",
      inputSchema: {
        agent_id: z.string().min(1),
        task_id: z.string().min(1)
      }
    },
    async (args) => fromEngineResult(swarm.claimTask(args))
  );

  server.registerTool(
    "release_task",
    {
      title: "Release Task",
      description: "Return a claimed task back to OPEN with handoff_notes and release its locks.",
      inputSchema: {
        agent_id: z.string().min(1),
        task_id: z.string().min(1),
        reason: z.string().min(1),
        handoff_notes: z.string().optional()
      }
    },
    async (args) => fromEngineResult(swarm.releaseTask(args))
  );

  server.registerTool(
    "kill_feature",
    {
      title: "Kill Feature & Broadcast KILL_SIGNAL",
      description: "Mark matching tasks as KILLED, release locks, and broadcast a KILL_SIGNAL to ALL agents.",
      inputSchema: {
        agent_id: z.string().min(1),
        feature_or_task_id: z.string().min(1),
        reason: z.string().min(1),
        affected_paths: z.array(z.string().min(1)).default([])
      }
    },
    async (args) => fromEngineResult(swarm.killFeature(args))
  );
}
