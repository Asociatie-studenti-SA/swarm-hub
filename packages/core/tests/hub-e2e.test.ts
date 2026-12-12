import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createDefaultPipeline } from "../src/pipeline.js";
import { SwarmWorkerRunner } from "../src/runner.js";
import { startHubServer } from "../src/server.js";

describe("End-to-End Hub + Pairing + Worker Runner + Worktree + Log Streaming", () => {
  it("pairs a worker, dispatches an HMAC-signed job, runs in a git worktree, and streams logs to Hub", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "swarmhub-e2e-"));
    const originRepo = path.join(tmpRoot, "origin-repo");
    const workerWorkDir = path.join(tmpRoot, "worker-space");
    const mockCli = path.join(tmpRoot, "mock-agent.mjs");

    fs.mkdirSync(originRepo, { recursive: true });
    execFileSync("git", ["init", "-b", "main"], { cwd: originRepo });
    execFileSync("git", ["config", "user.email", "test@swarmhub.dev"], { cwd: originRepo });
    execFileSync("git", ["config", "user.name", "SwarmTest"], { cwd: originRepo });
    fs.writeFileSync(path.join(originRepo, "README.md"), "# Test Repo\n", "utf8");
    execFileSync("git", ["add", "."], { cwd: originRepo });
    execFileSync("git", ["commit", "-m", "init"], { cwd: originRepo });

    // Fast Node mock AI CLI that prints output and exits 0
    fs.writeFileSync(
      mockCli,
      `console.log("MOCK_CLI_RUNNING_IN_" + process.cwd()); console.log("SCORE: 9/10");`,
      "utf8"
    );

    const hub = await startHubServer({
      port: 0,
      dbPath: path.join(tmpRoot, "hub.db"),
      sessionName: "E2E Swarm",
      repoUrl: originRepo,
      localRepoPath: originRepo,
      pipeline: createDefaultPipeline("full-swarm"),
      connectivityMode: "lan",
      approvalPolicy: "manual",
      coreEntryPath: path.resolve("src/index.ts")
    });

    let runner: SwarmWorkerRunner | null = null;
    try {
      // 1. Worker requests pairing
      const pairRes = await fetch(`${hub.localUrl}/api/pair/request`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          pairing_code: hub.pairingCode,
          laptop_id: "worker-e2e",
          hostname: "worker-e2e",
          os: os.platform(),
          cpus: 4,
          total_ram_mb: 16384,
          free_ram_mb: 8192,
          detected_clis: ["custom"]
        })
      });
      const pairJson = (await pairRes.json()) as { request_id: string; status: string };
      expect(pairJson.status).toBe("PENDING");

      // 2. Host approves pairing
      const approveRes = await fetch(`${hub.localUrl}/api/pair/${pairJson.request_id}/approve`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${hub.adminToken}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({})
      });
      const approved = (await approveRes.json()) as {
        ok: boolean;
        pairing: { worker_token: string; hmac_secret: string; assigned_agent_id: string; assigned_role: string; allowed_paths: string[] };
      };
      expect(approved.ok).toBe(true);

      // 3. Start SwarmWorkerRunner with custom mock CLI
      runner = new SwarmWorkerRunner({
        hubUrl: hub.localUrl,
        workerToken: approved.pairing.worker_token,
        hmacSecret: approved.pairing.hmac_secret,
        agentId: approved.pairing.assigned_agent_id,
        laptopId: "worker-e2e",
        role: approved.pairing.assigned_role,
        allowedPaths: approved.pairing.allowed_paths,
        repoUrl: originRepo,
        workDir: workerWorkDir,
        cliAdapter: "custom",
        customCliCommand: `node "${mockCli}"`,
        coreEntryPath: path.resolve("src/index.ts"),
        pollIntervalMs: 300
      });
      await runner.start();

      // 4. Host creates a task and dispatches signed job
      const taskRes = hub.swarm.createTask({
        title: "E2E Task",
        description: "Verify runner execution",
        owner_role: approved.pairing.assigned_role,
        scope_paths: ["**"],
        priority: "HIGH",
        acceptance_criteria: []
      });
      const dispatched = hub.orchestrator.dispatchTask({
        taskId: taskRes.task.task_id
      });
      expect(dispatched.targetAgentId).toBe(approved.pairing.assigned_agent_id);

      // 5. Wait for job result message & streamed logs on Hub
      const deadline = Date.now() + 12000;
      let resultFound = false;
      while (Date.now() < deadline) {
        const inbox = hub.swarm.getInbox({ agent_id: "orchestrator-host", unread_only: false, mark_read: false });
        if (inbox.messages.some((m) => m.subject.startsWith(`RUN_RESULT ${dispatched.jobId} exit=0`))) {
          resultFound = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 200));
      }
      expect(resultFound).toBe(true);

      const logs = hub.swarm.listRunnerLogs({ jobId: dispatched.jobId });
      expect(logs.some((l) => l.line.includes("MOCK_CLI_RUNNING_IN_"))).toBe(true);
    } finally {
      if (runner) await runner.stop();
      await hub.close();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
