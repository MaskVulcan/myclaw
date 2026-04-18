import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { structuredMemoryCorpusSupplement } from "../../extensions/memory-core/src/structured-corpus-supplement.js";
import { rebuildStructuredMemoryGraph } from "./graph-rebuild.js";

function writeFile(root: string, relativePath: string, content: string): void {
  const absolutePath = path.join(root, relativePath);
  fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
  fs.writeFileSync(absolutePath, content, "utf-8");
}

describe("rebuildStructuredMemoryGraph", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-04-17T12:00:00.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("materializes graph records, snapshot, artifacts, and ledger output from narrative + structured sources", async () => {
    const root = fs.mkdtempSync(path.join(fs.realpathSync("/tmp"), "openclaw-graph-rebuild-"));
    try {
      writeFile(
        root,
        "memory/topics/release-check.md",
        [
          "# Release Check",
          "",
          "- Keep release checks concise.",
          "- Promote reusable workflows.",
        ].join("\n"),
      );
      writeFile(
        root,
        "memory/2026-04-16.md",
        [
          "# Daily Memory",
          "",
          "- Apollo migration is blocked on API review.",
          "- Need a graph rebuild artifact.",
        ].join("\n"),
      );
      writeFile(
        root,
        "memory/projects/apollo/state.json",
        JSON.stringify({
          title: "Apollo",
          status: "blocked",
          nextStep: "Finish API review",
        }),
      );
      writeFile(
        root,
        "memory/projects/apollo/events.jsonl",
        [
          JSON.stringify({
            id: "evt-1",
            title: "API review blocked",
            owner: "alice",
            status: "blocked",
          }),
        ].join("\n"),
      );
      writeFile(
        root,
        "memory/meetings/action-items.jsonl",
        [
          JSON.stringify({
            id: "ai-1",
            title: "Finish API review",
            assignee: "alice",
            projectId: "apollo",
            status: "open",
          }),
        ].join("\n"),
      );
      writeFile(
        root,
        ".learnings/LEARNINGS.md",
        ["# Learnings", "", "- Prefer explicit project binding over inference."].join("\n"),
      );
      writeFile(
        root,
        "memory/corpus/product/manifest.jsonl",
        JSON.stringify({
          id: "doc-1",
          title: "Unified Memory Spec",
          summary: "Architecture baseline",
        }),
      );

      const result = await rebuildStructuredMemoryGraph({ workspaceDir: root });

      expect(result.schemaPath).toBe("memory/ontology/schema.yaml");
      expect(result.materializedPath).toBe("memory/ontology/materialized.jsonl");
      expect(result.snapshotPath).toBe("memory/ontology/snapshots/2026-04-17.json");
      expect(result.artifactPaths).toEqual([
        "memory/artifacts/graph-rebuild/2026-04-17.json",
        "memory/artifacts/graph-rebuild/2026-04-17.md",
      ]);
      expect(result.ledgerPaths).toEqual(["memory/ledgers/graph-rebuild/2026-04-17.jsonl"]);
      expect(result.totals.entityCount).toBeGreaterThanOrEqual(7);
      expect(result.totals.relationCount).toBeGreaterThanOrEqual(3);

      const materialized = fs.readFileSync(path.join(root, result.materializedPath), "utf-8");
      expect(materialized).toContain('"kind":"project"');
      expect(materialized).toContain('"kind":"about_project"');
      expect(materialized).toContain('"kind":"learning"');

      const snapshot = JSON.parse(
        fs.readFileSync(path.join(root, result.snapshotPath), "utf-8"),
      ) as { totals?: { entityCount?: number } };
      expect(snapshot.totals?.entityCount).toBe(result.totals.entityCount);

      const artifactMd = fs.readFileSync(
        path.join(root, "memory/artifacts/graph-rebuild/2026-04-17.md"),
        "utf-8",
      );
      expect(artifactMd).toContain("Graph Rebuild 2026-04-17");
      expect(artifactMd).toContain("Entity Kinds");

      const ledger = fs.readFileSync(
        path.join(root, "memory/ledgers/graph-rebuild/2026-04-17.jsonl"),
        "utf-8",
      );
      expect(ledger).toContain('"type":"memory-graph-rebuild"');

      const safeOps = fs.readFileSync(path.join(root, "memory/ledgers/safe-ops.jsonl"), "utf-8");
      expect(safeOps).toContain('"type":"memory-graph-rebuild"');

      const searchResults = await structuredMemoryCorpusSupplement.search({
        workspaceDir: root,
        query: "apollo blocked api review alice",
        maxResults: 10,
      });
      expect(
        searchResults.some((entry) =>
          entry.path.startsWith("memory/ontology/materialized.jsonl#L"),
        ),
      ).toBe(true);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
