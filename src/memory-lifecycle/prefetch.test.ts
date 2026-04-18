import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildUnifiedMemoryPrefetchContextFiles,
  queueUnifiedMemoryPrefetchContextFiles,
  resolveUnifiedMemoryPrefetchContextFiles,
} from "./prefetch.js";
import { resolveMemoryLifecycleSessionScopeRelativePath } from "./staging.js";

function writeFile(root: string, relativePath: string, content: string): void {
  const absolutePath = path.join(root, relativePath);
  fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
  fs.writeFileSync(absolutePath, content, "utf-8");
}

describe("buildUnifiedMemoryPrefetchContextFiles", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-04-19T08:00:00.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("builds a concise generated prefetch context from project, session, and daily memory", () => {
    const root = fs.mkdtempSync(path.join(fs.realpathSync("/tmp"), "openclaw-memory-prefetch-"));
    try {
      writeFile(
        root,
        "memory/2026-04-19.md",
        [
          "# Daily Memory",
          "",
          "- Closed the recall issue.",
          "- Need to review the migration blocker.",
        ].join("\n"),
      );
      writeFile(
        root,
        "memory/2026-04-18.md",
        ["# Daily Memory", "", "- Yesterday carryover item."].join("\n"),
      );
      writeFile(
        root,
        ".learnings/LEARNINGS.md",
        ["# Learnings", "", "- Prefer project-scoped memory before shared promotion."].join("\n"),
      );
      writeFile(
        root,
        "memory/scopes/projects/apollo.md",
        ["# Apollo Scope", "", "- Migration review is still blocking rollout."].join("\n"),
      );
      writeFile(
        root,
        resolveMemoryLifecycleSessionScopeRelativePath("agent:main:telegram:direct:user-1"),
        ["# Session Scope", "", "- User prefers short status updates."].join("\n"),
      );
      writeFile(
        root,
        "memory/projects/apollo/state.json",
        JSON.stringify({
          title: "Apollo rollout",
          status: "blocked",
          blockers: ["waiting on migration review"],
          nextSteps: ["finalize migration plan"],
          updatedAt: "2026-04-19T06:00:00.000Z",
        }),
      );
      writeFile(
        root,
        "memory/meetings/action-items.jsonl",
        [
          JSON.stringify({
            title: "Finalize migration plan",
            dueAt: "2026-04-19",
            status: "open",
          }),
        ].join("\n"),
      );
      writeFile(
        root,
        "memory/policies/current.json",
        JSON.stringify({
          version: 1,
          updatedAt: "2026-04-19T07:00:00.000Z",
          promotion: {
            defaultMinimumConfidence: 0.76,
            nonSharedScopeMinimumConfidence: 0.8,
            targetMinimumConfidence: {},
            autoApplyCuratedTargets: {
              "MEMORY.md": true,
              "SOUL.md": true,
              "AGENTS.md": true,
              "TOOLS.md": true,
            },
          },
          recall: {
            preferCitationBoundGets: true,
            preferProjectScopedSearch: true,
          },
          evolution: {
            appliedRecommendationIds: [],
          },
        }),
      );

      const result = buildUnifiedMemoryPrefetchContextFiles({
        workspaceDir: root,
        sessionKey: "agent:main:telegram:direct:user-1",
        activeProjectId: "apollo",
      });

      expect(result).toHaveLength(1);
      expect(result[0]?.path).toBe("memory/prefetch/current.md");
      expect(result[0]?.content).toContain("Memory Prefetch");
      expect(result[0]?.content).toContain("Recall policy prefers project-scoped search");
      expect(result[0]?.content).toContain("Apollo rollout | blocked");
      expect(result[0]?.content).toContain("Migration review is still blocking rollout.");
      expect(result[0]?.content).toContain("Closed the recall issue.");
      expect(result[0]?.content).toContain("Prefer project-scoped memory before shared promotion.");
      expect(result[0]?.content).toContain("Finalize migration plan");
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("queues reusable prefetch artifacts and serves fresh matching cache", async () => {
    const root = fs.mkdtempSync(path.join(fs.realpathSync("/tmp"), "openclaw-memory-prefetch-"));
    try {
      writeFile(
        root,
        "memory/2026-04-19.md",
        [
          "# Daily Memory",
          "",
          "- Closed the recall issue.",
          "- Need to review the migration blocker.",
        ].join("\n"),
      );
      writeFile(
        root,
        ".learnings/LEARNINGS.md",
        ["# Learnings", "", "- Prefer project-scoped memory before shared promotion."].join("\n"),
      );
      writeFile(
        root,
        "memory/scopes/projects/apollo.md",
        ["# Apollo Scope", "", "- Migration review is still blocking rollout."].join("\n"),
      );
      writeFile(
        root,
        resolveMemoryLifecycleSessionScopeRelativePath("agent:main:telegram:direct:user-1"),
        ["# Session Scope", "", "- User prefers short status updates."].join("\n"),
      );

      await queueUnifiedMemoryPrefetchContextFiles({
        workspaceDir: root,
        sessionKey: "agent:main:telegram:direct:user-1",
        activeProjectId: "apollo",
        reason: "session_start",
      });
      await queueUnifiedMemoryPrefetchContextFiles({
        workspaceDir: root,
        sessionKey: "agent:main:telegram:direct:user-1",
        activeProjectId: "apollo",
        reason: "bootstrap",
      });

      writeFile(root, "memory/2026-04-19.md", "# Daily Memory\n\n- replaced\n");
      writeFile(root, "memory/scopes/projects/apollo.md", "# Apollo Scope\n\n- replaced\n");
      writeFile(root, ".learnings/LEARNINGS.md", "# Learnings\n\n- replaced\n");

      const result = resolveUnifiedMemoryPrefetchContextFiles({
        workspaceDir: root,
        sessionKey: "agent:main:telegram:direct:user-1",
        activeProjectId: "apollo",
        maxChars: 1_000,
      });

      expect(result).toHaveLength(1);
      expect(result[0]?.content).toContain("Closed the recall issue.");
      expect(result[0]?.content).toContain("Migration review is still blocking rollout.");
      expect(result[0]?.content).toContain("Prefer project-scoped memory before shared promotion.");
      expect(
        fs.existsSync(path.join(root, "memory", "artifacts", "prefetch", "current.json")),
      ).toBe(true);
      expect(
        fs.existsSync(path.join(root, "memory", "ledgers", "prefetch", "2026-04-19.jsonl")),
      ).toBe(true);
      const ledgerLines = fs
        .readFileSync(path.join(root, "memory", "ledgers", "prefetch", "2026-04-19.jsonl"), "utf-8")
        .trim()
        .split("\n");
      expect(ledgerLines).toHaveLength(1);
      await expect(
        fs.promises.readFile(path.join(root, "memory", "prefetch", "current.md"), "utf-8"),
      ).resolves.toContain("Memory Prefetch");
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
