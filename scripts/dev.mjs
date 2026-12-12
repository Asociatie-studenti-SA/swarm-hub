import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const controlPort = process.env.SWARMHUB_CONTROL_PORT || "47870";
const controlToken = process.env.SWARMHUB_CONTROL_TOKEN || "dev-local-token";
const dataDir = path.join(root, "data");
fs.mkdirSync(dataDir, { recursive: true });

const children = [];

function launch(name, cmd, args, extraEnv = {}) {
  const isWin = process.platform === "win32";
  const child = spawn(cmd, args, {
    cwd: root,
    stdio: "inherit",
    shell: isWin && /\.(cmd|bat)$/i.test(cmd),
    env: { ...process.env, ...extraEnv }
  });
  child.on("exit", (code) => {
    if (code && code !== 0) {
      console.error(`[dev] ${name} exited with code ${code}`);
    }
  });
  children.push(child);
  return child;
}

const tsxBin = path.join(root, "node_modules", ".bin", process.platform === "win32" ? "tsx.cmd" : "tsx");
const coreEntry = path.join(root, "packages", "core", "src", "index.ts");
const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";

launch("core-control", fs.existsSync(tsxBin) ? tsxBin : "npx", [
  ...(fs.existsSync(tsxBin) ? [] : ["tsx"]),
  coreEntry,
  "--mode",
  "control",
  "--port",
  controlPort,
  "--token",
  controlToken,
  "--data-dir",
  dataDir
]);

launch("desktop-vite", npmCmd, ["--workspace=@swarmhub/desktop", "run", "dev"], {
  VITE_CONTROL_URL: `http://127.0.0.1:${controlPort}`,
  VITE_CONTROL_TOKEN: controlToken
});

function shutdown() {
  for (const c of children) {
    try {
      c.kill("SIGTERM");
    } catch {
      // ignore
    }
  }
  setTimeout(() => process.exit(0), 300).unref();
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
