import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { configureClientMcpFiles, upsertCodexMcpToml } from "../src/autoconfig.js";
import { detectInstalledCodingApps, mapCodingAppToCli } from "../src/cli-adapters.js";
import { runDoctor } from "../src/doctor.js";

describe("AI Coding Apps (Antigravity, Kiro Crew, Codex, Claude Code) & MCP Config", () => {
  it("lists primary AI coding apps in priority order before Cursor", () => {
    const apps = detectInstalledCodingApps();
    expect(apps.slice(0, 4).map((a) => a.id)).toEqual([
      "antigravity",
      "kiro-crew",
      "codex",
      "claude-code"
    ]);
    expect(mapCodingAppToCli("antigravity")).toBe("agy");
    expect(mapCodingAppToCli("kiro-crew")).toBe("kiro-cli");
    expect(mapCodingAppToCli("codex")).toBe("codex");
    expect(mapCodingAppToCli("claude-code")).toBe("claude");
  });

  it("upserts [mcp_servers.swarmhub] in Codex config.toml without clobbering existing sections or duplicating", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "swarmhub-codex-toml-"));
    try {
      const tomlPath = path.join(tmpDir, "config.toml");
      fs.writeFileSync(
        tomlPath,
        [
          `model = "gpt-5"`,
          ``,
          `[mcp_servers.node_repl]`,
          `command = "npx"`,
          `args = ["node-repl"]`,
          ``,
          `[mcp_servers.swarmhub]`,
          `command = "old-node"`,
          ``,
          `[mcp_servers.swarmhub.env]`,
          `SWARM_URL = "http://old:8787/mcp"`,
          ``
        ].join("\n"),
        "utf8"
      );

      upsertCodexMcpToml(tomlPath, "swarmhub", {
        command: "node",
        args: ["C:\\Program Files\\SwarmHub\\core.mjs", "--mode", "stdio-bridge"],
        env: {
          SWARM_URL: "http://192.168.1.20:8787/mcp",
          SWARM_TOKEN: "swk_test",
          AGENT_ID: "worker-1"
        }
      });

      // Run a second time to verify idempotency
      upsertCodexMcpToml(tomlPath, "swarmhub", {
        command: "node",
        args: ["C:\\Program Files\\SwarmHub\\core.mjs", "--mode", "stdio-bridge"],
        env: {
          SWARM_URL: "http://192.168.1.20:8787/mcp",
          SWARM_TOKEN: "swk_test",
          AGENT_ID: "worker-1"
        }
      });

      const content = fs.readFileSync(tomlPath, "utf8");
      expect(content).toContain(`model = "gpt-5"`);
      expect(content).toContain(`[mcp_servers.node_repl]`);
      expect(content.match(/\[mcp_servers\.swarmhub\]/g)?.length).toBe(1);
      expect(content).not.toContain("old-node");
      expect(content).toContain(`C:\\\\Program Files\\\\SwarmHub\\\\core.mjs`);
      expect(content).toContain(`SWARM_URL = "http://192.168.1.20:8787/mcp"`);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("writes MCP configs for Antigravity, Kiro Crew, Codex, and Claude Code", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "swarmhub-mcp-all-"));
    const fakeHome = path.join(tmpRoot, "home");
    const fakeRepo = path.join(tmpRoot, "repo");
    fs.mkdirSync(fakeHome, { recursive: true });
    fs.mkdirSync(fakeRepo, { recursive: true });

    try {
      const written = configureClientMcpFiles({
        hubUrl: "http://127.0.0.1:8787",
        token: "tok_abc",
        assignment: {
          laptop_id: "test-laptop",
          agent_id: "orchestrator-host",
          role: "orchestrator",
          allowed_paths: ["**"]
        },
        coreEntryPath: "/opt/swarmhub/swarmhub-core.mjs",
        repoDir: fakeRepo,
        homeDir: fakeHome,
        ides: ["antigravity", "kiro", "codex", "claude"]
      });

      expect(written.length).toBe(5); // .mcp.json, .kiro/settings/mcp.json, .claude/settings.local.json, antigravity/mcp_config.json, .codex/config.toml
      expect(fs.existsSync(path.join(fakeRepo, ".mcp.json"))).toBe(true);
      expect(fs.existsSync(path.join(fakeRepo, ".kiro", "settings", "mcp.json"))).toBe(true);
      expect(fs.existsSync(path.join(fakeRepo, ".claude", "settings.local.json"))).toBe(true);
      expect(fs.existsSync(path.join(fakeHome, ".gemini", "antigravity", "mcp_config.json"))).toBe(true);
      expect(fs.existsSync(path.join(fakeHome, ".codex", "config.toml"))).toBe(true);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("reports installedApps in runDoctor with primary coding apps first", async () => {
    const report = await runDoctor();
    expect(report.installedApps.slice(0, 4).map((a) => a.id)).toEqual([
      "antigravity",
      "kiro-crew",
      "codex",
      "claude-code"
    ]);
    const appChecks = report.checks.filter((c) => c.category === "coding-app");
    expect(appChecks.length).toBe(5);
  });
});
