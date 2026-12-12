import os from "node:os";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { sanitizeLaptopId } from "../autoconfig.js";
import type { SwarmEngine } from "../swarm.js";
import { fromEngineResult, jsonResult } from "./common.js";

export interface DefaultAgentContext {
  agent_id?: string;
  laptop_id?: string;
  role?: string;
  allowed_paths?: string[];
}

export function registerAgentTools(
  server: McpServer,
  swarm: SwarmEngine,
  defaults: DefaultAgentContext = {}
): void {
  server.registerTool(
    "register_agent",
    {
      title: "Register Agent",
      description:
        "Register an agent or subagent with its laptop_id, role, RBAC allowed_paths globs, capabilities, and max_concurrent_tasks.",
      inputSchema: {
        agent_id: z.string().min(1).optional(),
        laptop_id: z.string().min(1).optional(),
        role: z.string().min(1).optional(),
        allowed_paths: z.array(z.string().min(1)).optional(),
        capabilities: z.array(z.string()).default([]),
        max_concurrent_tasks: z.number().int().min(1).max(16).default(2)
      }
    },
    async (args) => {
      const laptopId = args.laptop_id || defaults.laptop_id || sanitizeLaptopId(os.hostname());
      let role = args.role || defaults.role;
      let agentId = args.agent_id || defaults.agent_id;
      let allowedPaths = args.allowed_paths || defaults.allowed_paths;

      if (!role || !agentId || !allowedPaths) {
        const assigned = swarm.autoAssignRole({ laptop_id: laptopId, preferred_role: role });
        role = role || assigned.role;
        agentId = agentId || assigned.agent_id;
        allowedPaths = allowedPaths || assigned.allowed_paths;
      }

      return fromEngineResult(
        swarm.registerAgent({
          agent_id: agentId,
          laptop_id: laptopId,
          role,
          allowed_paths: allowedPaths,
          capabilities: args.capabilities,
          max_concurrent_tasks: args.max_concurrent_tasks
        })
      );
    }
  );

  server.registerTool(
    "heartbeat",
    {
      title: "Agent Heartbeat",
      description:
        "Refresh liveness, report free_ram_mb and active_subagents, and renew active scope locks.",
      inputSchema: {
        agent_id: z.string().min(1),
        status: z.enum(["ONLINE", "BUSY", "IDLE", "OFFLINE"]),
        current_task_id: z.string().optional(),
        free_ram_mb: z.number().int().nonnegative().optional(),
        active_subagents: z.number().int().nonnegative().optional()
      }
    },
    async (args) => fromEngineResult(swarm.heartbeat(args))
  );

  server.registerTool(
    "get_swarm_status",
    {
      title: "Get Swarm Status",
      description:
        "Return live snapshot of online/stale agents, free RAM per laptop, active tasks, locks, decisions, and pipeline state.",
      inputSchema: {}
    },
    async () => jsonResult(swarm.getSwarmStatus())
  );
}
