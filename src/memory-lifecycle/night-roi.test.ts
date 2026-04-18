import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { evaluateNightWorkRoi } from "./night-roi.js";

function appendJsonLine(root: string, relativePath: string, value: unknown): void {
  const absolutePath = path.join(root, relativePath);
  fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
  const prefix =
    fs.existsSync(absolutePath) && fs.readFileSync(absolutePath, "utf-8").length > 0 ? "\n" : "";
  fs.appendFileSync(absolutePath, `${prefix}${JSON.stringify(value)}`, "utf-8");
}

describe("evaluateNightWorkRoi", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-04-17T12:00:00.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("summarizes safe-ops productivity into artifacts and a ledger", async () => {
    const root = fs.mkdtempSync(path.join(fs.realpathSync("/tmp"), "openclaw-night-roi-"));
    try {
      appendJsonLine(root, "memory/ledgers/safe-ops.jsonl", {
        type: "memory-daily-digest",
        createdAt: "2026-04-17T01:00:00.000Z",
        highlightCount: 3,
      });
      appendJsonLine(root, "memory/ledgers/safe-ops.jsonl", {
        type: "memory-archive-rollup",
        createdAt: "2026-04-17T02:00:00.000Z",
        archivedDailyNotes: 0,
        archivePaths: [],
      });
      appendJsonLine(root, "memory/ledgers/safe-ops.jsonl", {
        type: "memory-policy-applied",
        createdAt: "2026-04-17T03:00:00.000Z",
        changed: true,
        actionCount: 2,
      });
      appendJsonLine(root, "memory/ledgers/safe-ops.jsonl", {
        type: "memory-morning-brief",
        createdAt: "2026-04-17T03:30:00.000Z",
        priorityCount: 2,
        attentionCount: 1,
        recommendationCount: 1,
      });
      appendJsonLine(root, "memory/ledgers/safe-ops.jsonl", {
        type: "memory-freshness-heartbeat",
        createdAt: "2026-04-17T04:00:00.000Z",
        stalePlanes: 1,
        missingPlanes: 0,
        staleJobs: 0,
        missingJobs: 0,
        staleProjects: 0,
      });

      const result = await evaluateNightWorkRoi({ workspaceDir: root, lookbackDays: 7 });

      expect(result.lookbackDays).toBe(7);
      expect(result.totals.runCount).toBe(5);
      expect(result.totals.productiveRuns).toBe(4);
      expect(result.totals.neutralRuns).toBe(1);
      expect(result.totals.productivityRatio).toBe(0.8);
      expect(result.artifactPaths).toEqual([
        "memory/artifacts/night-roi/2026-04-17.json",
        "memory/artifacts/night-roi/2026-04-17.md",
      ]);
      expect(result.ledgerPaths).toEqual(["memory/ledgers/night-roi.jsonl"]);

      const archiveStats = result.jobStats.find((stats) => stats.type === "memory-archive-rollup");
      expect(archiveStats?.productiveRuns).toBe(0);
      expect(archiveStats?.neutralRuns).toBe(1);

      const morningBriefStats = result.jobStats.find(
        (stats) => stats.type === "memory-morning-brief",
      );
      expect(morningBriefStats?.productiveRuns).toBe(1);

      const artifactJson = JSON.parse(
        fs.readFileSync(path.join(root, "memory/artifacts/night-roi/2026-04-17.json"), "utf-8"),
      ) as { totals?: { productiveRuns?: number } };
      expect(artifactJson.totals?.productiveRuns).toBe(4);

      const artifactMd = fs.readFileSync(
        path.join(root, "memory/artifacts/night-roi/2026-04-17.md"),
        "utf-8",
      );
      expect(artifactMd).toContain("Night Work ROI 2026-04-17");
      expect(artifactMd).toContain("Morning brief");
      expect(artifactMd).toContain("Archive rollup");

      const roiLedger = fs.readFileSync(path.join(root, "memory/ledgers/night-roi.jsonl"), "utf-8");
      expect(roiLedger).toContain('"type":"memory-night-work-roi"');

      const safeOps = fs.readFileSync(path.join(root, "memory/ledgers/safe-ops.jsonl"), "utf-8");
      expect(safeOps).toContain('"type":"memory-night-work-roi"');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("includes memory write feedback as productive work in ROI summaries", async () => {
    const root = fs.mkdtempSync(path.join(fs.realpathSync("/tmp"), "openclaw-night-roi-write-"));
    try {
      appendJsonLine(root, "memory/ledgers/write-feedback/2026-04-17.jsonl", {
        type: "memory-write-feedback",
        observedAt: "2026-04-17T05:00:00.000Z",
        candidateId: "candidate-1",
        source: "openclaw-tool-capture",
        persistedPath: "memory/scopes/projects/apollo.md",
      });
      appendJsonLine(root, "memory/ledgers/write-feedback/2026-04-17.jsonl", {
        type: "memory-write-feedback",
        observedAt: "2026-04-17T05:30:00.000Z",
        candidateId: "candidate-2",
        source: "openclaw-turn-capture",
        persistedPath: "memory/scopes/projects/apollo.md",
      });

      const result = await evaluateNightWorkRoi({ workspaceDir: root, lookbackDays: 7 });

      expect(result.totals.runCount).toBe(2);
      expect(result.totals.productiveRuns).toBe(2);
      const writeStats = result.jobStats.find((stats) => stats.type === "memory-write-feedback");
      expect(writeStats).toMatchObject({
        label: "Memory writes",
        runCount: 2,
        productiveRuns: 2,
      });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
