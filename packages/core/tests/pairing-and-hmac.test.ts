import { describe, expect, it } from "vitest";
import { SwarmDatabase } from "../src/db.js";
import { decodeInviteCode, encodeInviteCode, signJobPayload, verifyJobSignature } from "../src/pairing.js";
import { startHubServer } from "../src/server.js";
import { SwarmEngine } from "../src/swarm.js";
import { createDefaultPipeline } from "../src/pipeline.js";

describe("Pairing, Invite Codes & Per-Worker HMAC Security", () => {
  it("encodes and decodes single-string invite codes without exposing admin/HMAC secrets", () => {
    const code = encodeInviteCode({
      hubUrl: "https://swarm-demo.trycloudflare.com/",
      pairingCode: "pair_public_123",
      sessionName: "Hackathon Team",
      repo: "https://github.com/Asociatie-studenti-SA/swarm-hub",
      mode: "cloudflare"
    });
    expect(code.startsWith("swarmhub_")).toBe(true);
    const decoded = decodeInviteCode(code);
    expect(decoded.hubUrl).toBe("https://swarm-demo.trycloudflare.com");
    expect(decoded.pairingCode).toBe("pair_public_123");
    expect(decoded.sessionName).toBe("Hackathon Team");
    expect(decoded.mode).toBe("cloudflare");
  });

  it("signs and verifies RUN_PROMPT payloads with timing-safe HMAC and rejects tampering", () => {
    const secret = "shmac_worker_secret_1";
    const payload = {
      jobId: "JOB-1",
      agentId: "frontend-laptop1",
      model: "claude-sonnet-4",
      role: "frontend",
      paths: ["apps/**"],
      prompt: "Build landing page"
    };
    const sig = signJobPayload(secret, payload);
    expect(verifyJobSignature(secret, payload, sig)).toBe(true);
    expect(verifyJobSignature(secret, { ...payload, prompt: "Tampered prompt" }, sig)).toBe(false);
    expect(verifyJobSignature("shmac_other_worker", payload, sig)).toBe(false);
  });

  it("enforces manual approval and 6-digit PIN auto-approval on the Hub", async () => {
    const hub = await startHubServer({
      port: 0,
      dbPath: ":memory:",
      sessionName: "PinTest",
      repoUrl: "https://github.com/org/repo",
      pipeline: createDefaultPipeline("fast-mode"),
      connectivityMode: "lan",
      approvalPolicy: "pin",
      pin: "482910",
      coreEntryPath: "/tmp/core.js"
    });

    try {
      // Wrong PIN fails
      const badPin = await fetch(`${hub.localUrl}/api/pair/request`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          pairing_code: hub.pairingCode,
          laptop_id: "laptop-2",
          hostname: "laptop-2",
          os: "linux",
          cpus: 8,
          total_ram_mb: 16384,
          free_ram_mb: 8192,
          detected_clis: ["claude"],
          pin: "000000"
        })
      });
      expect(badPin.status).toBe(403);

      // Correct PIN auto-approves with unique worker_token & hmac_secret
      const goodPin = await fetch(`${hub.localUrl}/api/pair/request`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          pairing_code: hub.pairingCode,
          laptop_id: "laptop-2",
          hostname: "laptop-2",
          os: "linux",
          cpus: 8,
          total_ram_mb: 16384,
          free_ram_mb: 8192,
          detected_clis: ["claude"],
          pin: "482910"
        })
      });
      expect(goodPin.status).toBe(200);
      const data = (await goodPin.json()) as {
        ok: boolean;
        status: string;
        worker_token: string;
        hmac_secret: string;
      };
      expect(data.ok).toBe(true);
      expect(data.status).toBe("APPROVED");
      expect(data.worker_token.startsWith("swk_")).toBe(true);
      expect(data.hmac_secret.startsWith("shmac_")).toBe(true);
    } finally {
      await hub.close();
    }
  });

  it("supports manual approval and rejection transitions in DB", () => {
    const db = new SwarmDatabase(":memory:");
    const engine = new SwarmEngine(db);
    const req1 = engine.createPairingRequest({
      laptop_id: "win-box",
      hostname: "WIN-BOX",
      os: "win32",
      cpus: 12,
      total_ram_mb: 32768,
      free_ram_mb: 16000,
      detected_clis: ["kiro-cli"]
    });
    expect(req1.status).toBe("PENDING");
    const approved = engine.approvePairingRequest(req1.request_id);
    expect(approved.status).toBe("APPROVED");
    expect(approved.assigned_agent_id).toContain("win-box");

    const req2 = engine.createPairingRequest({
      laptop_id: "rogue",
      hostname: "rogue",
      os: "linux",
      cpus: 4,
      total_ram_mb: 8192,
      free_ram_mb: 2048,
      detected_clis: []
    });
    const rejected = engine.rejectPairingRequest(req2.request_id, "Unknown device");
    expect(rejected.status).toBe("REJECTED");
    expect(rejected.rejection_reason).toBe("Unknown device");
    db.close();
  });
});
