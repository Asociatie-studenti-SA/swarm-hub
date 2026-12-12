import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { CodingAppId, ExternalIdeId } from "./types.js";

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

export function mapCodingAppToIde(app: CodingAppId): ExternalIdeId {
  switch (app) {
    case "antigravity":
      return "antigravity";
    case "kiro-crew":
      return "kiro";
    case "codex":
      return "codex";
    case "claude-code":
      return "claude";
    case "cursor":
      return "cursor";
  }
}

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

function tomlString(val: string): string {
  return `"${val.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/**
 * Safely inserts or replaces `[mcp_servers.<serverName>]` and `[mcp_servers.<serverName>.env]`
 * in `~/.codex/config.toml` while preserving every other TOML section untouched.
 */
export function upsertCodexMcpToml(
  tomlPath: string,
  serverName: string,
  entry: { command: string; args: string[]; env: Record<string, string> }
): void {
  fs.mkdirSync(path.dirname(tomlPath), { recursive: true });
  const raw = fs.existsSync(tomlPath) ? fs.readFileSync(tomlPath, "utf8") : "";
  const lines = raw.split(/\r?\n/);

  const targetHeaders = new Set([
    `[mcp_servers.${serverName}]`,
    `[mcp_servers.${serverName}.env]`
  ]);

  const kept: string[] = [];
  let skipping = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      if (targetHeaders.has(trimmed)) {
        skipping = true;
        continue;
      }
      skipping = false;
    }
    if (!skipping) {
      kept.push(line);
    }
  }

  while (kept.length > 0 && kept[kept.length - 1].trim() === "") {
    kept.pop();
  }

  const block = [
    `[mcp_servers.${serverName}]`,
    `command = ${tomlString(entry.command)}`,
    `args = [${entry.args.map(tomlString).join(", ")}]`,
    ``,
    `[mcp_servers.${serverName}.env]`,
    ...Object.entries(entry.env).map(([k, v]) => `${k} = ${tomlString(v)}`)
  ];

  const finalText = [...(kept.length > 0 ? [...kept, ""] : []), ...block, ""].join("\n");
  fs.writeFileSync(tomlPath, finalText, "utf8");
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
}): {
  httpEntry: { url: string; headers: Record<string, string> };
  stdioEntry: { command: string; args: string[]; env: Record<string, string> };
} {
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
 * Auto-writes MCP configuration files for Antigravity, Kiro Crew, Codex, Claude Code, and Cursor.
 */
export function configureClientMcpFiles(opts: ConfigureMcpOptions): string[] {
  const home = opts.homeDir || os.homedir();
  const repoDir = path.resolve(opts.repoDir);
  const ides = new Set<ExternalIdeId>(opts.ides ?? ["antigravity", "kiro", "codex", "claude"]);
  const { httpEntry, stdioEntry } = buildMcpClientSnippet(opts);

  const written: string[] = [];

  if (fs.existsSync(repoDir)) {
    const mcpJsonPath = path.join(repoDir, ".mcp.json");
    mergeMcpJsonFile(mcpJsonPath, "swarmhub", stdioEntry);
    written.push(mcpJsonPath);

    if (ides.has("kiro")) {
      const kiroPath = path.join(repoDir, ".kiro", "settings", "mcp.json");
      mergeMcpJsonFile(kiroPath, "swarmhub", stdioEntry);
      written.push(kiroPath);
    }

    if (ides.has("cursor")) {
      const cursorPath = path.join(repoDir, ".cursor", "mcp.json");
      mergeMcpJsonFile(cursorPath, "swarmhub", httpEntry);
      written.push(cursorPath);
    }

    if (ides.has("claude")) {
      const claudeLocal = path.join(repoDir, ".claude", "settings.local.json");
      fs.mkdirSync(path.dirname(claudeLocal), { recursive: true });
      const existing = readJsonSafe(claudeLocal);
      const prevList = Array.isArray(existing.enabledMcpjsonServers)
        ? (existing.enabledMcpjsonServers as string[])
        : [];
      if (!prevList.includes("swarmhub")) {
        existing.enabledMcpjsonServers = [...prevList, "swarmhub"];
        fs.writeFileSync(claudeLocal, JSON.stringify(existing, null, 2) + "\n", "utf8");
        written.push(claudeLocal);
      }
    }
  }

  if (ides.has("antigravity")) {
    const antigravityPath = path.join(home, ".gemini", "antigravity", "mcp_config.json");
    mergeMcpJsonFile(antigravityPath, "swarmhub", {
      serverUrl: httpEntry.url,
      headers: httpEntry.headers
    });
    written.push(antigravityPath);
  }

  if (ides.has("codex")) {
    const codexTomlPath = path.join(home, ".codex", "config.toml");
    upsertCodexMcpToml(codexTomlPath, "swarmhub", stdioEntry);
    written.push(codexTomlPath);
  }

  return written;
}
