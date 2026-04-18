import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  _resetMemoryPluginState,
  registerMemoryGovernancePolicy,
  registerMemoryPersistObserver,
  registerMemoryPromotionPolicy,
  type MemoryLifecycleCandidate,
} from "../plugins/memory-state.js";
import { stageMemoryLifecycleCandidate } from "./pipeline.js";

const tempDirs: string[] = [];

function createCandidate(
  overrides: Partial<MemoryLifecycleCandidate> = {},
): MemoryLifecycleCandidate {
  return {
    id: "candidate-1",
    source: "test-source",
    agentId: "main",
    sessionKey: "agent:main:main",
    scope: {
      visibility: "shared",
      sessionKey: "agent:main:main",
    },
    memoryType: "long_term_fact",
    durability: "promotable",
    sensitivity: "normal",
    confidence: 0.82,
    text: "- Normalize memory into a single lifecycle pipeline.",
    evidence: ["derived from repeated requests"],
    tags: ["workflow"],
    createdAt: "2026-02-16T15:00:00.000Z",
    ...overrides,
  };
}

async function createTempWorkspace(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "memory-lifecycle-pipeline-"));
  tempDirs.push(dir);
  return dir;
}

beforeEach(() => {
  _resetMemoryPluginState();
});

afterEach(async () => {
  _resetMemoryPluginState();
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe("memory lifecycle pipeline", () => {
  it("stages promotable workflow candidates through inbox plus promotion ledger", async () => {
    const workspaceDir = await createTempWorkspace();
    const result = await stageMemoryLifecycleCandidate({
      workspaceDir,
      candidate: createCandidate(),
    });

    expect(result.governance.allowed).toBe(true);
    expect(result.persisted?.target.kind).toBe("candidate_inbox");
    expect(result.promotion.recommendedTarget).toBe("AGENTS.md");
    expect(result.promotion.requiresApproval).toBe(false);

    const inboxFiles = await fs.readdir(path.join(workspaceDir, "memory/inbox/2026-02-16"));
    expect(inboxFiles).toHaveLength(1);
    const inboxContent = await fs.readFile(
      path.join(workspaceDir, "memory/inbox/2026-02-16", inboxFiles[0]!),
      "utf-8",
    );
    expect(inboxContent).toContain('type: "steward-memory-candidate"');

    const promotionLedger = await fs.readFile(
      path.join(workspaceDir, "memory/promotions/2026-02-16.jsonl"),
      "utf-8",
    );
    expect(promotionLedger).toContain('"recommendedTarget":"AGENTS.md"');

    const safeOpsLedger = await fs.readFile(
      path.join(workspaceDir, "memory/ledgers/safe-ops.jsonl"),
      "utf-8",
    );
    expect(safeOpsLedger).toContain('"allowed":true');
  });

  it("blocks cross-scope writes from private memory into shared daily notes", async () => {
    const workspaceDir = await createTempWorkspace();
    const result = await stageMemoryLifecycleCandidate({
      workspaceDir,
      candidate: createCandidate({
        scope: {
          visibility: "private",
          channelId: "telegram",
          userId: "user-1",
          chatId: "user-1",
          sessionKey: "agent:main:telegram:direct:user-1",
        },
        durability: "durable",
        memoryType: "preference",
        metadata: {
          relativePath: "memory/2026-02-16.md",
        },
      }),
    });

    expect(result.governance.allowed).toBe(false);
    expect(result.persisted).toBeNull();
    expect(result.governance.blockedReasons).toContain(
      "private memory cannot persist to daily_note",
    );
    await expect(fs.access(path.join(workspaceDir, "memory/2026-02-16.md"))).rejects.toThrow();

    const safeOpsLedger = await fs.readFile(
      path.join(workspaceDir, "memory/ledgers/safe-ops.jsonl"),
      "utf-8",
    );
    expect(safeOpsLedger).toContain('"allowed":false');
  });

  it("rewrites secret_ref_only candidates into steward inbox notes", async () => {
    const workspaceDir = await createTempWorkspace();
    const result = await stageMemoryLifecycleCandidate({
      workspaceDir,
      candidate: createCandidate({
        durability: "durable",
        sensitivity: "secret_ref_only",
        metadata: {
          secretRef: "vault://customer/user-1/preference",
        },
      }),
    });

    expect(result.governance.allowed).toBe(true);
    expect(result.target.kind).toBe("candidate_inbox");
    expect(result.effectiveCandidate.text).toContain("vault://customer/user-1/preference");

    const inboxFiles = await fs.readdir(path.join(workspaceDir, "memory/inbox/2026-02-16"));
    const inboxContent = await fs.readFile(
      path.join(workspaceDir, "memory/inbox/2026-02-16", inboxFiles[0]!),
      "utf-8",
    );
    expect(inboxContent).toContain("Secret reference only.");
    expect(inboxContent).toContain("vault://customer/user-1/preference");
  });

  it("lets registered policies participate in governance and promotion", async () => {
    const workspaceDir = await createTempWorkspace();
    registerMemoryGovernancePolicy("memory-core", {
      evaluate: ({ candidate }) => ({
        allow: candidate?.source !== "blocked-source",
        reason: candidate?.source === "blocked-source" ? "blocked by plugin policy" : "ok",
      }),
    });
    registerMemoryPromotionPolicy("memory-core", {
      evaluate: ({ candidate }) => ({
        allow: true,
        target: candidate.tags?.includes("tooling") ? "TOOLS.md" : "MEMORY.md",
        reason: "plugin recommendation",
      }),
    });

    const blocked = await stageMemoryLifecycleCandidate({
      workspaceDir,
      candidate: createCandidate({
        source: "blocked-source",
        tags: ["tooling"],
      }),
    });
    expect(blocked.governance.allowed).toBe(false);
    expect(blocked.governance.blockedReasons).toContain("blocked by plugin policy");
    expect(blocked.promotion.recommendedTarget).toBe("TOOLS.md");

    const allowed = await stageMemoryLifecycleCandidate({
      workspaceDir,
      candidate: createCandidate({
        id: "candidate-2",
        source: "allowed-source",
        tags: ["tooling"],
      }),
    });
    expect(allowed.governance.allowed).toBe(true);
    expect(allowed.promotion.recommendedTarget).toBe("TOOLS.md");

    const promotionLedger = await fs.readFile(
      path.join(workspaceDir, "memory/promotions/2026-02-16.jsonl"),
      "utf-8",
    );
    expect(promotionLedger).toContain('"recommendedTarget":"TOOLS.md"');
  });

  it("prefers registered promotion policy targets over built-in fallback routing", async () => {
    const workspaceDir = await createTempWorkspace();
    registerMemoryPromotionPolicy("memory-core", {
      evaluate: () => ({
        allow: true,
        target: "MEMORY.md",
        reason: "plugin override target",
      }),
    });

    const result = await stageMemoryLifecycleCandidate({
      workspaceDir,
      candidate: createCandidate({
        tags: ["workflow"],
      }),
    });

    expect(result.promotion.recommendedTarget).toBe("MEMORY.md");
    expect(result.promotion.decisions).toEqual([
      expect.objectContaining({
        source: "plugin:memory-core",
        allow: true,
        target: "MEMORY.md",
      }),
    ]);
  });

  it("marks non-shared promotion targets as approval-required", async () => {
    const workspaceDir = await createTempWorkspace();
    const result = await stageMemoryLifecycleCandidate({
      workspaceDir,
      candidate: createCandidate({
        scope: {
          visibility: "private",
          channelId: "telegram",
          userId: "user-1",
          chatId: "user-1",
          sessionKey: "agent:main:telegram:direct:user-1",
        },
        memoryType: "preference",
        tags: ["style"],
      }),
    });

    expect(result.promotion.recommendedTarget).toBe("SOUL.md");
    expect(result.promotion.requiresApproval).toBe(true);
  });

  it("uses the effective memory policy to raise promotion confidence thresholds", async () => {
    const workspaceDir = await createTempWorkspace();
    await fs.mkdir(path.join(workspaceDir, "memory", "policies"), { recursive: true });
    await fs.writeFile(
      path.join(workspaceDir, "memory", "policies", "current.json"),
      JSON.stringify(
        {
          version: 1,
          updatedAt: "2026-02-16T15:30:00.000Z",
          promotion: {
            defaultMinimumConfidence: 0.7,
            nonSharedScopeMinimumConfidence: 0.7,
            targetMinimumConfidence: {
              "AGENTS.md": 0.9,
            },
            autoApplyCuratedTargets: {
              "MEMORY.md": true,
              "SOUL.md": true,
              "AGENTS.md": true,
              "TOOLS.md": true,
            },
          },
          recall: {
            preferCitationBoundGets: false,
          },
          evolution: {
            appliedRecommendationIds: [],
          },
        },
        null,
        2,
      ),
      "utf-8",
    );

    const result = await stageMemoryLifecycleCandidate({
      workspaceDir,
      candidate: createCandidate({
        confidence: 0.82,
        tags: ["workflow"],
      }),
    });

    expect(result.promotion.eligible).toBe(false);
    expect(result.promotion.recommendedTarget).toBeUndefined();
    expect(result.promotion.decisions[0]?.reason).toContain("0.90");
  });

  it("notifies registered persist observers after a successful write", async () => {
    const workspaceDir = await createTempWorkspace();
    const observed: string[] = [];
    registerMemoryPersistObserver("memory-core", {
      async observe(params) {
        observed.push(
          [
            params.effectiveCandidate.id,
            params.target.relativePath,
            params.persisted.target.relativePath,
          ].join("|"),
        );
      },
    });

    const result = await stageMemoryLifecycleCandidate({
      workspaceDir,
      candidate: createCandidate({
        durability: "durable",
        memoryType: "daily_note",
      }),
    });

    expect(result.persisted?.target.relativePath).toBe("memory/2026-02-16.md");
    expect(observed).toEqual(["candidate-1|memory/2026-02-16.md|memory/2026-02-16.md"]);
  });
});
