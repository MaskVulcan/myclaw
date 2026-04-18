import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { evaluateUnifiedMemoryFreshness } from "./freshness.js";

function writeFile(root: string, relativePath: string, content = "test"): string {
  const absolutePath = path.join(root, relativePath);
  fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
  fs.writeFileSync(absolutePath, content, "utf-8");
  return absolutePath;
}

function setDaysAgo(absolutePath: string, daysAgo: number): void {
  const value = new Date(Date.now() - daysAgo * 86_400_000);
  fs.utimesSync(absolutePath, value, value);
}

describe("evaluateUnifiedMemoryFreshness", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-04-17T12:00:00.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("writes freshness artifacts and flags stale planes, jobs, and projects", async () => {
    const root = fs.mkdtempSync(path.join(fs.realpathSync("/tmp"), "openclaw-memory-freshness-"));
    try {
      setDaysAgo(writeFile(root, "MEMORY.md"), 1);
      setDaysAgo(writeFile(root, "memory/2026-04-16.md"), 1);
      setDaysAgo(writeFile(root, "memory/scopes/projects/apollo.md"), 20);
      setDaysAgo(writeFile(root, "memory/projects/apollo/state.json", "{}\n"), 20);
      setDaysAgo(writeFile(root, "memory/projects/zeus/state.json", "{}\n"), 1);
      setDaysAgo(writeFile(root, "memory/promotions/2026-04-09.jsonl", "{}\n"), 8);
      setDaysAgo(writeFile(root, "memory/digests/2026-04-15.md"), 3);
      setDaysAgo(writeFile(root, "memory/steward/evaluations/2026-04-16.json", "{}\n"), 1);

      const result = await evaluateUnifiedMemoryFreshness({ workspaceDir: root });

      expect(result.artifactPaths).toEqual([
        "memory/artifacts/freshness-report.json",
        "memory/artifacts/freshness-report.md",
      ]);
      expect(result.ledgerPaths).toEqual(["memory/ledgers/freshness/2026-04-17.jsonl"]);

      const structuredProjects = result.planes.find((plane) => plane.id === "projects-structured");
      expect(structuredProjects?.state).toBe("fresh");

      const ontology = result.planes.find((plane) => plane.id === "ontology");
      expect(ontology?.state).toBe("missing");

      const digestJob = result.jobs.find((job) => job.id === "daily-digest");
      expect(digestJob?.state).toBe("stale");

      const morningBriefJob = result.jobs.find((job) => job.id === "morning-brief");
      expect(morningBriefJob?.state).toBe("missing");

      const promotionJob = result.jobs.find((job) => job.id === "promotion-review");
      expect(promotionJob?.state).toBe("stale");

      const apollo = result.projects.find((project) => project.projectId === "apollo");
      const zeus = result.projects.find((project) => project.projectId === "zeus");
      expect(apollo?.state).toBe("stale");
      expect(zeus?.state).toBe("fresh");

      const artifactJson = JSON.parse(
        fs.readFileSync(path.join(root, "memory/artifacts/freshness-report.json"), "utf-8"),
      ) as { summary?: { jobs?: { stale?: number } } };
      expect(artifactJson.summary?.jobs?.stale).toBeGreaterThanOrEqual(2);

      const artifactMd = fs.readFileSync(
        path.join(root, "memory/artifacts/freshness-report.md"),
        "utf-8",
      );
      expect(artifactMd).toContain("Memory Freshness Report");
      expect(artifactMd).toContain("apollo");

      const freshnessLedger = fs.readFileSync(
        path.join(root, "memory/ledgers/freshness/2026-04-17.jsonl"),
        "utf-8",
      );
      expect(freshnessLedger).toContain('"type":"memory-freshness-heartbeat"');

      const safeOpsLedger = fs.readFileSync(
        path.join(root, "memory/ledgers/safe-ops.jsonl"),
        "utf-8",
      );
      expect(safeOpsLedger).toContain('"type":"memory-freshness-heartbeat"');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
