#!/usr/bin/env node
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startControlServer } from "./control-server.js";
import { runDoctor } from "./doctor.js";
import { createDefaultPipeline } from "./pipeline.js";
import { startHubServer } from "./server.js";

function parseArgs(argv: string[]) {
  const get = (flag: string): string | undefined => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const has = (flag: string): boolean => argv.includes(flag);
  return { get, has, positional: argv.filter((a) => !a.startsWith("-")) };
}

async function runStdioBridge() {
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { StreamableHTTPClientTransport } = await import("@modelcontextprotocol/sdk/client/streamableHttp.js");
  const { Server } = await import("@modelcontextprotocol/sdk/server/index.js");
  const { StdioServerTransport } = await import("@modelcontextprotocol/sdk/server/stdio.js");
  const {
    CallToolRequestSchema,
    ListPromptsRequestSchema,
    ListResourcesRequestSchema,
    ListToolsRequestSchema,
    ReadResourceRequestSchema
  } = await import("@modelcontextprotocol/sdk/types.js");

  const swarmUrl = process.env.SWARM_URL;
  const swarmToken = process.env.SWARM_TOKEN;
  if (!swarmUrl || !swarmToken) {
    console.error("SWARM_URL and SWARM_TOKEN are required for stdio-bridge mode.");
    process.exit(1);
  }

  const headers: Record<string, string> = {
    Authorization: `Bearer ${swarmToken}`
  };
  if (process.env.AGENT_ID) headers["X-Agent-Id"] = process.env.AGENT_ID;
  if (process.env.LAPTOP_ID) headers["X-Laptop-Id"] = process.env.LAPTOP_ID;
  if (process.env.AGENT_ROLE) headers["X-Agent-Role"] = process.env.AGENT_ROLE;
  if (process.env.ALLOWED_PATHS) headers["X-Allowed-Paths"] = process.env.ALLOWED_PATHS;

  const client = new Client({ name: "swarmhub-stdio-bridge", version: "0.1.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(swarmUrl), { requestInit: { headers } }));

  const bridge = new Server(
    { name: "swarmhub", version: "0.1.0" },
    { capabilities: { tools: {}, resources: {}, prompts: {} } }
  );

  bridge.setRequestHandler(ListToolsRequestSchema, async () => client.listTools());
  bridge.setRequestHandler(CallToolRequestSchema, async (req) =>
    client.callTool({ name: req.params.name, arguments: req.params.arguments })
  );
  bridge.setRequestHandler(ListResourcesRequestSchema, async () => client.listResources());
  bridge.setRequestHandler(ReadResourceRequestSchema, async (req) => client.readResource({ uri: req.params.uri }));
  bridge.setRequestHandler(ListPromptsRequestSchema, async () => client.listPrompts());

  const transport = new StdioServerTransport();
  await bridge.connect(transport);
}

async function main() {
  const argv = process.argv.slice(2);
  const { get } = parseArgs(argv);
  const mode = get("--mode") || argv[0] || "control";
  const coreEntryPath = fileURLToPath(import.meta.url);
  const defaultDataDir = path.join(os.homedir(), ".swarmhub", "data");

  if (mode === "stdio-bridge") {
    await runStdioBridge();
    return;
  }

  if (mode === "doctor") {
    const report = await runDoctor();
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  if (mode === "hub") {
    const port = Number(get("--port") || 8787);
    const dataDir = get("--data-dir") || defaultDataDir;
    const hub = await startHubServer({
      port,
      dbPath: path.join(dataDir, "hub.db"),
      sessionName: get("--name") || "SwarmHub CLI Session",
      repoUrl: get("--repo-url") || "",
      localRepoPath: get("--repo") || process.cwd(),
      pipeline: createDefaultPipeline("full-swarm"),
      connectivityMode: "lan",
      approvalPolicy: "manual",
      coreEntryPath
    });
    console.log(`HUB_URL=${hub.reachableUrl}`);
    console.log(`INVITE_CODE=${hub.inviteCode}`);
    console.log(`ADMIN_TOKEN=${hub.adminToken}`);
    const stop = async () => {
      await hub.close();
      process.exit(0);
    };
    process.on("SIGINT", () => void stop());
    process.on("SIGTERM", () => void stop());
    return;
  }

  // Default: local control server supervised by Tauri or scripts/dev.mjs
  const port = Number(get("--port") || 47870);
  const token = get("--token") || "dev-local-token";
  const dataDir = get("--data-dir") || defaultDataDir;
  const ctrl = await startControlServer({
    port,
    token,
    dataDir,
    coreEntryPath
  });
  console.log(`[swarmhub-core] control server listening on http://127.0.0.1:${ctrl.port}`);

  const shutdown = async () => {
    await ctrl.close();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}

const entryArg = process.argv[1] ? path.resolve(process.argv[1]) : "";
const selfPath = path.resolve(fileURLToPath(import.meta.url));
if (
  entryArg === selfPath ||
  entryArg.endsWith("swarmhub-core.mjs") ||
  process.argv.includes("--mode")
) {
  main().catch((err) => {
    console.error("[swarmhub-core] fatal:", err);
    process.exit(1);
  });
}

export * from "./types.js";
export * from "./paths.js";
export * from "./db.js";
export * from "./pairing.js";
export * from "./pipeline.js";
export * from "./discovery.js";
export * from "./tunnels.js";
export * from "./cli-adapters.js";
export * from "./doctor.js";
export * from "./autoconfig.js";
export * from "./git-local.js";
export * from "./github.js";
export * from "./swarm.js";
export * from "./mcp.js";
export * from "./runner.js";
export * from "./orchestrator.js";
export * from "./server.js";
export * from "./control-server.js";
