import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { MemoryLifecycleCandidate } from "../plugins/memory-state.js";
import {
  persistMemoryLifecycleCandidate,
  renderMemoryLifecycleCandidateNote,
  resolveMemoryLifecycleWriteTarget,
} from "./staging.js";

const tempDirs: string[] = [];

function createCandidate(
  overrides: Partial<MemoryLifecycleCandidate> = {},
): MemoryLifecycleCandidate {
  return {
    id: "candidate-1",
    source: "test-source",
    agentId: "main",
    sessionKey: "agent:main:test",
    scope: {
      visibility: "shared",
      sessionKey: "agent:main:test",
    },
    memoryType: "daily_note",
    durability: "durable",
    sensitivity: "normal",
    confidence: 0.75,
    text: "- Default to terse technical answers.\n- Keep architecture unified.",
    evidence: ["user asked for unified memory architecture"],
    tags: ["test"],
    createdAt: "2026-02-16T15:00:00.000Z",
    ...overrides,
  };
}

async function createTempWorkspace(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "memory-lifecycle-staging-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe("memory lifecycle staging", () => {
  it("routes durable daily notes to canonical daily memory files", () => {
    expect(resolveMemoryLifecycleWriteTarget(createCandidate())).toEqual({
      kind: "daily_note",
      mode: "narrative",
      relativePath: "memory/2026-02-16.md",
    });
  });

  it("routes private scoped memory to user-isolated files", () => {
    expect(
      resolveMemoryLifecycleWriteTarget(
        createCandidate({
          scope: {
            visibility: "private",
            userId: "wx-user-1",
            channelId: "openclaw-weixin",
            chatId: "wx-user-1",
            sessionKey: "agent:main:openclaw-weixin:primary:direct:wx-user-1",
          },
          memoryType: "preference",
        }),
      ),
    ).toEqual({
      kind: "user_scope",
      mode: "narrative",
      relativePath: "memory/scopes/users/openclaw-weixin/wx-user-1.md",
    });
  });

  it("routes session-scoped archives to isolated session files", () => {
    const target = resolveMemoryLifecycleWriteTarget(
      createCandidate({
        durability: "session",
        scope: {
          visibility: "shared",
          sessionKey: "agent:main:main",
        },
      }),
    );

    expect(target.kind).toBe("session_scope");
    expect(target.mode).toBe("narrative");
    expect(target.relativePath).toMatch(
      /^memory\/scopes\/sessions\/agent-main-main-[a-f0-9]{10}\.md$/,
    );
  });

  it("routes promotable memory into steward inbox notes", () => {
    const target = resolveMemoryLifecycleWriteTarget(
      createCandidate({
        durability: "promotable",
        memoryType: "long_term_fact",
      }),
    );

    expect(target.kind).toBe("candidate_inbox");
    expect(target.mode).toBe("candidate_note");
    expect(target.relativePath).toMatch(/^memory\/inbox\/2026-02-16\/.+-[a-f0-9]{10}\.md$/);
  });

  it("routes project-scoped learnings into isolated learnings files", () => {
    expect(
      resolveMemoryLifecycleWriteTarget(
        createCandidate({
          scope: {
            visibility: "project",
            projectId: "apollo",
            sessionKey: "agent:main:test",
          },
          memoryType: "learning",
        }),
      ),
    ).toEqual({
      kind: "learnings",
      mode: "narrative",
      relativePath: ".learnings/projects/apollo/LEARNINGS.md",
    });
  });

  it("routes private Weixin errors into account-scoped learnings files", () => {
    expect(
      resolveMemoryLifecycleWriteTarget(
        createCandidate({
          scope: {
            visibility: "private",
            userId: "wx-user-1",
            channelId: "openclaw-weixin",
            chatId: "wx-user-1",
            sessionKey: "agent:main:openclaw-weixin:primary:direct:wx-user-1",
          },
          memoryType: "error",
        }),
      ),
    ).toEqual({
      kind: "learnings",
      mode: "narrative",
      relativePath: ".learnings/users/openclaw-weixin/primary/wx-user-1/ERRORS.md",
    });
  });

  it("routes project event memory into structured project ledgers", () => {
    expect(
      resolveMemoryLifecycleWriteTarget(
        createCandidate({
          scope: {
            visibility: "project",
            projectId: "apollo",
            sessionKey: "agent:main:test",
          },
          memoryType: "project_event",
          durability: "durable",
        }),
      ),
    ).toEqual({
      kind: "project_event_log",
      mode: "structured_jsonl",
      relativePath: "memory/projects/apollo/events.jsonl",
    });
  });

  it("routes action items into the shared meeting action log", () => {
    expect(
      resolveMemoryLifecycleWriteTarget(
        createCandidate({
          memoryType: "action_item",
          durability: "durable",
        }),
      ),
    ).toEqual({
      kind: "meeting_action_log",
      mode: "structured_jsonl",
      relativePath: "memory/meetings/action-items.jsonl",
    });
  });

  it("routes meeting notes into scoped meeting markdown files", () => {
    const target = resolveMemoryLifecycleWriteTarget(
      createCandidate({
        memoryType: "meeting",
        scope: {
          visibility: "project",
          projectId: "apollo",
          sessionKey: "agent:main:test",
        },
        metadata: {
          title: "Apollo Kickoff",
        },
      }),
    );

    expect(target.kind).toBe("meeting_note");
    expect(target.mode).toBe("narrative");
    expect(target.relativePath).toMatch(
      /^memory\/meetings\/projects\/apollo\/2026-02-16-apollo-kickoff-[a-f0-9]{10}\.md$/,
    );
  });

  it("routes project-scoped action items into scoped meeting logs", () => {
    expect(
      resolveMemoryLifecycleWriteTarget(
        createCandidate({
          memoryType: "action_item",
          scope: {
            visibility: "project",
            projectId: "apollo",
            sessionKey: "agent:main:test",
          },
        }),
      ),
    ).toEqual({
      kind: "meeting_action_log",
      mode: "structured_jsonl",
      relativePath: "memory/meetings/projects/apollo/action-items.jsonl",
    });
  });

  it("routes ontology relations into the raw ontology graph", () => {
    expect(
      resolveMemoryLifecycleWriteTarget(
        createCandidate({
          memoryType: "ontology_relation",
          durability: "durable",
        }),
      ),
    ).toEqual({
      kind: "ontology_graph",
      mode: "structured_jsonl",
      relativePath: "memory/ontology/graph.jsonl",
    });
  });

  it("routes corpus documents into scoped corpus manifests", () => {
    expect(
      resolveMemoryLifecycleWriteTarget(
        createCandidate({
          scope: {
            visibility: "project",
            projectId: "apollo",
            sessionKey: "agent:main:test",
          },
          memoryType: "corpus_document",
          metadata: {
            title: "Apollo Spec",
            corpusId: "knowledge-base",
            documentId: "apollo-spec-1",
            docContent: "# Apollo Spec\n\nRollout details.",
            sourcePath: "docs/apollo/spec.md",
          },
        }),
      ),
    ).toEqual({
      kind: "corpus_manifest",
      mode: "structured_corpus",
      relativePath: "memory/corpus/project--apollo--knowledge-base/manifest.jsonl",
    });
  });

  it("renders steward-compatible candidate notes", () => {
    const note = renderMemoryLifecycleCandidateNote(
      createCandidate({
        durability: "promotable",
        memoryType: "preference",
      }),
    );

    expect(note).toContain('type: "steward-memory-candidate"');
    expect(note).toContain("## Candidate Durable Facts");
    expect(note).toContain("- Default to terse technical answers.");
  });

  it("persists daily-note candidates and appends ledger entries", async () => {
    const workspaceDir = await createTempWorkspace();
    const result = await persistMemoryLifecycleCandidate({
      workspaceDir,
      candidate: createCandidate(),
    });

    expect(result.target.relativePath).toBe("memory/2026-02-16.md");
    const dailyNote = await fs.readFile(path.join(workspaceDir, "memory/2026-02-16.md"), "utf-8");
    expect(dailyNote).toContain("# Daily Memory");
    expect(dailyNote).toContain("## Default to terse technical answers.");
    expect(dailyNote).toContain("- **Session Key**: agent:main:test");
    expect(dailyNote).toContain("Keep architecture unified.");

    const ledger = await fs.readFile(
      path.join(workspaceDir, "memory/steward/runs/2026-02-16.jsonl"),
      "utf-8",
    );
    expect(ledger).toContain('"type":"memory-lifecycle-persist"');
    expect(ledger).toContain('"target":"memory/2026-02-16.md"');
  });

  it("persists project events into structured logs and materializes state snapshots", async () => {
    const workspaceDir = await createTempWorkspace();
    const result = await persistMemoryLifecycleCandidate({
      workspaceDir,
      candidate: createCandidate({
        scope: {
          visibility: "project",
          projectId: "apollo",
          sessionKey: "agent:main:test",
        },
        memoryType: "project_event",
        text: "Apollo rollout is blocked on migration review.",
        metadata: {
          title: "Apollo Rollout Status",
          status: "blocked",
          nextStep: "finish migration review",
        },
      }),
    });

    expect(result.target.relativePath).toBe("memory/projects/apollo/events.jsonl");
    expect(result.auxiliaryRelativePaths).toEqual(["memory/projects/apollo/state.json"]);

    const events = await fs.readFile(
      path.join(workspaceDir, "memory/projects/apollo/events.jsonl"),
      "utf-8",
    );
    expect(events).toContain('"type":"project_event"');
    expect(events).toContain('"projectId":"apollo"');
    expect(events).toContain('"status":"blocked"');

    const state = await fs.readFile(
      path.join(workspaceDir, "memory/projects/apollo/state.json"),
      "utf-8",
    );
    expect(state).toContain('"projectId": "apollo"');
    expect(state).toContain('"summary": "Apollo rollout is blocked on migration review."');
    expect(state).toContain('"status": "blocked"');
    expect(state).toContain('"nextStep": "finish migration review"');

    const ledger = await fs.readFile(
      path.join(workspaceDir, "memory/steward/runs/2026-02-16.jsonl"),
      "utf-8",
    );
    expect(ledger).toContain('"target":"memory/projects/apollo/events.jsonl"');
    expect(ledger).toContain('"auxiliaryTargets":["memory/projects/apollo/state.json"]');
  });

  it("persists action items into meeting action logs", async () => {
    const workspaceDir = await createTempWorkspace();
    const result = await persistMemoryLifecycleCandidate({
      workspaceDir,
      candidate: createCandidate({
        memoryType: "action_item",
        text: "Review the memory rollout by Friday.",
        metadata: {
          title: "Review memory rollout",
          assignee: "ops",
          dueAt: "2026-02-20",
        },
      }),
    });

    expect(result.target.relativePath).toBe("memory/meetings/action-items.jsonl");
    const log = await fs.readFile(
      path.join(workspaceDir, "memory/meetings/action-items.jsonl"),
      "utf-8",
    );
    expect(log).toContain('"type":"action_item"');
    expect(log).toContain('"assignee":"ops"');
    expect(log).toContain('"dueAt":"2026-02-20"');
  });

  it("persists meeting notes into scoped markdown files", async () => {
    const workspaceDir = await createTempWorkspace();
    const result = await persistMemoryLifecycleCandidate({
      workspaceDir,
      candidate: createCandidate({
        memoryType: "meeting",
        scope: {
          visibility: "project",
          projectId: "apollo",
          sessionKey: "agent:main:test",
        },
        text: "Meeting captured: Apollo Kickoff\n\nDecisions:\n- Freeze scope",
        metadata: {
          title: "Apollo Kickoff",
        },
      }),
    });

    expect(result.target.kind).toBe("meeting_note");
    const note = await fs.readFile(path.join(workspaceDir, result.target.relativePath), "utf-8");
    expect(note).toContain("# Meeting Notes");
    expect(note).toContain("## Apollo Kickoff");
    expect(note).toContain("- **Project ID**: apollo");
  });

  it("persists ontology relations into the raw ontology graph log", async () => {
    const workspaceDir = await createTempWorkspace();
    const result = await persistMemoryLifecycleCandidate({
      workspaceDir,
      candidate: createCandidate({
        memoryType: "ontology_relation",
        text: "Apollo depends on migration review.",
        metadata: {
          title: "Apollo depends on migration review",
          kind: "depends_on",
          from: "project:apollo",
          to: "task:migration-review",
        },
      }),
    });

    expect(result.target.relativePath).toBe("memory/ontology/graph.jsonl");
    const graph = await fs.readFile(
      path.join(workspaceDir, "memory/ontology/graph.jsonl"),
      "utf-8",
    );
    expect(graph).toContain('"type":"ontology_relation"');
    expect(graph).toContain('"kind":"depends_on"');
    expect(graph).toContain('"from":"project:apollo"');
    expect(graph).toContain('"to":"task:migration-review"');
  });

  it("persists corpus documents into manifest logs and markdown docs", async () => {
    const workspaceDir = await createTempWorkspace();
    const result = await persistMemoryLifecycleCandidate({
      workspaceDir,
      candidate: createCandidate({
        scope: {
          visibility: "project",
          projectId: "apollo",
          sessionKey: "agent:main:test",
        },
        memoryType: "corpus_document",
        text: "Apollo product spec covering rollout sequence and migration plan.",
        metadata: {
          title: "Apollo Product Spec",
          corpusId: "knowledge-base",
          documentId: "apollo-product-spec-v1",
          docContent:
            "# Apollo Product Spec\n\n## Rollout\n\n1. Prepare migration.\n2. Review API.",
          sourcePath: "docs/apollo/product-spec.md",
          backend: "unstructured",
          mimeType: "text/markdown",
        },
      }),
    });

    expect(result.target.relativePath).toBe(
      "memory/corpus/project--apollo--knowledge-base/manifest.jsonl",
    );
    expect(result.auxiliaryRelativePaths).toEqual([
      "memory/corpus/project--apollo--knowledge-base/docs/apollo-product-spec-v1.md",
    ]);

    const manifest = await fs.readFile(
      path.join(workspaceDir, "memory/corpus/project--apollo--knowledge-base/manifest.jsonl"),
      "utf-8",
    );
    expect(manifest).toContain('"type":"corpus_document"');
    expect(manifest).toContain(
      '"docPath":"memory/corpus/project--apollo--knowledge-base/docs/apollo-product-spec-v1.md"',
    );
    expect(manifest).toContain('"projectId":"apollo"');

    const doc = await fs.readFile(
      path.join(
        workspaceDir,
        "memory/corpus/project--apollo--knowledge-base/docs/apollo-product-spec-v1.md",
      ),
      "utf-8",
    );
    expect(doc).toContain('type: "memory-corpus-document"');
    expect(doc).toContain("# Apollo Product Spec");
    expect(doc).toContain("Prepare migration.");
  });
});
