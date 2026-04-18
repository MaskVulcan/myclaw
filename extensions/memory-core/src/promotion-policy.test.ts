import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { MemoryLifecycleCandidate } from "../../../src/plugins/memory-state.js";
import { evaluateMemoryCorePromotion } from "./promotion-policy.js";

const tempDirs: string[] = [];

function createCandidate(
  overrides: Partial<MemoryLifecycleCandidate> = {},
): MemoryLifecycleCandidate {
  return {
    id: "candidate-1",
    source: "test-source",
    agentId: "main",
    workspaceDir: "/tmp/workspace",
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
    tags: ["workflow"],
    createdAt: "2026-02-16T15:00:00.000Z",
    ...overrides,
  };
}

async function createTempWorkspace(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "memory-core-promotion-policy-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe("memoryCorePromotionPolicy", () => {
  it("maps workflow memory to AGENTS.md", () => {
    const result = evaluateMemoryCorePromotion({
      candidate: createCandidate({
        workspaceDir: undefined,
        tags: ["workflow"],
      }),
    });

    expect(result.allow).toBe(true);
    expect(result.target).toBe("AGENTS.md");
  });

  it("maps preference memory to SOUL.md", () => {
    const result = evaluateMemoryCorePromotion({
      candidate: createCandidate({
        workspaceDir: undefined,
        memoryType: "preference",
        tags: ["style"],
      }),
    });

    expect(result.allow).toBe(true);
    expect(result.target).toBe("SOUL.md");
  });

  it("uses effective policy thresholds when workspace policy exists", async () => {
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

    const result = evaluateMemoryCorePromotion({
      candidate: createCandidate({
        workspaceDir,
        confidence: 0.82,
        tags: ["workflow"],
      }),
    });

    expect(result.allow).toBe(false);
    expect(result.target).toBeUndefined();
    expect(result.reason).toContain("0.90");
  });
});
