import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { generateUnifiedArchiveRollups } from "./archive.js";

function writeFile(root: string, relativePath: string, content: string): void {
  const absolutePath = path.join(root, relativePath);
  fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
  fs.writeFileSync(absolutePath, content, "utf-8");
}

describe("generateUnifiedArchiveRollups", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-04-17T09:30:00.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("writes monthly/yearly archive rollups, a json artifact, and ledgers", async () => {
    const root = fs.mkdtempSync(path.join(fs.realpathSync("/tmp"), "openclaw-memory-archive-"));
    try {
      writeFile(
        root,
        "memory/2025-12-20.md",
        [
          "# Daily Memory",
          "",
          "- Closed the 2025 migration track.",
          "- Captured holiday freeze decision.",
        ].join("\n"),
      );
      writeFile(
        root,
        "memory/2026-01-05.md",
        [
          "# Daily Memory",
          "",
          "- Started the unified memory rollout.",
          "- Archived old notes into monthly lanes.",
        ].join("\n"),
      );
      writeFile(
        root,
        "memory/2026-02-10.md",
        [
          "# Daily Memory",
          "",
          "- Promotion approvals now require confidence checks.",
          "- Reindexed structured supplements.",
        ].join("\n"),
      );
      writeFile(
        root,
        "memory/2026-03-01.md",
        [
          "# Daily Memory",
          "",
          "- Landed scoped project recall fixes.",
          "- Need archive summaries before digest.",
        ].join("\n"),
      );
      writeFile(
        root,
        "memory/2026-04-10.md",
        ["# Daily Memory", "", "- Keep this recent note at daily granularity."].join("\n"),
      );

      const result = await generateUnifiedArchiveRollups({ workspaceDir: root });

      expect(result.retainDailyDays).toBe(30);
      expect(result.archivedDailyNotes).toBe(4);
      expect(result.archivePaths).toEqual([
        "memory/archive/2025/12-summary.md",
        "memory/archive/2026/01-summary.md",
        "memory/archive/2026/02-summary.md",
        "memory/archive/2026/03-summary.md",
        "memory/archive/2025/2025-summary.md",
        "memory/archive/2026/2026-summary.md",
      ]);
      expect(result.artifactPaths).toEqual(["memory/artifacts/archive-rollups/2026-04-17.json"]);
      expect(result.ledgerPaths).toEqual(["memory/ledgers/archive-rollups/2026-04-17.jsonl"]);

      const monthly = fs.readFileSync(
        path.join(root, "memory/archive/2026/03-summary.md"),
        "utf-8",
      );
      expect(monthly).toContain("Monthly Archive Summary 2026-03");
      expect(monthly).toContain("scoped project recall fixes");
      expect(monthly).toContain("[[memory/2026-03-01]]");

      const yearly = fs.readFileSync(
        path.join(root, "memory/archive/2026/2026-summary.md"),
        "utf-8",
      );
      expect(yearly).toContain("Yearly Archive Summary 2026");
      expect(yearly).toContain("[[memory/archive/2026/01-summary]]");
      expect(yearly).toContain("Promotion approvals now require confidence checks.");

      expect(fs.existsSync(path.join(root, "memory/archive/2026/04-summary.md"))).toBe(false);

      const artifact = JSON.parse(
        fs.readFileSync(
          path.join(root, "memory/artifacts/archive-rollups/2026-04-17.json"),
          "utf-8",
        ),
      ) as { archivedDailyNotes?: number; monthlyRollups?: Array<{ periodId?: string }> };
      expect(artifact.archivedDailyNotes).toBe(4);
      expect(artifact.monthlyRollups?.map((rollup) => rollup.periodId)).toContain("2026-03");

      const ledger = fs.readFileSync(
        path.join(root, "memory/ledgers/archive-rollups/2026-04-17.jsonl"),
        "utf-8",
      );
      expect(ledger).toContain('"type":"memory-archive-rollup"');

      const safeOps = fs.readFileSync(path.join(root, "memory/ledgers/safe-ops.jsonl"), "utf-8");
      expect(safeOps).toContain('"type":"memory-archive-rollup"');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
