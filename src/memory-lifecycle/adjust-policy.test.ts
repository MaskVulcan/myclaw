import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { adjustUnifiedMemoryPolicy } from "./adjust-policy.js";

const tempDirs: string[] = [];

async function createTempWorkspace(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "memory-adjust-policy-"));
  tempDirs.push(dir);
  return dir;
}

async function appendJsonLines(filePath: string, rows: unknown[]): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.appendFile(filePath, rows.map((row) => JSON.stringify(row)).join("\n") + "\n", "utf-8");
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-04-16T12:00:00.000Z"));
});

afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe("adjustUnifiedMemoryPolicy", () => {
  it("materializes policy changes from the latest evaluation recommendations", async () => {
    const workspaceDir = await createTempWorkspace();
    await appendJsonLines(
      path.join(workspaceDir, "memory/ledgers/policy-adjustments/2026-04-16.jsonl"),
      [
        {
          type: "memory-policy-adjustment-suggestions",
          createdAt: "2026-04-16T11:00:00.000Z",
          recommendations: [
            {
              id: "recall-availability-degraded",
              category: "availability",
              severity: "action",
              summary: "recall degraded",
              rationale: "provider unstable",
              suggestedAction: "disable auto apply",
              metrics: {},
            },
            {
              id: "promotion-approval-backlog",
              category: "approval",
              severity: "review",
              summary: "approval backlog",
              rationale: "too many pending approvals",
              suggestedAction: "raise non-shared threshold",
              metrics: {},
            },
            {
              id: "stale-curated-agents-md",
              category: "promotion",
              severity: "review",
              summary: "AGENTS stale",
              rationale: "not recalled",
              suggestedAction: "raise AGENTS threshold",
              metrics: {
                target: "AGENTS.md",
              },
            },
            {
              id: "recall-empty-get-rate-high",
              category: "recall",
              severity: "review",
              summary: "empty gets high",
              rationale: "bad recall flow",
              suggestedAction: "prefer citation bound gets",
              metrics: {},
            },
          ],
        },
      ],
    );

    const result = await adjustUnifiedMemoryPolicy({
      workspaceDir,
    });

    expect(result.changed).toBe(true);
    expect(result.alreadyApplied).toBe(false);
    expect(result.appliedActions.map((action) => action.path)).toEqual(
      expect.arrayContaining([
        "promotion.autoApplyCuratedTargets.MEMORY.md",
        "promotion.autoApplyCuratedTargets.SOUL.md",
        "promotion.autoApplyCuratedTargets.AGENTS.md",
        "promotion.autoApplyCuratedTargets.TOOLS.md",
        "promotion.nonSharedScopeMinimumConfidence",
        "promotion.targetMinimumConfidence.AGENTS.md",
        "recall.preferCitationBoundGets",
      ]),
    );

    const policy = JSON.parse(
      await fs.readFile(path.join(workspaceDir, "memory/policies/current.json"), "utf-8"),
    ) as {
      promotion?: {
        nonSharedScopeMinimumConfidence?: number;
        targetMinimumConfidence?: Record<string, number>;
        autoApplyCuratedTargets?: Record<string, boolean>;
      };
      recall?: { preferCitationBoundGets?: boolean };
      evolution?: { lastAdjustmentSource?: string };
    };
    expect(policy.promotion?.nonSharedScopeMinimumConfidence).toBe(0.82);
    expect(policy.promotion?.targetMinimumConfidence?.["AGENTS.md"]).toBe(0.75);
    expect(policy.promotion?.autoApplyCuratedTargets?.["AGENTS.md"]).toBe(false);
    expect(policy.recall?.preferCitationBoundGets).toBe(true);
    expect(policy.evolution?.lastAdjustmentSource).toBe("2026-04-16T11:00:00.000Z");
  });

  it("does not reapply the same evaluation source twice", async () => {
    const workspaceDir = await createTempWorkspace();
    await appendJsonLines(
      path.join(workspaceDir, "memory/ledgers/policy-adjustments/2026-04-16.jsonl"),
      [
        {
          type: "memory-policy-adjustment-suggestions",
          createdAt: "2026-04-16T11:00:00.000Z",
          recommendations: [
            {
              id: "stale-curated-agents-md",
              category: "promotion",
              severity: "review",
              summary: "AGENTS stale",
              rationale: "not recalled",
              suggestedAction: "raise AGENTS threshold",
              metrics: {
                target: "AGENTS.md",
              },
            },
          ],
        },
      ],
    );

    const first = await adjustUnifiedMemoryPolicy({ workspaceDir });
    const second = await adjustUnifiedMemoryPolicy({ workspaceDir });

    expect(first.appliedActions.length).toBe(1);
    expect(second.alreadyApplied).toBe(true);
    expect(second.appliedActions).toEqual([]);
  });

  it("tightens promotion and project recall policy when write feedback shows no downstream recall", async () => {
    const workspaceDir = await createTempWorkspace();
    await appendJsonLines(
      path.join(workspaceDir, "memory/ledgers/policy-adjustments/2026-04-16.jsonl"),
      [
        {
          type: "memory-policy-adjustment-suggestions",
          createdAt: "2026-04-16T11:00:00.000Z",
          recommendations: [
            {
              id: "memory-writes-without-recall-feedback",
              category: "recall",
              severity: "review",
              summary: "writes accumulating without recall",
              rationale: "write-heavy memory with no downstream search/get",
              suggestedAction: "raise promotion floor",
              metrics: {
                memoryWrites: 4,
              },
            },
            {
              id: "project-writes-without-project-recall",
              category: "scope",
              severity: "review",
              summary: "project writes have no project recall",
              rationale: "project memory is written but not searched",
              suggestedAction: "prefer project scoped recall",
              metrics: {
                projectWrites: 3,
              },
            },
          ],
        },
      ],
    );

    const result = await adjustUnifiedMemoryPolicy({ workspaceDir });

    expect(result.changed).toBe(true);
    expect(result.appliedActions.map((action) => action.path)).toEqual(
      expect.arrayContaining([
        "promotion.defaultMinimumConfidence",
        "promotion.nonSharedScopeMinimumConfidence",
        "recall.preferProjectScopedSearch",
      ]),
    );

    const policy = JSON.parse(
      await fs.readFile(path.join(workspaceDir, "memory/policies/current.json"), "utf-8"),
    ) as {
      promotion?: {
        defaultMinimumConfidence?: number;
        nonSharedScopeMinimumConfidence?: number;
      };
      recall?: { preferProjectScopedSearch?: boolean };
    };
    expect(policy.promotion?.defaultMinimumConfidence).toBe(0.76);
    expect(policy.promotion?.nonSharedScopeMinimumConfidence).toBe(0.8);
    expect(policy.recall?.preferProjectScopedSearch).toBe(true);
  });
});
