import os from "node:os";
import { detectInstalledClis, detectInstalledCodingApps, probeCmd, whichCmd } from "./cli-adapters.js";
import type { DoctorCheckItem, DoctorReport } from "./types.js";

function parseNodeMajorMinor(version: string): { major: number; minor: number } {
  const m = version.replace(/^v/, "").match(/^(\d+)\.(\d+)/);
  if (!m) return { major: 0, minor: 0 };
  return { major: Number(m[1]), minor: Number(m[2]) };
}

export async function detectGhUser(): Promise<{
  installed: boolean;
  authenticated: boolean;
  user: string | null;
  version: string | null;
}> {
  const ghPath = whichCmd("gh");
  if (!ghPath) {
    return { installed: false, authenticated: false, user: null, version: null };
  }
  const [verRaw, authRaw] = await Promise.all([
    probeCmd(ghPath, ["--version"], 2500),
    probeCmd(ghPath, ["auth", "status"], 4000)
  ]);
  const version = verRaw.split(/\r?\n/)[0]?.replace(/^gh version\s*/i, "").trim() || "installed";
  const loggedMatch =
    authRaw.match(/Logged in to github\.com account\s+([^\s(]+)/i) || authRaw.match(/account\s+([^\s(]+)/i);
  const authenticated = /Logged in to github\.com/i.test(authRaw);
  return {
    installed: true,
    authenticated,
    user: loggedMatch ? loggedMatch[1] : null,
    version
  };
}

export async function runDoctor(): Promise<DoctorReport> {
  const checks: DoctorCheckItem[] = [];

  // 1. Core Toolchain
  const nodeVer = process.version;
  const { major, minor } = parseNodeMajorMinor(nodeVer);
  const nodeOk = major > 22 || (major === 22 && minor >= 5);
  checks.push({
    id: "node",
    label: "Node.js Runtime (>= 22.5)",
    category: "core",
    status: nodeOk ? "ok" : "missing",
    version: nodeVer,
    detail: nodeOk
      ? `Running ${nodeVer} with built-in node:sqlite`
      : `Found ${nodeVer}; Node >= 22.5.0 is required for node:sqlite.`,
    fixHint: nodeOk ? null : "Install Node.js 22+ LTS or 24 from https://nodejs.org"
  });

  const gitPath = whichCmd("git");
  const gitVer = gitPath
    ? (await probeCmd(gitPath, ["--version"], 2500)).replace(/^git version\s*/i, "").trim()
    : null;
  checks.push({
    id: "git",
    label: "Git CLI",
    category: "core",
    status: gitPath ? "ok" : "missing",
    version: gitVer,
    detail: gitPath ? `Found at ${gitPath}` : "Git is required for worktree isolation and repository sync.",
    fixHint: gitPath ? null : process.platform === "win32" ? "winget install Git.Git" : "sudo apt install -y git"
  });

  const ghInfo = await detectGhUser();
  checks.push({
    id: "gh",
    label: "GitHub CLI (gh)",
    category: "core",
    status: ghInfo.installed && ghInfo.authenticated ? "ok" : ghInfo.installed ? "warn" : "missing",
    version: ghInfo.version,
    detail: !ghInfo.installed
      ? "Not found. Needed for repo listing, PRs, and collaborator auto-approval."
      : ghInfo.authenticated
        ? `Authenticated as ${ghInfo.user || "GitHub user"}`
        : "Installed, but not logged in.",
    fixHint: !ghInfo.installed
      ? process.platform === "win32"
        ? "winget install GitHub.cli"
        : "sudo apt install -y gh"
      : !ghInfo.authenticated
        ? "gh auth login && gh auth setup-git"
        : null
  });

  // 2. Primary AI Coding Apps first (Antigravity, Kiro Crew, Codex, Claude Code, Cursor)
  const installedApps = detectInstalledCodingApps();
  for (const app of installedApps) {
    const ready = app.appInstalled || app.cliInstalled;
    checks.push({
      id: `app-${app.id}`,
      label: app.name,
      category: "coding-app",
      status: ready ? "ok" : "warn",
      version: app.cliInstalled ? "App + CLI" : app.appInstalled ? "App" : null,
      detail: ready
        ? `MCP: ${app.mcpConfigPath}${app.appPath ? ` · ${app.appPath}` : ""}`
        : `Not detected (MCP target: ${app.mcpConfigPath})`,
      fixHint: null
    });
  }

  // 3. AI CLIs
  const installedClis = await detectInstalledClis(true);
  for (const cli of installedClis) {
    checks.push({
      id: `cli-${cli.id}`,
      label: cli.name,
      category: "ai-cli",
      status: cli.installed ? "ok" : "warn",
      version: cli.version,
      detail: cli.installed ? `Ready at ${cli.path}` : "Not detected in PATH",
      fixHint: null
    });
  }

  // 4. Remote Tunnel Utilities
  const sshPath = whichCmd("ssh");
  const sshVer = sshPath ? (await probeCmd(sshPath, ["-V"], 2000)).split(/\r?\n/)[0] || "installed" : null;
  checks.push({
    id: "ssh",
    label: "OpenSSH Client",
    category: "network",
    status: sshPath ? "ok" : "warn",
    version: sshVer,
    detail: sshPath
      ? `Available at ${sshPath} for SSH -R / -L tunnels`
      : "Optional: needed only for SSH tunnel connectivity.",
    fixHint: sshPath
      ? null
      : process.platform === "win32"
        ? "Enable OpenSSH Client in Windows Optional Features"
        : "sudo apt install -y openssh-client"
  });

  const cfPath = whichCmd("cloudflared");
  const cfVer = cfPath ? (await probeCmd(cfPath, ["--version"], 2500)).split(/\r?\n/)[0] || "installed" : null;
  checks.push({
    id: "cloudflared",
    label: "Cloudflare Tunnel (cloudflared)",
    category: "network",
    status: cfPath ? "ok" : "warn",
    version: cfVer,
    detail: cfPath
      ? `Available at ${cfPath} for instant HTTPS Quick Tunnels`
      : "Optional: needed only for Cloudflare Quick Tunnel mode.",
    fixHint: cfPath
      ? null
      : process.platform === "win32"
        ? "winget install Cloudflare.cloudflared"
        : "Install from https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/"
  });

  const anyCodingTool =
    installedApps.some((a) => a.appInstalled || a.cliInstalled) ||
    installedClis.some((c) => c.installed);

  return {
    checkedAt: Date.now(),
    platform: os.platform(),
    arch: os.arch(),
    hostname: os.hostname(),
    cpus: os.cpus().length,
    totalRamMb: Math.round(os.totalmem() / 1048576),
    freeRamMb: Math.round(os.freemem() / 1048576),
    githubUser: ghInfo.user,
    checks,
    installedApps,
    installedClis,
    readyForHost: nodeOk && Boolean(gitPath),
    readyForWorker: nodeOk && Boolean(gitPath) && anyCodingTool
  };
}
