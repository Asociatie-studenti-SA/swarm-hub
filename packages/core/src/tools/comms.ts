import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { SwarmEngine } from "../swarm.js";
import { fromEngineResult, jsonResult } from "./common.js";

export function registerCommsTools(server: McpServer, swarm: SwarmEngine): void {
  server.registerTool(
    "send_message",
    {
      title: "Send Swarm Message",
      description: "Send a targeted or broadcast message to ALL, a role, or a specific agent_id.",
      inputSchema: {
        from_agent_id: z.string().min(1),
        to: z.string().min(1),
        priority: z.enum(["INFO", "ACTION_REQUIRED", "KILL_SIGNAL", "FREEZE"]),
        subject: z.string().min(1),
        body: z.string().min(1)
      }
    },
    async (args) => fromEngineResult(swarm.sendMessage(args))
  );

  server.registerTool(
    "get_inbox",
    {
      title: "Get Agent Inbox",
      description: "Fetch messages and open decisions for an agent (KILL_SIGNAL and FREEZE prioritized).",
      inputSchema: {
        agent_id: z.string().min(1),
        unread_only: z.boolean().optional(),
        mark_read: z.boolean().optional()
      }
    },
    async (args) => jsonResult(swarm.getInbox(args))
  );

  server.registerTool(
    "ask_decision",
    {
      title: "Ask Structured Decision",
      description: "Create a numbered decision ticket for fast 1-line answers and alert the target immediately.",
      inputSchema: {
        from_agent_id: z.string().min(1),
        target_role_or_agent: z.string().min(1),
        questions: z
          .array(
            z.object({
              id: z.number().int().positive(),
              question: z.string().min(1),
              expected_format: z.string().min(1)
            })
          )
          .min(1),
        blocking_task_id: z.string().optional()
      }
    },
    async (args) => fromEngineResult(swarm.askDecision(args))
  );

  server.registerTool(
    "answer_decision",
    {
      title: "Answer Decision",
      description: "Resolve a decision ticket using a compact 1-line answer or JSON object.",
      inputSchema: {
        responder_id: z.string().min(1),
        decision_id: z.string().min(1),
        compact_answer: z.string().min(1)
      }
    },
    async (args) => fromEngineResult(swarm.answerDecision(args))
  );
}
