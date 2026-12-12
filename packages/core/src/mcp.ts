import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { LocalGitWorktreeHelper } from "./git-local.js";
import type { GitHubService } from "./github.js";
import type { LocalSubagentPool } from "./local-pool.js";
import { buildOrchestratorBootstrapPrompt } from "./pipeline.js";
import type { SwarmEngine } from "./swarm.js";
import { registerAgentTools, type DefaultAgentContext } from "./tools/agents.js";
import { registerCommsTools } from "./tools/comms.js";
import { registerFactTools } from "./tools/facts.js";
import { registerLocalGitTools } from "./tools/local-git.js";
import { registerLocalSubagentTools } from "./tools/local-subagents.js";
import { registerLockTools } from "./tools/locks.js";
import { registerPipelineTools } from "./tools/pipeline.js";
import { registerTaskTools } from "./tools/tasks.js";

export interface CreateMcpOptions {
  swarm: SwarmEngine;
  github: GitHubService;
  localGit?: LocalGitWorktreeHelper;
  localPool?: LocalSubagentPool;
  defaultAgentContext?: DefaultAgentContext;
}

export function createSwarmMcpServer(opts: CreateMcpOptions): McpServer {
  const { swarm, github, localGit, localPool, defaultAgentContext } = opts;

  const server = new McpServer(
    {
      name: "swarmhub",
      version: "0.1.0"
    },
    {
      capabilities: {
        tools: {},
        resources: {},
        prompts: {}
      }
    }
  );

  registerAgentTools(server, swarm, defaultAgentContext);
  registerTaskTools(server, swarm);
  registerLockTools(server, swarm);
  registerCommsTools(server, swarm);
  registerFactTools(server, swarm);
  registerPipelineTools(server, swarm, github);

  if (localGit) {
    registerLocalGitTools(server, localGit);
  }
  if (localPool && localGit) {
    registerLocalSubagentTools(server, swarm, localPool, localGit);
    server.registerResource(
      "swarm-local-pool",
      "swarm://local-pool",
      {
        title: "Offline Local Subagent Pool",
        description: "Live local coding app capabilities, RAM headroom, and spawned subagents.",
        mimeType: "application/json"
      },
      async (uri) => ({
        contents: [
          {
            uri: uri.href,
            mimeType: "application/json",
            text: JSON.stringify({
              capabilities: await localPool.getCapabilities(),
              subagents: localPool.listSubagents()
            })
          }
        ]
      })
    );
  }

  server.registerResource(
    "swarm-status",
    "swarm://status",
    {
      title: "Swarm Live Status",
      description: "Live JSON snapshot of agents, laptops, tasks, locks, pairings, and pipeline.",
      mimeType: "application/json"
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "application/json",
          text: JSON.stringify(swarm.getSwarmStatus())
        }
      ]
    })
  );

  server.registerResource(
    "swarm-board",
    "swarm://board",
    {
      title: "Swarm Task Board",
      description: "Tasks across all roles.",
      mimeType: "application/json"
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "application/json",
          text: JSON.stringify(swarm.listTasks({ include_killed: true }))
        }
      ]
    })
  );

  server.registerResource(
    "swarm-facts",
    "swarm://facts",
    {
      title: "Canonical Facts Registry",
      description: "Current canonical project facts and global facts_version.",
      mimeType: "application/json"
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "application/json",
          text: JSON.stringify(swarm.getFacts())
        }
      ]
    })
  );

  server.registerResource(
    "swarm-pipeline",
    "swarm://pipeline",
    {
      title: "Pipeline & Project Brief",
      description: "Configured pipeline stages, README context, and project description.",
      mimeType: "application/json"
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "application/json",
          text: JSON.stringify(swarm.getPipelineSession())
        }
      ]
    })
  );

  server.registerResource(
    "swarm-inbox",
    new ResourceTemplate("swarm://inbox/{agent_id}", { list: undefined }),
    {
      title: "Agent Inbox & Open Decisions",
      description: "Unread messages and active decisions for agent_id.",
      mimeType: "application/json"
    },
    async (uri, variables) => {
      const agentId = Array.isArray(variables.agent_id) ? variables.agent_id[0] : String(variables.agent_id || "");
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "application/json",
            text: JSON.stringify(swarm.getInbox({ agent_id: agentId, unread_only: true, mark_read: false }))
          }
        ]
      };
    }
  );

  server.registerPrompt(
    "agent-bootstrap",
    {
      title: "Autonomous Worker Agent Bootstrap",
      description: "Execution loop for any SwarmHub worker agent.",
      argsSchema: {
        agent_id: z.string().optional(),
        laptop_id: z.string().optional(),
        role: z.string().optional(),
        allowed_paths: z.string().optional()
      }
    },
    async (args) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: [
              `You are autonomous agent '${args.agent_id || "<agent_id>"}' on '${args.laptop_id || "<laptop_id>"}' with role '${args.role || "<role>"}' (allowed_paths: ${args.allowed_paths || "**"}).`,
              `1. Call register_agent and read swarm://status, swarm://facts, and get_inbox.`,
              `2. Claim an OPEN task via claim_task, isolate changes in your git worktree, run tests, call validate_changes, open PR, and submit_deliverable.`,
              `3. For blocking questions call ask_decision and poll get_inbox until answered.`
            ].join("\n")
          }
        }
      ]
    })
  );

  server.registerPrompt(
    "orchestrator-loop",
    {
      title: "Lead Orchestrator Bootstrap",
      description: "Generates the Lead Orchestrator prompt seeded with the configured pipeline and README brief.",
      argsSchema: {}
    },
    async () => {
      const session = swarm.getPipelineSession();
      const text = session
        ? buildOrchestratorBootstrapPrompt({
            sessionName: session.session_name,
            repoUrl: session.repo_url,
            readmeContent: session.readme_content,
            projectDescription: session.project_description,
            pipeline: session.config
          })
        : "You are the SwarmHub Lead Orchestrator. Register with role='orchestrator' and coordinate tasks via create_task.";
      return {
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text
            }
          }
        ]
      };
    }
  );

  return server;
}
