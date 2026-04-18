import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { evaluateUnifiedMemoryEvolution } from "./evaluate.js";

const tempDirs: string[] = [];

async function createTempWorkspace(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "memory-evaluate-"));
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

describe("evaluateUnifiedMemoryEvolution", () => {
  it("builds an evaluation snapshot and policy recommendations from lifecycle ledgers", async () => {
    const workspaceDir = await createTempWorkspace();
    await appendJsonLines(
      path.join(workspaceDir, "memory/ledgers/recall-feedback/2026-04-16.jsonl"),
      [
        {
          type: "memory-recall-feedback",
          action: "search",
          createdAt: "2026-04-16T10:00:00.000Z",
          query: "user preferences",
          scopeBlockedCount: 1,
          resultCount: 1,
          results: [{ path: "memory/scopes/users/wechat/user-1.md" }],
        },
        {
          type: "memory-recall-feedback",
          action: "search",
          createdAt: "2026-04-16T10:05:00.000Z",
          query: "user preferences again",
          scopeBlockedCount: 1,
          resultCount: 1,
          results: [{ path: "memory/scopes/users/wechat/user-1.md" }],
        },
        {
          type: "memory-recall-feedback",
          action: "search",
          createdAt: "2026-04-16T10:10:00.000Z",
          query: "user preference third pass",
          resultCount: 1,
          results: [{ path: "memory/scopes/users/wechat/user-1.md" }],
        },
        {
          type: "memory-recall-feedback",
          action: "search",
          createdAt: "2026-04-16T10:11:00.000Z",
          disabled: true,
          unavailable: true,
          query: "workflow memory",
          resultCount: 0,
          results: [],
        },
        {
          type: "memory-recall-feedback",
          action: "get",
          createdAt: "2026-04-16T10:15:00.000Z",
          requestPath: "memory/2026-04-01.md",
          returnedPath: "memory/2026-04-01.md",
          empty: true,
          scopeBlocked: true,
        },
        {
          type: "memory-recall-feedback",
          action: "get",
          createdAt: "2026-04-16T10:16:00.000Z",
          requestPath: "memory/2026-04-02.md",
          returnedPath: "memory/2026-04-02.md",
          empty: true,
        },
        {
          type: "memory-recall-feedback",
          action: "get",
          createdAt: "2026-04-16T10:17:00.000Z",
          requestPath: "memory/2026-04-03.md",
          returnedPath: "memory/2026-04-03.md",
          empty: false,
        },
      ],
    );
    await appendJsonLines(path.join(workspaceDir, "memory/promotions/2026-04-16.jsonl"), [
      {
        type: "memory-promotion-apply",
        createdAt: "2026-04-16T09:00:00.000Z",
        candidateId: "candidate-1",
        target: "AGENTS.md",
        status: "promoted",
      },
      {
        type: "memory-promotion-apply",
        createdAt: "2026-04-16T09:01:00.000Z",
        candidateId: "candidate-2",
        target: "AGENTS.md",
        status: "promoted",
      },
      {
        type: "memory-promotion-apply",
        createdAt: "2026-04-16T09:02:00.000Z",
        candidateId: "candidate-3",
        target: "SOUL.md",
        status: "pending_approval",
      },
      {
        type: "memory-promotion-apply",
        createdAt: "2026-04-16T09:03:00.000Z",
        candidateId: "candidate-4",
        target: "SOUL.md",
        status: "pending_approval",
      },
    ]);
    await appendJsonLines(path.join(workspaceDir, "memory/ledgers/curated-consolidation.jsonl"), [
      {
        type: "memory-curated-consolidation",
        createdAt: "2026-04-16T09:10:00.000Z",
        target: "AGENTS.md",
      },
    ]);

    const result = await evaluateUnifiedMemoryEvolution({
      workspaceDir,
      lookbackDays: 14,
    });

    expect(result.totals.searches).toBe(4);
    expect(result.totals.gets).toBe(3);
    expect(result.totals.disabledSearches).toBe(1);
    expect(result.totals.unavailableSearches).toBe(1);
    expect(result.totals.emptyGets).toBe(2);
    expect(result.totals.crossScopeBlockedSearchResults).toBe(2);
    expect(result.totals.crossScopeBlockedGets).toBe(1);
    expect(result.totals.crossScopeBlockCount).toBe(3);
    expect(result.totals.promotedCandidates).toBe(2);
    expect(result.totals.pendingApprovalCandidates).toBe(2);

    const privateScope = result.scopeStats.find((entry) => entry.scope === "private");
    expect(privateScope).toMatchObject({
      searchHits: 3,
      getHits: 0,
    });
    const dailyScope = result.scopeStats.find((entry) => entry.scope === "shared_daily");
    expect(dailyScope).toMatchObject({
      searchHits: 0,
      getHits: 3,
    });

    const agentsTarget = result.curatedTargets.find((entry) => entry.target === "AGENTS.md");
    expect(agentsTarget).toMatchObject({
      promotedCount: 2,
      searchHits: 0,
      getHits: 0,
      consolidationWrites: 1,
      stalePromotions: true,
    });

    expect(result.recommendations.map((entry) => entry.id)).toEqual(
      expect.arrayContaining([
        "recall-availability-degraded",
        "recall-empty-get-rate-high",
        "cross-scope-blocking-active",
        "promotion-approval-backlog",
        "scope-private-dominates-recall",
        "stale-curated-agents-md",
      ]),
    );

    const snapshot = JSON.parse(
      await fs.readFile(path.join(workspaceDir, result.snapshotPath), "utf-8"),
    ) as { recommendations?: Array<{ id?: string }> };
    expect(snapshot.recommendations?.map((entry) => entry.id)).toContain(
      "promotion-approval-backlog",
    );

    const policyLedger = await fs.readFile(
      path.join(workspaceDir, result.ledgerPaths[0] ?? ""),
      "utf-8",
    );
    expect(policyLedger).toContain('"type":"memory-policy-adjustment-suggestions"');
  });

  it("ignores records outside the configured lookback window", async () => {
    const workspaceDir = await createTempWorkspace();
    await appendJsonLines(path.join(workspaceDir, "memory/promotions/2026-03-01.jsonl"), [
      {
        type: "memory-promotion-apply",
        createdAt: "2026-03-01T09:00:00.000Z",
        candidateId: "candidate-old",
        target: "AGENTS.md",
        status: "promoted",
      },
    ]);

    const result = await evaluateUnifiedMemoryEvolution({
      workspaceDir,
      lookbackDays: 7,
    });

    expect(result.totals.promotedCandidates).toBe(0);
    expect(result.recommendations).toEqual([]);
  });

  it("uses memory write feedback to detect write-heavy scopes without recall usage", async () => {
    const workspaceDir = await createTempWorkspace();
    await appendJsonLines(
      path.join(workspaceDir, "memory/ledgers/write-feedback/2026-04-16.jsonl"),
      [
        {
          type: "memory-write-feedback",
          observedAt: "2026-04-16T09:00:00.000Z",
          candidateId: "tool-candidate-1",
          source: "openclaw-tool-capture",
          memoryType: "safe_ops_event",
          visibility: "project",
          target: "memory/scopes/projects/apollo.md",
          persistedPath: "memory/scopes/projects/apollo.md",
        },
        {
          type: "memory-write-feedback",
          observedAt: "2026-04-16T09:10:00.000Z",
          candidateId: "tool-candidate-2",
          source: "openclaw-tool-capture",
          memoryType: "project_event",
          visibility: "project",
          target: "memory/projects/apollo/events.jsonl",
          persistedPath: "memory/projects/apollo/events.jsonl",
        },
        {
          type: "memory-write-feedback",
          observedAt: "2026-04-16T09:20:00.000Z",
          candidateId: "turn-candidate-1",
          source: "openclaw-turn-capture",
          memoryType: "constraint",
          visibility: "project",
          target: "memory/scopes/projects/apollo.md",
          persistedPath: "memory/scopes/projects/apollo.md",
        },
      ],
    );

    const result = await evaluateUnifiedMemoryEvolution({
      workspaceDir,
      lookbackDays: 14,
    });

    expect(result.totals.memoryWrites).toBe(3);
    expect(result.totals.projectWrites).toBe(2);
    expect(result.totals.toolCaptureWrites).toBe(2);
    const projectScope = result.scopeStats.find((entry) => entry.scope === "project");
    const otherScope = result.scopeStats.find((entry) => entry.scope === "other");
    expect(projectScope?.writeCount).toBe(2);
    expect(otherScope?.writeCount).toBe(1);
    expect(result.recommendations.map((entry) => entry.id)).toEqual(
      expect.arrayContaining(["memory-writes-without-recall-feedback"]),
    );
  });
});
