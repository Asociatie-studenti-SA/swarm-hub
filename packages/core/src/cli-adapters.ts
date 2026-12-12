import { execFileSync, spawn } from "node:child_process";
import type { CliAdapterId, CliCheckResult } from "./types.js";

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

const ADAPTER_SPECS: AdapterSpec[] = [
  {
    id: "kiro-cli",
    name: "Kiro CLI",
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
    id: "claude",
    name: "Claude Code CLI",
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
    id: "codex",
    name: "OpenAI Codex CLI",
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
