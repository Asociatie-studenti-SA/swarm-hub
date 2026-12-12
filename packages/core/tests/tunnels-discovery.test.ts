import { describe, expect, it } from "vitest";
import { scanLanHubs, startDiscoveryResponder } from "../src/discovery.js";
import { encodeInviteCode } from "../src/pairing.js";
import { buildSshLocalArgs, buildSshReverseArgs, detectNetworkInterfaces } from "../src/tunnels.js";

describe("Discovery & Tunnel Builders", () => {
  it("discovers running LAN hubs via UDP broadcast on localhost", async () => {
    const inviteCode = encodeInviteCode({
      hubUrl: "http://127.0.0.1:8787",
      pairingCode: "pair_udp_test",
      sessionName: "UDP Test Swarm",
      repo: "https://github.com/org/repo",
      mode: "lan"
    });

    // Bind ephemeral UDP port 0 so test never collides with a running Hub
    const responder = await startDiscoveryResponder(
      () => ({
        sessionName: "UDP Test Swarm",
        hubUrl: "http://127.0.0.1:8787",
        inviteCode,
        repo: "https://github.com/org/repo",
        connectivityMode: "lan",
        workersOnline: 2,
        port: 8787
      }),
      0
    );
    expect(responder).not.toBeNull();

    try {
      const hubs = await scanLanHubs({ udpPort: responder!.port, timeoutMs: 800 });
      expect(hubs.length).toBe(1);
      expect(hubs[0].sessionName).toBe("UDP Test Swarm");
      expect(hubs[0].workersOnline).toBe(2);
      expect(hubs[0].inviteCode).toBe(inviteCode);
    } finally {
      await responder!.close();
    }
  });

  it("constructs safe shell-free SSH -R and -L argv arrays and rejects malformed targets", () => {
    const rev = buildSshReverseArgs(
      {
        host: "relay.example.com",
        user: "ubuntu",
        port: 2222,
        keyPath: "/home/user/.ssh/id_ed25519",
        remoteBindHost: "0.0.0.0",
        remotePort: 9000
      },
      8787
    );
    expect(rev).toContain("-R");
    expect(rev).toContain("0.0.0.0:9000:127.0.0.1:8787");
    expect(rev).toContain("ubuntu@relay.example.com");

    const loc = buildSshLocalArgs(
      {
        sshConfigHost: "my-vps",
        remoteHubPort: 8787
      },
      51234
    );
    expect(loc).toContain("-L");
    expect(loc).toContain("127.0.0.1:51234:127.0.0.1:8787");
    expect(loc).toContain("my-vps");

    expect(() => buildSshLocalArgs({ host: "-oProxyCommand=evil" }, 51234)).toThrow();
  });

  it("classifies network interfaces cleanly", () => {
    const nets = detectNetworkInterfaces();
    expect(typeof nets.preferred).toBe("string");
    expect(Array.isArray(nets.lan)).toBe(true);
  });
});
