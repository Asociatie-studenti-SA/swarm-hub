import dgram from "node:dgram";
import os from "node:os";
import type { ConnectivityMode, DiscoveredHub } from "./types.js";

export const DISCOVERY_PORT = 41234;
const PROBE_MAGIC = "SWARMHUB_DISCOVER_V2";

export interface DiscoveryAnnouncement {
  magic: "SWARMHUB_HERE_V2";
  sessionName: string;
  hubUrl: string;
  inviteCode: string;
  repo: string;
  connectivityMode: ConnectivityMode;
  workersOnline: number;
  hostOs: string;
  port: number;
}

export interface DiscoveryHandle {
  port: number;
  close: () => Promise<void>;
}

/**
 * Starts a lightweight UDP LAN discovery responder on the Host so worker laptops
 * on the same Wi-Fi/LAN can discover and list active swarms with zero IP typing.
 */
export async function startDiscoveryResponder(
  getInfo: () => Omit<DiscoveryAnnouncement, "magic" | "hostOs">,
  udpPort: number = DISCOVERY_PORT
): Promise<DiscoveryHandle | null> {
  return new Promise((resolve) => {
    const socket = dgram.createSocket({ type: "udp4", reuseAddr: true });

    socket.on("error", () => {
      try {
        socket.close();
      } catch {
        // ignore
      }
      resolve(null);
    });

    socket.on("message", (msg, rinfo) => {
      const text = msg.toString("utf8").trim();
      if (text !== PROBE_MAGIC && text !== "HACKATHON_SWARM_DISCOVER_V1") return;
      const info = getInfo();
      const reply: DiscoveryAnnouncement = {
        magic: "SWARMHUB_HERE_V2",
        sessionName: info.sessionName,
        hubUrl: info.hubUrl,
        inviteCode: info.inviteCode,
        repo: info.repo,
        connectivityMode: info.connectivityMode,
        workersOnline: info.workersOnline,
        hostOs: os.platform(),
        port: info.port
      };
      const buf = Buffer.from(JSON.stringify(reply), "utf8");
      socket.send(buf, rinfo.port, rinfo.address, () => undefined);
    });

    socket.bind(udpPort, () => {
      try {
        socket.setBroadcast(true);
      } catch {
        // ignore
      }
      const boundPort = socket.address().port;
      socket.unref();
      resolve({
        port: boundPort,
        close: () =>
          new Promise<void>((res) => {
            try {
              socket.close(() => res());
            } catch {
              res();
            }
          })
      });
    });
  });
}

/**
 * Broadcasts a UDP discovery probe on the local LAN and localhost, collecting
 * ALL responding SwarmHub instances during `timeoutMs`.
 */
export async function scanLanHubs(
  opts: { udpPort?: number; timeoutMs?: number; broadcastAddress?: string } = {}
): Promise<DiscoveredHub[]> {
  const udpPort = opts.udpPort ?? DISCOVERY_PORT;
  const timeoutMs = opts.timeoutMs ?? 1200;
  const broadcastAddress = opts.broadcastAddress ?? "255.255.255.255";

  return new Promise((resolve) => {
    const socket = dgram.createSocket("udp4");
    const found = new Map<string, DiscoveredHub>();
    let settled = false;

    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        socket.close();
      } catch {
        // ignore
      }
      resolve(Array.from(found.values()));
    };

    const timer = setTimeout(finish, timeoutMs);
    timer.unref();

    socket.on("error", finish);

    socket.on("message", (msg) => {
      try {
        const parsed = JSON.parse(msg.toString("utf8")) as Partial<DiscoveryAnnouncement>;
        if (parsed.magic === "SWARMHUB_HERE_V2" && parsed.hubUrl && parsed.inviteCode) {
          found.set(parsed.hubUrl, {
            magic: "SWARMHUB_HERE_V2",
            sessionName: parsed.sessionName || "SwarmHub",
            hubUrl: parsed.hubUrl,
            inviteCode: parsed.inviteCode,
            repo: parsed.repo || "",
            connectivityMode: parsed.connectivityMode || "lan",
            workersOnline: Number(parsed.workersOnline ?? 0),
            hostOs: parsed.hostOs || "unknown",
            port: Number(parsed.port ?? 8787),
            discoveredAt: Date.now()
          });
        }
      } catch {
        // Ignore unrelated packets
      }
    });

    socket.bind(0, () => {
      try {
        socket.setBroadcast(true);
      } catch {
        // ignore
      }
      const probe = Buffer.from(PROBE_MAGIC, "utf8");
      socket.send(probe, udpPort, broadcastAddress, () => undefined);
      socket.send(probe, udpPort, "127.0.0.1", () => undefined);
    });
  });
}
