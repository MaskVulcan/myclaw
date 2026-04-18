import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { generateUnifiedDailyDigest } from "./digest.js";

function writeFile(root: string, relativePath: string, content: string): void {
  const absolutePath = path.join(root, relativePath);
  fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
  fs.writeFileSync(absolutePath, content, "utf-8");
}

describe("generateUnifiedDailyDigest", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-04-17T09:30:00.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("writes digest markdown, json artifact, and ledgers from available memory planes", async () => {
    const root = fs.mkdtempSync(path.join(fs.realpathSync("/tmp"), "openclaw-memory-digest-"));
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
          JSON.stringify({ title: "Review memory rollout", owner: "ops", due: "2026-04-18" }),
          JSON.stringify({ task: "Publish digest artifact", status: "open" }),
        ].join("\n"),
      );
      writeFile(
        root,
        "memory/projects/apollo/state.json",
        JSON.stringify({
          title: "Apollo",
          status: "active",
          blockers: ["wait for migration"],
          nextSteps: ["finish digest job"],
        }),
      );
      writeFile(
        root,
        "memory/corpus/product/manifest.jsonl",
        JSON.stringify({ title: "Unified memory spec", summary: "architecture baseline" }),
      );
      writeFile(
        root,
        "memory/ledgers/write-feedback/2026-04-17.jsonl",
        [
          JSON.stringify({
            type: "memory-write-feedback",
            observedAt: "2026-04-17T08:40:00.000Z",
            title: "Captured project rollout blocker",
            action: "add",
            memoryType: "project_event",
            visibility: "project",
            projectId: "apollo",
            source: "openclaw-tool-capture",
            persistedPath: "memory/projects/apollo/events.jsonl",
          }),
        ].join("\n"),
      );

      const result = await generateUnifiedDailyDigest({ workspaceDir: root });

      expect(result.digestPath).toBe("memory/digests/2026-04-17.md");
      expect(result.artifactPaths).toEqual(["memory/artifacts/digests/2026-04-17.json"]);
      expect(result.ledgerPaths).toEqual(["memory/ledgers/digests/2026-04-17.jsonl"]);
      expect(result.sectionCounts.narrativeHighlights).toBe(2);
      expect(result.sectionCounts.learningHighlights).toBe(1);
      expect(result.sectionCounts.meetingActionItems).toBe(2);
      expect(result.sectionCounts.projectHighlights).toBe(1);
      expect(result.sectionCounts.corpusHighlights).toBe(1);
      expect(result.sectionCounts.memoryWriteHighlights).toBe(1);

      const digest = fs.readFileSync(path.join(root, result.digestPath), "utf-8");
      expect(digest).toContain("Daily Digest 2026-04-17");
      expect(digest).toContain("Closed the recall scope bug.");
      expect(digest).toContain("Apollo | active");
      expect(digest).toContain("Memory Writes");
      expect(digest).toContain("Captured project rollout blocker");

      const artifact = JSON.parse(
        fs.readFileSync(path.join(root, "memory/artifacts/digests/2026-04-17.json"), "utf-8"),
      ) as { sectionCounts?: { meetingActionItems?: number; memoryWriteHighlights?: number } };
      expect(artifact.sectionCounts?.meetingActionItems).toBe(2);
      expect(artifact.sectionCounts?.memoryWriteHighlights).toBe(1);

      const ledger = fs.readFileSync(
        path.join(root, "memory/ledgers/digests/2026-04-17.jsonl"),
        "utf-8",
      );
      expect(ledger).toContain('"type":"memory-daily-digest"');

      const safeOps = fs.readFileSync(path.join(root, "memory/ledgers/safe-ops.jsonl"), "utf-8");
      expect(safeOps).toContain('"type":"memory-daily-digest"');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("falls back to latest project events when state snapshots are absent", async () => {
    const root = fs.mkdtempSync(
      path.join(fs.realpathSync("/tmp"), "openclaw-memory-digest-events-"),
    );
    try {
      writeFile(
        root,
        "memory/projects/apollo/events.jsonl",
        [
          JSON.stringify({
            id: "evt-1",
            type: "project_event",
            title: "Apollo rollout",
            status: "blocked",
            summary: "waiting on migration review",
          }),
        ].join("\n"),
      );

      const result = await generateUnifiedDailyDigest({ workspaceDir: root });
      expect(result.sectionCounts.projectHighlights).toBe(1);

      const digest = fs.readFileSync(path.join(root, result.digestPath), "utf-8");
      expect(digest).toContain("Apollo rollout | blocked | waiting on migration review");
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
