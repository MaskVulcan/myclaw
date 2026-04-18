import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { generateUnifiedMorningBrief } from "./morning-brief.js";

function writeFile(root: string, relativePath: string, content: string): void {
  const absolutePath = path.join(root, relativePath);
  fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
  fs.writeFileSync(absolutePath, content, "utf-8");
}

describe("generateUnifiedMorningBrief", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-04-17T07:30:00.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("writes a morning brief from digest-style highlights, actions, and project state", async () => {
    const root = fs.mkdtempSync(path.join(fs.realpathSync("/tmp"), "openclaw-morning-brief-"));
    try {
      writeFile(
        root,
        "memory/2026-04-17.md",
        [
          "# Daily Memory",
          "",
          "- Closed the recall scope bug.",
          "- Need to tighten promotion thresholds.",
        ].join("\n"),
      );
      writeFile(
        root,
        ".learnings/LEARNINGS.md",
        ["# Learnings", "", "- Prefer explicit project binding over inference."].join("\n"),
      );
      writeFile(
        root,
        "memory/meetings/action-items.jsonl",
        [
          JSON.stringify({
            title: "Review memory rollout",
            owner: "ops",
            dueAt: "2026-04-16",
            status: "open",
          }),
          JSON.stringify({
            title: "Publish morning brief artifact",
            owner: "ops",
            dueAt: "2026-04-17",
            status: "open",
          }),
        ].join("\n"),
      );
      writeFile(
        root,
        "memory/projects/apollo/state.json",
        JSON.stringify({
          title: "Apollo rollout",
          status: "blocked",
          summary: "waiting on migration review",
          blockers: ["migration review"],
          updatedAt: "2026-04-17T05:00:00.000Z",
        }),
      );
      writeFile(
        root,
        "memory/projects/zeus/state.json",
        JSON.stringify({
          title: "Zeus cleanup",
          status: "active",
          nextSteps: ["ship retention fix"],
          updatedAt: "2026-03-20T09:00:00.000Z",
        }),
      );
      writeFile(
        root,
        "memory/ledgers/write-feedback/2026-04-17.jsonl",
        [
          JSON.stringify({
            type: "memory-write-feedback",
            observedAt: "2026-04-17T06:55:00.000Z",
            title: "Captured blocker follow-up",
            action: "add",
            memoryType: "project_event",
            visibility: "project",
            projectId: "apollo",
            source: "openclaw-turn-capture",
            persistedPath: "memory/projects/apollo/events.jsonl",
          }),
        ].join("\n"),
      );

      const result = await generateUnifiedMorningBrief({ workspaceDir: root });

      expect(result.briefPath).toBe("memory/briefs/2026-04-17.md");
      expect(result.artifactPaths).toEqual(["memory/artifacts/morning-brief/2026-04-17.json"]);
      expect(result.ledgerPaths).toEqual(["memory/ledgers/morning-brief/2026-04-17.jsonl"]);
      expect(result.summary.digestHighlights).toBeGreaterThanOrEqual(3);
      expect(result.summary.overdueActionItems).toBe(1);
      expect(result.summary.dueTodayActionItems).toBe(1);
      expect(result.summary.blockedProjects).toBe(1);
      expect(result.summary.staleProjects).toBe(1);
      expect(result.summary.topPriorities).toBeGreaterThanOrEqual(3);
      expect(result.summary.memoryWriteHighlights).toBe(1);

      const brief = fs.readFileSync(path.join(root, result.briefPath), "utf-8");
      expect(brief).toContain("Morning Brief 2026-04-17");
      expect(brief).toContain("Review memory rollout");
      expect(brief).toContain("Apollo rollout");
      expect(brief).toContain("Memory Evolution");
      expect(brief).toContain("Captured blocker follow-up");
      expect(brief).toContain("Recommendations");

      const artifact = JSON.parse(
        fs.readFileSync(path.join(root, "memory/artifacts/morning-brief/2026-04-17.json"), "utf-8"),
      ) as {
        summary?: { blockedProjects?: number; memoryWriteHighlights?: number };
        topPriorities?: Array<{ kind?: string }>;
      };
      expect(artifact.summary?.blockedProjects).toBe(1);
      expect(artifact.summary?.memoryWriteHighlights).toBe(1);
      expect(artifact.topPriorities?.some((entry) => entry.kind === "overdue-action-item")).toBe(
        true,
      );

      const ledger = fs.readFileSync(
        path.join(root, "memory/ledgers/morning-brief/2026-04-17.jsonl"),
        "utf-8",
      );
      expect(ledger).toContain('"type":"memory-morning-brief"');

      const safeOps = fs.readFileSync(path.join(root, "memory/ledgers/safe-ops.jsonl"), "utf-8");
      expect(safeOps).toContain('"type":"memory-morning-brief"');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
