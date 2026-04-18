import { afterEach, describe, expect, it } from "vitest";
import {
  clearMemoryPluginState,
  registerMemoryCaptureProvider,
  registerMemoryGovernancePolicy,
  registerMemoryMaintenanceJob,
  registerMemoryPromotionPolicy,
} from "../plugins/memory-state.js";
import {
  evaluateRegisteredMemoryGovernancePolicies,
  evaluateRegisteredMemoryPromotionPolicies,
  runRegisteredMemoryMaintenanceJobById,
  runRegisteredMemoryCaptureProviders,
  runRegisteredMemoryMaintenanceJobs,
} from "./orchestrator.js";

const candidate = {
  id: "cand-1",
  source: "turn",
  scope: { visibility: "private" as const, userId: "u1" },
  memoryType: "preference" as const,
  durability: "durable" as const,
  sensitivity: "private" as const,
  confidence: 0.9,
  text: "Prefer concise answers",
  createdAt: "2026-04-15T00:00:00Z",
};

describe("memory lifecycle orchestrator", () => {
  afterEach(() => {
    clearMemoryPluginState();
  });

  it("runs registered capture providers in stable plugin order", async () => {
    registerMemoryCaptureProvider("z-plugin", {
      async capture() {
        return [{ ...candidate, id: "cand-z" }];
      },
    });
    registerMemoryCaptureProvider("a-plugin", {
      async capture() {
        return [{ ...candidate, id: "cand-a" }];
      },
    });

    await expect(runRegisteredMemoryCaptureProviders({ reason: "test" })).resolves.toEqual([
      {
        pluginId: "a-plugin",
        ok: true,
        candidates: [{ ...candidate, id: "cand-a" }],
      },
      {
        pluginId: "z-plugin",
        ok: true,
        candidates: [{ ...candidate, id: "cand-z" }],
      },
    ]);
  });

  it("captures provider failures without blocking later providers", async () => {
    registerMemoryCaptureProvider("broken", {
      async capture() {
        throw new Error("capture failed");
      },
    });
    registerMemoryCaptureProvider("working", {
      async capture() {
        return [{ ...candidate, id: "cand-ok" }];
      },
    });

    await expect(runRegisteredMemoryCaptureProviders({})).resolves.toEqual([
      {
        pluginId: "broken",
        ok: false,
        error: "capture failed",
        candidates: [],
      },
      {
        pluginId: "working",
        ok: true,
        candidates: [{ ...candidate, id: "cand-ok" }],
      },
    ]);
  });

  it("runs maintenance jobs and preserves job ids", async () => {
    registerMemoryMaintenanceJob("memory-core", {
      id: "archive",
      async run() {
        return { changed: true, summary: "archived" };
      },
    });

    await expect(runRegisteredMemoryMaintenanceJobs({ reason: "nightly" })).resolves.toEqual([
      {
        pluginId: "memory-core",
        jobId: "archive",
        ok: true,
        result: { changed: true, summary: "archived" },
      },
    ]);
  });

  it("runs only maintenance jobs matching the requested id", async () => {
    registerMemoryMaintenanceJob("memory-core", {
      id: "archive",
      async run() {
        return { changed: true, summary: "archived" };
      },
    });
    registerMemoryMaintenanceJob("memory-core", {
      id: "evaluate-memory",
      async run() {
        return { changed: false, summary: "evaluated" };
      },
    });

    await expect(
      runRegisteredMemoryMaintenanceJobById({
        reason: "nightly",
        jobId: "evaluate-memory",
      }),
    ).resolves.toEqual([
      {
        pluginId: "memory-core",
        jobId: "evaluate-memory",
        ok: true,
        result: { changed: false, summary: "evaluated" },
      },
    ]);
  });

  it("evaluates promotion and governance policies independently", async () => {
    registerMemoryPromotionPolicy("promoter", {
      evaluate() {
        return { allow: true, target: "memory" };
      },
    });
    registerMemoryGovernancePolicy("governor", {
      evaluate() {
        return { allow: false, reason: "private scope" };
      },
    });

    await expect(
      evaluateRegisteredMemoryPromotionPolicies({
        candidate,
      }),
    ).resolves.toEqual([
      {
        pluginId: "promoter",
        ok: true,
        decision: { allow: true, target: "memory" },
      },
    ]);

    await expect(
      evaluateRegisteredMemoryGovernancePolicies({
        operation: "promote",
        candidate,
      }),
    ).resolves.toEqual([
      {
        pluginId: "governor",
        ok: true,
        decision: { allow: false, reason: "private scope" },
      },
    ]);
  });
});
