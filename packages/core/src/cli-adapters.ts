import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { CliAdapterId, CliCheckResult, CodingAppCheckResult, CodingAppId } from "./types.js";

export interface CliInvocation {
  cmd: string;
  args: string[];
  shell: boolean;
}

export function whichCmd(cmd: string): string {
  try {
    const out = execFileSync(process.platform === "win32" ? "where" : "which", [cmd], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
      timeout: 3000
    });
    return out.split(/\r?\n/)[0]?.trim() || "";
  } catch {
    return "";
  }
}

function findFirstExistingPath(candidates: string[]): string {
  for (const p of candidates) {
    if (p && fs.existsSync(p)) return p;
  }
  return "";
}

/**
 * Async probe with a hard deadline that closes stdout/stderr proactively so
 * CLIs with lingering child helpers (e.g., kiro-cli) never hang detection.
 */
export function probeCmd(cmd: string, args: string[], timeoutMs = 4000): Promise<string> {
  return new Promise((resolve) => {
    let out = "";
    let done = false;
    let child: ReturnType<typeof spawn> | undefined;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try {
        child?.stdout?.destroy();
        child?.stderr?.destroy();
      } catch {
        // ignore
      }
      resolve(out.trim());
    };

    try {
      const useShell = process.platform === "win32" && /\.(cmd|bat)$/i.test(cmd);
      child = spawn(cmd, args, {
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
        shell: useShell
      });
    } catch {
      resolve("");
      return;
    }

    child.stdout?.on("data", (d) => {
      out += d.toString();
    });
    child.stderr?.on("data", (d) => {
      out += d.toString();
    });
    child.on("exit", () => setTimeout(finish, 150));
    child.on("error", finish);
    const timer = setTimeout(() => {
      try {
        child?.kill("SIGKILL");
      } catch {
        // ignore
      }
      finish();
    }, timeoutMs);
    timer.unref();
  });
}

interface AdapterSpec {
  id: CliAdapterId;
  name: string;
  bin: string;
  defaultModels: string[];
  buildArgs: (prompt: string, model?: string) => string[];
}

// Ordered: primary coding-app CLIs first (Antigravity, Kiro Crew, Codex, Claude Code), then other CLIs.
const ADAPTER_SPECS: AdapterSpec[] = [
  {
    id: "agy",
    name: "Antigravity CLI (agy)",
    bin: "agy",
    defaultModels: ["gemini-2.5-pro", "claude-sonnet-4", "claude-opus-4"],
    buildArgs: (prompt, model) => [
      "-p",
      "--dangerously-skip-permissions",
      ...(model ? ["--model", model] : []),
      prompt
    ]
  },
  {
    id: "kiro-cli",
    name: "Kiro Crew CLI (kiro-cli)",
    bin: "kiro-cli",
    defaultModels: ["claude-sonnet-4", "claude-opus-4", "claude-haiku"],
    buildArgs: (prompt, model) => [
      "chat",
      "--no-interactive",
      "--trust-all-tools",
      ...(model ? ["--model", model] : []),
      prompt
    ]
  },
  {
    id: "codex",
    name: "Codex CLI (codex)",
    bin: "codex",
    defaultModels: ["o4-mini", "gpt-5", "codex-mini"],
    buildArgs: (prompt, model) => [
      "exec",
      "--full-auto",
      ...(model ? ["-m", model] : []),
      prompt
    ]
  },
  {
    id: "claude",
    name: "Claude Code CLI (claude)",
    bin: "claude",
    defaultModels: ["sonnet", "opus", "haiku"],
    buildArgs: (prompt, model) => [
      "-p",
      "--dangerously-skip-permissions",
      ...(model ? ["--model", model] : []),
      prompt
    ]
  },
  {
    id: "gemini",
    name: "Gemini CLI",
    bin: "gemini",
    defaultModels: ["gemini-2.5-pro", "gemini-2.5-flash"],
    buildArgs: (prompt, model) => [
      "-y",
      ...(model ? ["-m", model] : []),
      "-p",
      prompt
    ]
  },
  {
    id: "cursor-agent",
    name: "Cursor Agent CLI",
    bin: "cursor-agent",
    defaultModels: ["sonnet-4", "gpt-5"],
    buildArgs: (prompt, model) => [
      "-p",
      "--force",
      ...(model ? ["--model", model] : []),
      prompt
    ]
  },
  {
    id: "opencode",
    name: "OpenCode CLI",
    bin: "opencode",
    defaultModels: [],
    buildArgs: (prompt, model) => [
      "run",
      ...(model ? ["--model", model] : []),
      prompt
    ]
  }
];

export async function detectInstalledClis(probeVersions = true): Promise<CliCheckResult[]> {
  const results = await Promise.all(
    ADAPTER_SPECS.map(async (spec): Promise<CliCheckResult> => {
      const binPath = whichCmd(spec.bin);
      if (!binPath) {
        return {
          id: spec.id,
          name: spec.name,
          installed: false,
          path: null,
          version: null,
          models: spec.defaultModels
        };
      }
      let version: string | null = null;
      if (probeVersions) {
        const raw = await probeCmd(binPath, ["--version"], 2500);
        version = raw.split(/\r?\n/)[0]?.slice(0, 64) || "installed";
      }
      return {
        id: spec.id,
        name: spec.name,
        installed: true,
        path: binPath,
        version,
        models: spec.defaultModels
      };
    })
  );
  return results;
}

export function mapCodingAppToCli(appId: CodingAppId): CliAdapterId | null {
  switch (appId) {
    case "antigravity":
      return "agy";
    case "kiro-crew":
      return "kiro-cli";
    case "codex":
      return "codex";
    case "claude-code":
      return "claude";
    case "cursor":
      return "cursor-agent";
    default:
      return null;
  }
}

export function detectInstalledCodingApps(): CodingAppCheckResult[] {
  const home = os.homedir();
  const localAppData = process.env.LOCALAPPDATA || path.join(home, "AppData", "Local");
  const isWin = process.platform === "win32";

  const agyPath = whichCmd("agy") || null;
  const antigravityPath =
    whichCmd("antigravity") ||
    findFirstExistingPath(
      isWin
        ? [path.join(localAppData, "Programs", "Antigravity", "Antigravity.exe")]
        : ["/snap/bin/antigravity", "/usr/bin/antigravity", "/usr/local/bin/antigravity"]
    ) ||
    null;

  const kiroCliPath = whichCmd("kiro-cli") || null;
  const kiroAppPath =
    whichCmd("kiro") ||
    findFirstExistingPath(
      isWin
        ? [path.join(localAppData, "Programs", "Kiro", "Kiro.exe")]
        : ["/usr/bin/kiro", "/usr/local/bin/kiro", "/snap/bin/kiro"]
    ) ||
    null;

  const codexPath = whichCmd("codex") || null;
  const codexAppPath =
    codexPath ||
    findFirstExistingPath(
      isWin
        ? [path.join(localAppData, "Programs", "Codex", "Codex.exe")]
        : ["/Applications/Codex.app", path.join(home, ".codex", "config.toml")]
    ) ||
    null;

  const claudePath = whichCmd("claude") || null;
  const claudeDirExists = fs.existsSync(path.join(home, ".claude"));

  const cursorAgentPath = whichCmd("cursor-agent") || null;
  const cursorAppPath =
    whichCmd("cursor") ||
    findFirstExistingPath(
      isWin
        ? [path.join(localAppData, "Programs", "cursor", "Cursor.exe")]
        : ["/usr/bin/cursor", "/usr/local/bin/cursor"]
    ) ||
    null;

  return [
    {
      id: "antigravity",
      name: "Antigravity",
      primary: true,
      appInstalled: Boolean(antigravityPath || agyPath || fs.existsSync(path.join(home, ".gemini", "antigravity"))),
      appPath: antigravityPath || agyPath,
      cliAdapter: "agy",
      cliInstalled: Boolean(agyPath),
      cliPath: agyPath,
      mcpConfigPath: path.join(home, ".gemini", "antigravity", "mcp_config.json"),
      launchHint: antigravityPath ? `${antigravityPath} <workspace>` : "agy"
    },
    {
      id: "kiro-crew",
      name: "Kiro Crew",
      primary: true,
      appInstalled: Boolean(kiroAppPath || kiroCliPath || fs.existsSync(path.join(home, ".kiro"))),
      appPath: kiroAppPath || kiroCliPath,
      cliAdapter: "kiro-cli",
      cliInstalled: Boolean(kiroCliPath),
      cliPath: kiroCliPath,
      mcpConfigPath: ".kiro/settings/mcp.json",
      launchHint: kiroAppPath ? `${kiroAppPath} <workspace>` : "kiro-cli chat"
    },
    {
      id: "codex",
      name: "Codex",
      primary: true,
      appInstalled: Boolean(codexAppPath || fs.existsSync(path.join(home, ".codex"))),
      appPath: codexAppPath,
      cliAdapter: "codex",
      cliInstalled: Boolean(codexPath),
      cliPath: codexPath,
      mcpConfigPath: path.join(home, ".codex", "config.toml"),
      launchHint: "codex"
    },
    {
      id: "claude-code",
      name: "Claude Code",
      primary: true,
      appInstalled: Boolean(claudePath || claudeDirExists),
      appPath: claudePath,
      cliAdapter: "claude",
      cliInstalled: Boolean(claudePath),
      cliPath: claudePath,
      mcpConfigPath: ".mcp.json",
      launchHint: "claude"
    },
    {
      id: "cursor",
      name: "Cursor",
      primary: false,
      appInstalled: Boolean(cursorAppPath || cursorAgentPath),
      appPath: cursorAppPath || cursorAgentPath,
      cliAdapter: "cursor-agent",
      cliInstalled: Boolean(cursorAgentPath),
      cliPath: cursorAgentPath,
      mcpConfigPath: ".cursor/mcp.json",
      launchHint: cursorAppPath ? `${cursorAppPath} <workspace>` : "cursor-agent"
    }
  ];
}

function spawnDetached(cmd: string, args: string[], cwd: string): boolean {
  try {
    const useShell = process.platform === "win32" && /\.(cmd|bat)$/i.test(cmd);
    const child = spawn(cmd, args, {
      cwd,
      detached: true,
      stdio: "ignore",
      windowsHide: false,
      shell: useShell
    });
    child.unref();
    return true;
  } catch {
    return false;
  }
}

function launchTerminalCmd(command: string, cwd: string): boolean {
  if (process.platform === "win32") {
    return spawnDetached("cmd", ["/c", "start", "cmd", "/k", command], cwd);
  }
  for (const term of ["x-terminal-emulator", "gnome-terminal", "konsole", "xterm"]) {
    const bin = whichCmd(term);
    if (!bin) continue;
    const args =
      term === "gnome-terminal"
        ? ["--working-directory", cwd, "--", "bash", "-lc", `${command}; exec bash`]
        : ["-e", "bash", "-lc", `cd "${cwd.replace(/"/g, '\\"')}" && ${command}; exec bash`];
    if (spawnDetached(bin, args, cwd)) return true;
  }
  return false;
}

export function launchCodingApp(
  appId: CodingAppId,
  workspaceDir: string
): { ok: boolean; launched: string; message: string } {
  const cwd = fs.existsSync(workspaceDir) ? workspaceDir : os.homedir();
  const apps = detectInstalledCodingApps();
  const app = apps.find((a) => a.id === appId);

  if (appId === "antigravity" || appId === "kiro-crew" || appId === "cursor") {
    const guiBin =
      appId === "antigravity"
        ? whichCmd("antigravity") || app?.appPath
        : appId === "kiro-crew"
          ? whichCmd("kiro") || app?.appPath
          : whichCmd("cursor") || app?.appPath;
    if (guiBin && !guiBin.endsWith("config.toml")) {
      const ok = spawnDetached(guiBin, [cwd], cwd);
      if (ok) {
        return {
          ok: true,
          launched: guiBin,
          message: `Opened ${app?.name || appId} on ${cwd} (MCP configured).`
        };
      }
    }
    const cli = app?.cliPath;
    if (cli && launchTerminalCmd(cli, cwd)) {
      return {
        ok: true,
        launched: cli,
        message: `Opened terminal running ${path.basename(cli)} in ${cwd}.`
      };
    }
    return {
      ok: false,
      launched: "",
      message: `${app?.name || appId} MCP config is written. Open ${cwd} manually in ${app?.name || appId}.`
    };
  }

  // Codex or Claude Code: launch interactive terminal session in workspaceDir
  const cliCmd = appId === "codex" ? whichCmd("codex") || "codex" : whichCmd("claude") || "claude";
  if (launchTerminalCmd(cliCmd, cwd)) {
    return {
      ok: true,
      launched: cliCmd,
      message: `Opened terminal running ${path.basename(cliCmd)} in ${cwd} (MCP configured).`
    };
  }
  return {
    ok: false,
    launched: "",
    message: `MCP config is ready. Run \`${path.basename(cliCmd)}\` inside ${cwd}.`
  };
}

export function buildCliInvocation(opts: {
  adapter: CliAdapterId;
  prompt: string;
  model?: string;
  customCommand?: string;
}): CliInvocation {
  const cleanPrompt =
    process.platform === "win32" ? opts.prompt.replace(/\s*\r?\n\s*/g, " ") : opts.prompt;

  if (opts.adapter === "custom") {
    const tpl = (opts.customCommand || "").trim();
    if (!tpl) {
      throw new Error("Custom CLI adapter selected, but customCommand is empty.");
    }
    const quotedPrompt = `"${cleanPrompt.replace(/"/g, '\\"')}"`;
    let line = tpl.includes("{{prompt}}")
      ? tpl.replaceAll("{{prompt}}", quotedPrompt)
      : `${tpl} ${quotedPrompt}`;
    if (opts.model) {
      line = line.replaceAll("{{model}}", opts.model);
    } else {
      line = line.replaceAll("{{model}}", "");
    }
    return {
      cmd: line,
      args: [],
      shell: true
    };
  }

  const spec = ADAPTER_SPECS.find((s) => s.id === opts.adapter);
  if (!spec) {
    throw new Error(`Unsupported CLI adapter: ${opts.adapter}`);
  }
  const binPath = whichCmd(spec.bin);
  if (!binPath) {
    throw new Error(`AI CLI '${spec.bin}' was not found in PATH on this machine.`);
  }
  return {
    cmd: binPath,
    args: spec.buildArgs(cleanPrompt, opts.model),
    shell: process.platform === "win32" && /\.(cmd|bat)$/i.test(binPath)
  };
}
