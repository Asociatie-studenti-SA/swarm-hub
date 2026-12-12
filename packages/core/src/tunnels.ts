import { spawn, type ChildProcess } from "node:child_process";
import net from "node:net";
import os from "node:os";
import { expandHomePath } from "./paths.js";
import type { NetworkInterfacesSummary, SshTunnelConfig } from "./types.js";

/**
 * Classifies active IPv4 interfaces into Tailscale (100.64.0.0/10), ZeroTier, and private LANs.
 */
export function detectNetworkInterfaces(): NetworkInterfacesSummary {
  const nets = os.networkInterfaces();
  let tailscale: string | null = null;
  let zerotier: string | null = null;
  const lan: string[] = [];

  for (const [ifaceName, entries] of Object.entries(nets)) {
    if (!entries) continue;
    const lowerIface = ifaceName.toLowerCase();
    for (const info of entries) {
      if (info.family !== "IPv4" || info.internal) continue;
      const ip = info.address;
      const octets = ip.split(".").map(Number);
      if (octets.length !== 4) continue;

      if (lowerIface.includes("zt") || lowerIface.includes("zerotier")) {
        if (!zerotier) zerotier = ip;
        continue;
      }

      // Tailscale CGNAT 100.64.0.0/10
      if (octets[0] === 100 && octets[1] >= 64 && octets[1] <= 127) {
        if (!tailscale) tailscale = ip;
        continue;
      }

      if (
        (octets[0] === 192 && octets[1] === 168) ||
        octets[0] === 10 ||
        (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31)
      ) {
        lan.push(ip);
      }
    }
  }

  const preferred = lan[0] || tailscale || zerotier || "127.0.0.1";
  return { preferred, tailscale, zerotier, lan };
}

export async function findFreeLocalPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

export async function waitForTcpPort(port: number, host = "127.0.0.1", timeoutMs = 8000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ok = await new Promise<boolean>((resolve) => {
      const socket = net.createConnection({ port, host });
      const done = (val: boolean) => {
        socket.destroy();
        resolve(val);
      };
      socket.once("connect", () => done(true));
      socket.once("error", () => done(false));
      socket.setTimeout(500, () => done(false));
    });
    if (ok) return true;
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
}

export interface ActiveTunnel {
  mode: "cloudflare" | "ssh-reverse" | "ssh-local";
  url: string;
  proc: ChildProcess;
  logs: string[];
  close: () => Promise<void>;
}

function closeProcess(proc: ChildProcess): Promise<void> {
  return new Promise((resolve) => {
    if (proc.killed || proc.exitCode !== null) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      try {
        proc.kill("SIGKILL");
      } catch {
        // ignore
      }
      resolve();
    }, 1500);
    proc.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
    try {
      proc.kill("SIGTERM");
    } catch {
      clearTimeout(timer);
      resolve();
    }
  });
}

/**
 * Spawns `cloudflared tunnel --url http://127.0.0.1:<port>` for instant zero-account HTTPS connectivity.
 */
export async function startCloudflareTunnel(localPort: number, timeoutMs = 15000): Promise<ActiveTunnel> {
  return new Promise((resolve, reject) => {
    const logs: string[] = [];
    let proc: ChildProcess;
    try {
      proc = spawn("cloudflared", ["tunnel", "--url", `http://127.0.0.1:${localPort}`], {
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true
      });
    } catch (err) {
      reject(new Error(`Failed to spawn cloudflared: ${err instanceof Error ? err.message : String(err)}`));
      return;
    }

    let settled = false;
    const finishErr = (msg: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void closeProcess(proc);
      reject(new Error(msg));
    };

    const timer = setTimeout(() => {
      finishErr(`Cloudflare tunnel timed out after ${timeoutMs}ms. Output: ${logs.slice(-5).join(" | ")}`);
    }, timeoutMs);
    timer.unref();

    const scan = (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      for (const line of text.split(/\r?\n/)) {
        if (line.trim()) logs.push(line.trim());
      }
      const m = text.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
      if (m && !settled) {
        settled = true;
        clearTimeout(timer);
        resolve({
          mode: "cloudflare",
          url: m[0],
          proc,
          logs,
          close: () => closeProcess(proc)
        });
      }
    };

    proc.stdout?.on("data", scan);
    proc.stderr?.on("data", scan);
    proc.on("error", (err) => finishErr(`cloudflared error: ${err.message}. Is cloudflared installed and in PATH?`));
    proc.on("exit", (code) => {
      if (!settled) {
        finishErr(`cloudflared exited with code ${code ?? "null"}. ${logs.slice(-3).join(" | ")}`);
      }
    });
  });
}

function validateSshTarget(cfg: SshTunnelConfig): string {
  if (cfg.sshConfigHost && cfg.sshConfigHost.trim()) {
    const alias = cfg.sshConfigHost.trim();
    if (/^-/.test(alias) || /\s/.test(alias)) {
      throw new Error("Invalid SSH config host alias.");
    }
    return alias;
  }
  const host = (cfg.host || "").trim();
  if (!host || /^-/.test(host) || /\s/.test(host)) {
    throw new Error("Valid SSH host is required.");
  }
  const user = (cfg.user || "").trim();
  if (user && (/^-/.test(user) || /\s/.test(user))) {
    throw new Error("Invalid SSH username.");
  }
  return user ? `${user}@${host}` : host;
}

/**
 * Builds shell-free arguments for Host-side SSH Reverse Tunnel (`ssh -R`).
 */
export function buildSshReverseArgs(cfg: SshTunnelConfig, localPort: number): string[] {
  const remoteBind = (cfg.remoteBindHost || "0.0.0.0").trim();
  const remotePort = Number(cfg.remotePort || 8787);
  if (!Number.isInteger(remotePort) || remotePort < 1 || remotePort > 65535) {
    throw new Error("Invalid remote SSH tunnel port.");
  }
  const args = [
    "-N",
    "-T",
    "-o",
    "ExitOnForwardFailure=yes",
    "-o",
    "ServerAliveInterval=30",
    "-o",
    "ServerAliveCountMax=3",
    "-o",
    "BatchMode=yes"
  ];
  if (cfg.port && Number.isInteger(cfg.port)) {
    args.push("-p", String(cfg.port));
  }
  if (cfg.keyPath && cfg.keyPath.trim()) {
    args.push("-i", expandHomePath(cfg.keyPath));
  }
  args.push("-R", `${remoteBind}:${remotePort}:127.0.0.1:${localPort}`);
  args.push(validateSshTarget(cfg));
  return args;
}

/**
 * Builds shell-free arguments for Worker-side SSH Local Tunnel (`ssh -L`).
 */
export function buildSshLocalArgs(cfg: SshTunnelConfig, localForwardPort: number): string[] {
  const remoteHubPort = Number(cfg.remoteHubPort || 8787);
  if (!Number.isInteger(remoteHubPort) || remoteHubPort < 1 || remoteHubPort > 65535) {
    throw new Error("Invalid remote hub port for SSH local forward.");
  }
  const args = [
    "-N",
    "-T",
    "-o",
    "ExitOnForwardFailure=yes",
    "-o",
    "ServerAliveInterval=30",
    "-o",
    "ServerAliveCountMax=3",
    "-o",
    "BatchMode=yes"
  ];
  if (cfg.port && Number.isInteger(cfg.port)) {
    args.push("-p", String(cfg.port));
  }
  if (cfg.keyPath && cfg.keyPath.trim()) {
    args.push("-i", expandHomePath(cfg.keyPath));
  }
  args.push("-L", `127.0.0.1:${localForwardPort}:127.0.0.1:${remoteHubPort}`);
  args.push(validateSshTarget(cfg));
  return args;
}

export async function startSshReverseTunnel(cfg: SshTunnelConfig, localPort: number): Promise<ActiveTunnel> {
  const args = buildSshReverseArgs(cfg, localPort);
  const logs: string[] = [];
  const proc = spawn("ssh", args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });

  return new Promise((resolve, reject) => {
    let settled = false;
    const collect = (d: Buffer) => {
      for (const l of d.toString("utf8").split(/\r?\n/)) {
        if (l.trim()) logs.push(l.trim());
      }
    };
    proc.stdout?.on("data", collect);
    proc.stderr?.on("data", collect);

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      const remotePort = Number(cfg.remotePort || 8787);
      const url = cfg.publicBaseUrl?.trim()
        ? cfg.publicBaseUrl.trim().replace(/\/+$/, "")
        : `http://${cfg.host || cfg.sshConfigHost}:${remotePort}`;
      resolve({
        mode: "ssh-reverse",
        url,
        proc,
        logs,
        close: () => closeProcess(proc)
      });
    }, 1800);

    proc.once("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`Failed to spawn ssh: ${err.message}`));
    });
    proc.once("exit", (code) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(new Error(`SSH reverse tunnel exited immediately (code ${code ?? "null"}): ${logs.join(" | ")}`));
      }
    });
  });
}

export async function startSshLocalTunnel(cfg: SshTunnelConfig): Promise<ActiveTunnel> {
  const localForwardPort = await findFreeLocalPort();
  const args = buildSshLocalArgs(cfg, localForwardPort);
  const logs: string[] = [];
  const proc = spawn("ssh", args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });

  const collect = (d: Buffer) => {
    for (const l of d.toString("utf8").split(/\r?\n/)) {
      if (l.trim()) logs.push(l.trim());
    }
  };
  proc.stdout?.on("data", collect);
  proc.stderr?.on("data", collect);

  let exitedEarly = false;
  let exitCode: number | null = null;
  proc.once("exit", (code) => {
    exitedEarly = true;
    exitCode = code;
  });

  const ok = await waitForTcpPort(localForwardPort, "127.0.0.1", 8000);
  if (!ok || exitedEarly) {
    await closeProcess(proc);
    throw new Error(
      `SSH local tunnel failed to forward 127.0.0.1:${localForwardPort} (exit=${exitCode}): ${logs.join(" | ")}`
    );
  }

  return {
    mode: "ssh-local",
    url: `http://127.0.0.1:${localForwardPort}`,
    proc,
    logs,
    close: () => closeProcess(proc)
  };
}
