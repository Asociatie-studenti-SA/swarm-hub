import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { SwarmEngine } from "../swarm.js";
import { fromEngineResult } from "./common.js";

export function registerLockTools(server: McpServer, swarm: SwarmEngine): void {
  server.registerTool(
    "acquire_lock",
    {
      title: "Acquire File/Scope Lock",
      description: "Atomically lock file paths or POSIX globs with a renewable TTL lease.",
      inputSchema: {
        agent_id: z.string().min(1),
        paths: z.array(z.string().min(1)).min(1),
        ttl_seconds: z.number().int().min(10).max(3600).optional(),
        reason: z.string().min(1)
      }
    },
    async (args) => fromEngineResult(swarm.acquireLock(args))
  );

  server.registerTool(
    "renew_lock",
    {
      title: "Renew Scope Locks",
      description: "Extend the TTL lease on locks held by agent_id.",
      inputSchema: {
        agent_id: z.string().min(1),
        lock_ids: z.array(z.string().min(1)).min(1),
        ttl_seconds: z.number().int().min(10).max(3600).optional()
      }
    },
    async (args) => fromEngineResult(swarm.renewLock(args))
  );

  server.registerTool(
    "release_lock",
    {
      title: "Release Scope Locks",
      description: "Release active locks held by agent_id (orchestrator may release any lock).",
      inputSchema: {
        agent_id: z.string().min(1),
        lock_ids: z.array(z.string().min(1)).min(1)
      }
    },
    async (args) => fromEngineResult(swarm.releaseLock(args))
  );

  server.registerTool(
    "validate_changes",
    {
      title: "Validate Changes",
      description: "Verify RBAC allowed_paths, no lock conflicts, task/paths not KILLED, and fresh base_commit_sha.",
      inputSchema: {
        agent_id: z.string().min(1),
        task_id: z.string().min(1),
        changed_files: z.array(z.string().min(1)),
        base_commit_sha: z.string()
      }
    },
    async (args) => fromEngineResult(swarm.validateChanges(args) as unknown as Record<string, unknown>)
  );
}
