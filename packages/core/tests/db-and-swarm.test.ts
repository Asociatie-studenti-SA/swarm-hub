import { describe, expect, it } from "vitest";
import { SwarmDatabase } from "../src/db.js";
import { SwarmEngine } from "../src/swarm.js";

describe("SwarmDatabase (node:sqlite) & SwarmEngine", () => {
  it("supports atomic transactions, nested savepoints, and rollback", () => {
    const db = new SwarmDatabase(":memory:");
    const engine = new SwarmEngine(db);

    const t1 = engine.createTask({
      title: "Build Auth",
      description: "Implement auth",
      owner_role: "backend",
      scope_paths: ["packages/auth/**"],
      priority: "HIGH",
      acceptance_criteria: ["Tests pass"]
    });
    expect(t1.ok).toBe(true);

    expect(() => {
      db.immediate(() => {
        engine.createTask({
          title: "Should Rollback",
          description: "Will fail",
          owner_role: "backend",
          scope_paths: ["packages/tmp/**"],
          priority: "LOW",
          acceptance_criteria: []
        });
        throw new Error("Simulated failure");
      });
    }).toThrow("Simulated failure");

    const tasks = engine.listTasks();
    expect(tasks.count).toBe(1);
    expect(tasks.tasks[0].title).toBe("Build Auth");
    db.close();
  });

  it("enforces overlapping glob locks, facts versioning, decisions, and KILL/FREEZE inbox priority", () => {
    const db = new SwarmDatabase(":memory:");
    const engine = new SwarmEngine(db, { agentTtlSeconds: 60, defaultLockTtlSeconds: 60 });

    engine.registerAgent({
      agent_id: "worker-a",
      laptop_id: "laptop-a",
      role: "backend",
      allowed_paths: ["packages/**"],
      capabilities: ["claude"],
      max_concurrent_tasks: 2
    });
    engine.registerAgent({
      agent_id: "worker-b",
      laptop_id: "laptop-b",
      role: "backend",
      allowed_paths: ["packages/**"],
      capabilities: ["gemini"],
      max_concurrent_tasks: 2
    });

    const lockA = engine.acquireLock({
      agent_id: "worker-a",
      paths: ["packages/core/**"],
      reason: "Working on core"
    });
    expect(lockA.ok).toBe(true);

    const lockBConflict = engine.acquireLock({
      agent_id: "worker-b",
      paths: ["packages/core/src/db.ts"],
      reason: "Conflicting edit"
    });
    expect(lockBConflict.ok).toBe(false);
    expect(lockBConflict.code).toBe("LOCK_CONFLICT");

    const fact = engine.setFact({
      agent_id: "orchestrator-host",
      namespace: "api",
      key: "port",
      value: 8787,
      rationale: "Default hub port"
    });
    expect(fact.facts_version).toBe(1);

    const dec = engine.askDecision({
      from_agent_id: "worker-a",
      target_role_or_agent: "orchestrator",
      questions: [{ id: 1, question: "Use JWT?", expected_format: "yes|no" }]
    });
    expect(dec.ok).toBe(true);
    const ans = engine.answerDecision({
      responder_id: "orchestrator-host",
      decision_id: dec.decision.decision_id,
      compact_answer: "1 yes"
    });
    expect(ans.ok).toBe(true);
    expect((ans as { decision: { parsed_answers: Record<string, string> } }).decision.parsed_answers["1"]).toBe("yes");

    engine.sendMessage({
      from_agent_id: "orchestrator-host",
      to: "ALL",
      priority: "INFO",
      subject: "Normal info",
      body: "Hello"
    });
    engine.killFeature({
      agent_id: "orchestrator-host",
      feature_or_task_id: "legacy-sync",
      reason: "Replaced",
      affected_paths: ["packages/legacy/**"]
    });
    engine.setContestState({
      agent_id: "orchestrator-host",
      is_frozen: true,
      announcement: "Feature freeze"
    });

    const inbox = engine.getInbox({ agent_id: "worker-a", unread_only: true, mark_read: false });
    expect(inbox.messages[0].priority).toBe("KILL_SIGNAL");
    expect(inbox.messages[1].priority).toBe("FREEZE");
    db.close();
  });
});
