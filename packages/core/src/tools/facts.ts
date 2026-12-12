import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { SwarmEngine } from "../swarm.js";
import { fromEngineResult, jsonResult } from "./common.js";

export function registerFactTools(server: McpServer, swarm: SwarmEngine): void {
  server.registerTool(
    "set_fact",
    {
      title: "Set Canonical Fact",
      description: "Upsert a versioned canonical project fact and broadcast FACT_UPDATED.",
      inputSchema: {
        agent_id: z.string().min(1),
        namespace: z.string().min(1),
        key: z.string().min(1),
        value: z.unknown(),
        source_file: z.string().optional(),
        rationale: z.string().min(1)
      }
    },
    async (args) => fromEngineResult(swarm.setFact(args))
  );

  server.registerTool(
    "get_facts",
    {
      title: "Get Canonical Facts",
      description: "Retrieve canonical project facts and global facts_version.",
      inputSchema: {
        namespace: z.string().optional(),
        keys: z.array(z.string()).optional()
      }
    },
    async (args) => jsonResult(swarm.getFacts(args))
  );
}
