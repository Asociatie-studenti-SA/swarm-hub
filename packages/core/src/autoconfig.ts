import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ExternalIdeId } from "./types.js";

export interface RoleAssignment {
  laptop_id: string;
  agent_id: string;
  role: string;
  allowed_paths: string[];
}

export const DEFAULT_ROLE_SLOTS: Array<{ role: string; allowed_paths: string[] }> = [
  { role: "orchestrator", allowed_paths: ["**"] },
  { role: "frontend", allowed_paths: ["apps/**", "src/**", "public/**", "web/**"] },
  { role: "backend", allowed_paths: ["packages/**", "server/**", "api/**", "src/**"] },
  { role: "qa-docs", allowed_paths: ["tests/**", "docs/**", "README.md", "*.md"] }
];

export function sanitizeLaptopId(raw?: string): string {
  const base = (raw || os.hostname() || "laptop")
    .toLowerCase()
    .replace(/\.local$/, "")
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24);
  return base || "laptop";
}

export function parseGitHubRemoteUrl(remoteUrl: string): { owner: string; repo: string } | null {
  const cleaned = remoteUrl.trim().replace(/\.git$/, "");
  const match = cleaned.match(/github\.com[/:]([^/]+)\/([^/]+)$/i);
  if (match) {
    return { owner: match[1], repo: match[2] };
  }
  return null;
}

function readJsonSafe(filePath: string): Record<string, unknown> {
  try {
    if (fs.existsSync(filePath)) {
      const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    }
  } catch {
    // Overwrite malformed config cleanly
  }
  return {};
}

function mergeMcpJsonFile(
  filePath: string,
  serverName: string,
  serverConfig: Record<string, unknown>
): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const existing = readJsonSafe(filePath);
  const existingServers =
    existing.mcpServers && typeof existing.mcpServers === "object" && !Array.isArray(existing.mcpServers)
      ? (existing.mcpServers as Record<string, unknown>)
      : {};
  const next = {
    ...existing,
    mcpServers: {
      ...existingServers,
      [serverName]: serverConfig
    }
  };
  fs.writeFileSync(filePath, JSON.stringify(next, null, 2) + "\n", "utf8");
}

export interface ConfigureMcpOptions {
  hubUrl: string;
  token: string;
  assignment: RoleAssignment;
  coreEntryPath: string;
  repoDir: string;
  homeDir?: string;
  ides?: ExternalIdeId[];
}

export function buildMcpClientSnippet(opts: {
  hubUrl: string;
  token: string;
  assignment: RoleAssignment;
  coreEntryPath: string;
}): Record<string, unknown> {
  const cleanHub = opts.hubUrl.replace(/\/+$/, "");
  const headers = {
    Authorization: `Bearer ${opts.token}`,
    "X-Agent-Id": opts.assignment.agent_id,
    "X-Laptop-Id": opts.assignment.laptop_id,
    "X-Agent-Role": opts.assignment.role,
    "X-Allowed-Paths": JSON.stringify(opts.assignment.allowed_paths)
  };
  return {
    httpEntry: {
      url: `${cleanHub}/mcp`,
      headers
    },
    stdioEntry: {
      command: "node",
      args: [opts.coreEntryPath, "--mode", "stdio-bridge"],
      env: {
        SWARM_URL: `${cleanHub}/mcp`,
        SWARM_TOKEN: opts.token,
        AGENT_ID: opts.assignment.agent_id,
        LAPTOP_ID: opts.assignment.laptop_id,
        AGENT_ROLE: opts.assignment.role,
        ALLOWED_PATHS: JSON.stringify(opts.assignment.allowed_paths)
      }
    }
  };
}

/**
 * Auto-writes MCP configuration files for selected IDEs + standard `.mcp.json`.
 */
export function configureClientMcpFiles(opts: ConfigureMcpOptions): string[] {
  const home = opts.homeDir || os.homedir();
  const repoDir = path.resolve(opts.repoDir);
  const ides = new Set<ExternalIdeId>(opts.ides ?? ["kiro", "cursor", "claude", "antigravity"]);
  const { httpEntry, stdioEntry } = buildMcpClientSnippet(opts);

  const written: string[] = [];

  // Always write project-root .mcp.json (Claude Code & standard MCP stdio)
  if (fs.existsSync(repoDir)) {
    const mcpJsonPath = path.join(repoDir, ".mcp.json");
    mergeMcpJsonFile(mcpJsonPath, "swarmhub", stdioEntry as Record<string, unknown>);
    written.push(mcpJsonPath);

    if (ides.has("kiro")) {
      const kiroPath = path.join(repoDir, ".kiro", "settings", "mcp.json");
      mergeMcpJsonFile(kiroPath, "swarmhub", stdioEntry as Record<string, unknown>);
      written.push(kiroPath);
    }

    if (ides.has("cursor")) {
      const cursorPath = path.join(repoDir, ".cursor", "mcp.json");
      mergeMcpJsonFile(cursorPath, "swarmhub", httpEntry as Record<string, unknown>);
      written.push(cursorPath);
    }
  }

  if (ides.has("antigravity")) {
    const antigravityPath = path.join(home, ".gemini", "antigravity", "mcp_config.json");
    mergeMcpJsonFile(antigravityPath, "swarmhub", {
      serverUrl: (httpEntry as { url: string }).url,
      headers: (httpEntry as { headers: Record<string, string> }).headers
    });
    written.push(antigravityPath);
  }

  if (ides.has("claude") && fs.existsSync(repoDir)) {
    const claudeLocal = path.join(repoDir, ".claude", "settings.local.json");
    fs.mkdirSync(path.dirname(claudeLocal), { recursive: true });
    const existing = readJsonSafe(claudeLocal);
    const prevList = Array.isArray(existing.enabledMcpjsonServers) ? (existing.enabledMcpjsonServers as string[]) : [];
    if (!prevList.includes("swarmhub")) {
      existing.enabledMcpjsonServers = [...prevList, "swarmhub"];
      fs.writeFileSync(claudeLocal, JSON.stringify(existing, null, 2) + "\n", "utf8");
      written.push(claudeLocal);
    }
  }

  return written;
}
