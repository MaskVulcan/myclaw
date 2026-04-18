import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { structuredMemoryCorpusSupplement } from "./structured-corpus-supplement.js";

const tempDirs: string[] = [];

async function createTempWorkspace(): Promise<string> {
  const workspaceDir = await fs.mkdtemp(path.join(os.tmpdir(), "structured-memory-corpus-"));
  tempDirs.push(workspaceDir);
  return workspaceDir;
}

async function writeWorkspaceFile(
  workspaceDir: string,
  relativePath: string,
  content: string,
): Promise<void> {
  const absolutePath = path.join(workspaceDir, relativePath);
  await fs.mkdir(path.dirname(absolutePath), { recursive: true });
  await fs.writeFile(absolutePath, content, "utf-8");
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe("structuredMemoryCorpusSupplement", () => {
  it("searches structured project state and jsonl records", async () => {
    const workspaceDir = await createTempWorkspace();
    await writeWorkspaceFile(
      workspaceDir,
      "memory/projects/apollo/state.json",
      JSON.stringify(
        {
          projectId: "apollo",
          status: "blocked",
          blocker: "Schema migration is waiting on API review",
          nextStep: "Finalize the migration plan",
        },
        null,
        2,
      ),
    );
    await writeWorkspaceFile(
      workspaceDir,
      "memory/meetings/action-items.jsonl",
      [
        JSON.stringify({
          id: "ai-1",
          title: "Finalize migration plan",
          assignee: "alice",
          status: "open",
        }),
        JSON.stringify({
          id: "ai-2",
          title: "Review API schema diff",
          assignee: "bob",
          status: "blocked",
        }),
      ].join("\n"),
    );

    const results = await structuredMemoryCorpusSupplement.search({
      workspaceDir,
      query: "migration plan blocked",
      maxResults: 5,
    });

    expect(results.map((entry) => entry.path)).toContain("memory/projects/apollo/state.json");
    expect(results.map((entry) => entry.path)).toContain("memory/meetings/action-items.jsonl#L1");
    expect(
      results.find((entry) => entry.path === "memory/projects/apollo/state.json")?.sourceType,
    ).toBe("structured-project-state");
    expect(
      results.find((entry) => entry.path === "memory/meetings/action-items.jsonl#L1")?.citation,
    ).toBe("memory/meetings/action-items.jsonl#L1");
  });

  it("materializes anchored jsonl records via memory_get lookup", async () => {
    const workspaceDir = await createTempWorkspace();
    await writeWorkspaceFile(
      workspaceDir,
      "memory/projects/apollo/events.jsonl",
      [
        JSON.stringify({
          id: "evt-1",
          title: "Kickoff completed",
          type: "milestone",
          status: "done",
        }),
        JSON.stringify({
          id: "evt-2",
          title: "Migration blocked by schema review",
          type: "blocker",
          owner: "alice",
        }),
      ].join("\n"),
    );

    const result = await structuredMemoryCorpusSupplement.get({
      workspaceDir,
      lookup: "memory/projects/apollo/events.jsonl#L2",
    });

    expect(result).toEqual(
      expect.objectContaining({
        path: "memory/projects/apollo/events.jsonl#L2",
        corpus: "projects",
        kind: "blocker",
        sourceType: "structured-project-event",
      }),
    );
    expect(result?.content).toContain("Migration blocked by schema review");
    expect(result?.content).toContain("owner: alice");
  });

  it("prefers materialized ontology records when present", async () => {
    const workspaceDir = await createTempWorkspace();
    await writeWorkspaceFile(
      workspaceDir,
      "memory/ontology/materialized.jsonl",
      [
        JSON.stringify({
          id: "project:apollo",
          recordType: "entity",
          kind: "project",
          title: "Apollo",
          summary: "Apollo is blocked on API review",
          sourcePath: "memory/projects/apollo/state.json",
          sourceType: "graph-project-state",
          provenanceLabel: "project-state",
        }),
      ].join("\n"),
    );
    await writeWorkspaceFile(
      workspaceDir,
      "memory/ontology/graph.jsonl",
      [
        JSON.stringify({
          id: "legacy-graph-entry",
          kind: "ontology_record",
          title: "Legacy graph entry",
          summary: "should not win when materialized graph exists",
        }),
      ].join("\n"),
    );

    const results = await structuredMemoryCorpusSupplement.search({
      workspaceDir,
      query: "apollo api review blocked",
      maxResults: 5,
    });

    expect(results.map((entry) => entry.path)).toContain("memory/ontology/materialized.jsonl#L1");
    expect(
      results.find((entry) => entry.path === "memory/ontology/materialized.jsonl#L1")?.sourcePath,
    ).toBe("memory/projects/apollo/state.json");
    expect(results.some((entry) => entry.path.startsWith("memory/ontology/graph.jsonl#L"))).toBe(
      false,
    );
  });

  it("indexes corpus markdown docs referenced by manifest entries", async () => {
    const workspaceDir = await createTempWorkspace();
    await writeWorkspaceFile(
      workspaceDir,
      "memory/corpus/project--apollo--knowledge-base/manifest.jsonl",
      [
        JSON.stringify({
          id: "apollo-spec-v1",
          kind: "corpus_document",
          title: "Apollo Spec",
          summary: "Apollo rollout and migration review plan",
          docPath: "memory/corpus/project--apollo--knowledge-base/docs/apollo-spec-v1.md",
          sourcePath: "docs/apollo/spec.md",
          sourceType: "structured-corpus-document",
          provenanceLabel: "docpipe-ingest",
        }),
      ].join("\n"),
    );
    await writeWorkspaceFile(
      workspaceDir,
      "memory/corpus/project--apollo--knowledge-base/docs/apollo-spec-v1.md",
      "# Apollo Spec\n\nMigration review gates the rollout.\n",
    );

    const results = await structuredMemoryCorpusSupplement.search({
      workspaceDir,
      query: "migration review rollout",
      maxResults: 10,
    });

    expect(results.map((entry) => entry.path)).toContain(
      "memory/corpus/project--apollo--knowledge-base/docs/apollo-spec-v1.md",
    );
    expect(
      results.find(
        (entry) =>
          entry.path === "memory/corpus/project--apollo--knowledge-base/docs/apollo-spec-v1.md",
      ),
    ).toEqual(
      expect.objectContaining({
        title: "Apollo Spec",
        kind: "corpus_document",
        sourcePath: "docs/apollo/spec.md",
      }),
    );
  });

  it("indexes scoped meeting action logs under project meeting roots", async () => {
    const workspaceDir = await createTempWorkspace();
    await writeWorkspaceFile(
      workspaceDir,
      "memory/meetings/projects/apollo/action-items.jsonl",
      [
        JSON.stringify({
          id: "ai-1",
          title: "Finish rollout checklist",
          assignee: "alice",
          status: "open",
          projectId: "apollo",
        }),
      ].join("\n"),
    );

    const results = await structuredMemoryCorpusSupplement.search({
      workspaceDir,
      query: "rollout checklist alice",
      maxResults: 10,
    });

    expect(results.map((entry) => entry.path)).toContain(
      "memory/meetings/projects/apollo/action-items.jsonl#L1",
    );

    const detail = await structuredMemoryCorpusSupplement.get({
      workspaceDir,
      lookup: "memory/meetings/projects/apollo/action-items.jsonl",
    });
    expect(detail).toEqual(
      expect.objectContaining({
        path: "memory/meetings/projects/apollo/action-items.jsonl",
        corpus: "meetings",
        kind: "action_item",
      }),
    );
    expect(detail?.content).toContain("Finish rollout checklist");
  });

  it("indexes scoped meeting markdown notes", async () => {
    const workspaceDir = await createTempWorkspace();
    await writeWorkspaceFile(
      workspaceDir,
      "memory/meetings/projects/apollo/2026-04-18-kickoff.md",
      "# Apollo Kickoff\n\nDecision: freeze interface changes until rollout completes.\n",
    );

    const results = await structuredMemoryCorpusSupplement.search({
      workspaceDir,
      query: "freeze interface rollout",
      maxResults: 10,
    });

    expect(results).toContainEqual(
      expect.objectContaining({
        path: "memory/meetings/projects/apollo/2026-04-18-kickoff.md",
        kind: "meeting_note",
        sourceType: "structured-meeting-note",
      }),
    );
  });
});
