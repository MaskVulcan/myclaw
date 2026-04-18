import { describe, expect, it } from "vitest";
import { builtInLifecycleCaptureProvider } from "./capture-provider.js";

describe("builtInLifecycleCaptureProvider", () => {
  it("builds a session-boundary archive candidate from capture metadata", async () => {
    const result = await builtInLifecycleCaptureProvider.capture({
      agentId: "main",
      workspaceDir: "/tmp/workspace",
      sessionKey: "agent:main:main",
      source: "openclaw-session-boundary-archive",
      metadata: {
        candidateId: "session-candidate",
        createdAt: "2026-04-16T11:00:00.000Z",
        captureText: "session summary",
        relativePath: "memory/scopes/sessions/2026-04-16/test.md",
        sessionId: "session-1",
        commandSource: "new",
      },
    });

    expect(result).toEqual([
      expect.objectContaining({
        id: "session-candidate",
        source: "openclaw-session-boundary-archive",
        sourceRef: "session-1",
        text: "session summary",
        metadata: expect.objectContaining({
          relativePath: "memory/scopes/sessions/2026-04-16/test.md",
          commandSource: "new",
        }),
      }),
    ]);
  });

  it("builds a Weixin scoped capture candidate from capture metadata", async () => {
    const result = await builtInLifecycleCaptureProvider.capture({
      agentId: "main",
      workspaceDir: "/tmp/workspace",
      sessionKey: "agent:main:openclaw-weixin:primary:direct:wx-user-1:thread:0",
      source: "openclaw-weixin-scoped-capture",
      metadata: {
        candidateId: "wx-candidate",
        createdAt: "2026-04-16T11:00:00.000Z",
        captureText: "- durable preference",
        relativePath: "memory/scopes/users/openclaw-weixin/primary/wx-user-1.md",
        sourceRef: "wx-session-1",
      },
    });

    expect(result).toEqual([
      expect.objectContaining({
        id: "wx-candidate",
        source: "openclaw-weixin-scoped-capture",
        sourceRef: "wx-session-1",
        scope: expect.objectContaining({
          visibility: "private",
          userId: "wx-user-1",
          channelId: "openclaw-weixin",
        }),
      }),
    ]);
  });

  it("builds a pre-compaction flush candidate from capture metadata", async () => {
    const result = await builtInLifecycleCaptureProvider.capture({
      agentId: "main",
      workspaceDir: "/tmp/workspace",
      sessionKey: "agent:main:discord:dm:u123",
      source: "openclaw-pre-compaction-flush",
      metadata: {
        candidateId: "flush-candidate",
        createdAt: "2026-04-16T11:00:00.000Z",
        captureText: "flush summary",
        sourceRef: "session-1",
        flushPlanRelativePath: "memory/2026-04-16.md",
        scope: {
          visibility: "private",
          userId: "u123",
          channelId: "discord",
          chatId: "u123",
          sessionKey: "agent:main:discord:dm:u123",
        },
      },
    });

    expect(result).toEqual([
      expect.objectContaining({
        id: "flush-candidate",
        source: "openclaw-pre-compaction-flush",
        sourceRef: "session-1",
        text: "flush summary",
        evidence: expect.arrayContaining(["Captured immediately before auto-compaction."]),
        metadata: expect.objectContaining({
          flushPlanRelativePath: "memory/2026-04-16.md",
        }),
      }),
    ]);
  });

  it("emits a structured project event alongside project-scoped pre-compaction memory", async () => {
    const result = await builtInLifecycleCaptureProvider.capture({
      agentId: "main",
      workspaceDir: "/tmp/workspace",
      sessionKey: "agent:main:main",
      source: "openclaw-pre-compaction-flush",
      metadata: {
        candidateId: "flush-project",
        createdAt: "2026-04-16T11:00:00.000Z",
        captureText: "Apollo rollout is blocked on migration review.",
        sourceRef: "session-2",
        flushPlanRelativePath: "memory/2026-04-16.md",
        scope: {
          visibility: "project",
          projectId: "apollo",
          sessionKey: "agent:main:main",
        },
      },
    });

    expect(result).toHaveLength(2);
    expect(result[0]).toEqual(
      expect.objectContaining({
        id: "flush-project",
        memoryType: "daily_note",
        scope: expect.objectContaining({
          visibility: "project",
          projectId: "apollo",
        }),
      }),
    );
    expect(result[1]).toEqual(
      expect.objectContaining({
        id: "flush-project:project-event",
        memoryType: "project_event",
        text: "Apollo rollout is blocked on migration review.",
        scope: expect.objectContaining({
          visibility: "project",
          projectId: "apollo",
        }),
      }),
    );
  });

  it("builds delegation narrative, promotable, and project event candidates", async () => {
    const result = await builtInLifecycleCaptureProvider.capture({
      agentId: "main",
      workspaceDir: "/tmp/workspace",
      sessionKey: "agent:main:main",
      source: "openclaw-delegation-capture",
      metadata: {
        candidateId: "delegation-run-1",
        createdAt: "2026-04-16T11:00:00.000Z",
        sourceRef: "run-1",
        title: "Delegation Result: release checks",
        promotableTitle: "Delegation Learning: release checks",
        projectEventTitle: "Delegation Update: release checks",
        captureText: "Delegated task completed.\n\nResult:\nrelease blockers isolated.",
        promotableText: 'Delegation for "release checks" produced a reusable result.',
        projectEventText: 'Delegated task "release checks" completed.',
        task: "run release checks",
        runId: "run-1",
        childSessionKey: "agent:main:subagent:release",
        outcome: "ok",
        activeProjectId: "apollo",
        scope: {
          visibility: "project",
          projectId: "apollo",
          sessionKey: "agent:main:main",
        },
      },
    });

    expect(result).toHaveLength(3);
    expect(result[0]).toEqual(
      expect.objectContaining({
        id: "delegation-run-1",
        source: "openclaw-delegation-capture",
        memoryType: "daily_note",
        scope: expect.objectContaining({
          visibility: "project",
          projectId: "apollo",
        }),
      }),
    );
    expect(result[1]).toEqual(
      expect.objectContaining({
        id: "delegation-run-1:promotable",
        memoryType: "long_term_fact",
        durability: "promotable",
      }),
    );
    expect(result[2]).toEqual(
      expect.objectContaining({
        id: "delegation-run-1:project-event",
        memoryType: "project_event",
        scope: expect.objectContaining({
          visibility: "project",
          projectId: "apollo",
        }),
      }),
    );
  });

  it("builds a corpus document candidate from document ingest metadata", async () => {
    const result = await builtInLifecycleCaptureProvider.capture({
      agentId: "main",
      workspaceDir: "/tmp/workspace",
      sessionKey: "agent:main:main",
      source: "openclaw-document-ingest-capture",
      metadata: {
        candidateId: "doc-ingest-1",
        createdAt: "2026-04-16T11:00:00.000Z",
        sourceRef: "work/apollo",
        captureText: "Apollo spec covering rollout and migration review.",
        corpusId: "knowledge-base",
        documentId: "apollo-spec-v1",
        title: "Apollo Spec",
        sourcePath: "docs/apollo/spec.md",
        runDir: "work/apollo",
        backend: "unstructured",
        mimeType: "text/markdown",
        docContent: "# Apollo Spec\n\nRollout details.",
        scope: {
          visibility: "project",
          projectId: "apollo",
          sessionKey: "agent:main:main",
        },
      },
    });

    expect(result).toEqual([
      expect.objectContaining({
        id: "doc-ingest-1",
        source: "openclaw-document-ingest-capture",
        memoryType: "corpus_document",
        text: "Apollo spec covering rollout and migration review.",
        scope: expect.objectContaining({
          visibility: "project",
          projectId: "apollo",
        }),
        metadata: expect.objectContaining({
          corpusId: "knowledge-base",
          documentId: "apollo-spec-v1",
          sourcePath: "docs/apollo/spec.md",
        }),
      }),
    ]);
  });

  it("builds meeting narrative, action-item, and project-event candidates", async () => {
    const result = await builtInLifecycleCaptureProvider.capture({
      agentId: "main",
      workspaceDir: "/tmp/workspace",
      sessionKey: "agent:main:main",
      source: "openclaw-meeting-capture",
      metadata: {
        candidateId: "meeting-1",
        createdAt: "2026-04-16T11:00:00.000Z",
        sourceRef: "calendar:apollo-kickoff",
        title: "Apollo Kickoff",
        captureText: "Meeting captured: Apollo Kickoff\n\nDecisions:\n- Freeze scope",
        attendees: ["alice", "bob"],
        decisions: ["Freeze scope"],
        actionItems: [
          {
            title: "Draft rollout checklist",
            assignee: "alice",
            status: "open",
            dueAt: "2026-04-18",
          },
        ],
        scope: {
          visibility: "project",
          projectId: "apollo",
          sessionKey: "agent:main:main",
        },
      },
    });

    expect(result).toHaveLength(3);
    expect(result[0]).toEqual(
      expect.objectContaining({
        id: "meeting-1",
        memoryType: "meeting",
        scope: expect.objectContaining({
          visibility: "project",
          projectId: "apollo",
        }),
      }),
    );
    expect(result[1]).toEqual(
      expect.objectContaining({
        id: "meeting-1:action-item:1",
        memoryType: "action_item",
        metadata: expect.objectContaining({
          meetingTitle: "Apollo Kickoff",
          assignee: "alice",
          dueAt: "2026-04-18",
        }),
      }),
    );
    expect(result[2]).toEqual(
      expect.objectContaining({
        id: "meeting-1:project-event",
        memoryType: "project_event",
        source: "openclaw-meeting-capture",
      }),
    );
  });

  it("builds learning, promotable, and project-event candidates", async () => {
    const result = await builtInLifecycleCaptureProvider.capture({
      agentId: "main",
      workspaceDir: "/tmp/workspace",
      sessionKey: "agent:main:main",
      source: "openclaw-learning-capture",
      metadata: {
        candidateId: "learning-1",
        createdAt: "2026-04-18T03:00:00.000Z",
        category: "learning",
        title: "Project Binding",
        captureText:
          "Learning capture: Project Binding\n\nPrefer explicit project binding over inference.",
        promotableText:
          "Prefer explicit project binding over project-id inference when staging durable memory.",
        scope: {
          visibility: "project",
          projectId: "apollo",
          sessionKey: "agent:main:main",
        },
      },
    });

    expect(result).toHaveLength(3);
    expect(result[0]).toEqual(
      expect.objectContaining({
        id: "learning-1",
        source: "openclaw-learning-capture",
        memoryType: "learning",
      }),
    );
    expect(result[1]).toEqual(
      expect.objectContaining({
        id: "learning-1:promotable",
        durability: "promotable",
        memoryType: "long_term_fact",
      }),
    );
    expect(result[2]).toEqual(
      expect.objectContaining({
        id: "learning-1:project-event",
        memoryType: "project_event",
        scope: expect.objectContaining({
          visibility: "project",
          projectId: "apollo",
        }),
      }),
    );
  });

  it("builds cron narrative, error learning, and project-event candidates", async () => {
    const result = await builtInLifecycleCaptureProvider.capture({
      agentId: "main",
      workspaceDir: "/tmp/workspace",
      sessionKey: "agent:main:main",
      source: "openclaw-cron-capture",
      metadata: {
        candidateId: "cron-1",
        createdAt: "2026-04-18T04:00:00.000Z",
        title: "Nightly Rollout Review",
        captureText: 'Cron job "Nightly Rollout Review" finished with status error.',
        status: "error",
        error: "staging smoke tests timed out",
        jobId: "nightly-rollout-review",
        scope: {
          visibility: "project",
          projectId: "apollo",
          sessionKey: "agent:main:main",
        },
      },
    });

    expect(result).toHaveLength(3);
    expect(result[0]).toEqual(
      expect.objectContaining({
        id: "cron-1",
        source: "openclaw-cron-capture",
        memoryType: "daily_note",
      }),
    );
    expect(result[1]).toEqual(
      expect.objectContaining({
        id: "cron-1:error",
        memoryType: "error",
        source: "openclaw-cron-capture",
      }),
    );
    expect(result[2]).toEqual(
      expect.objectContaining({
        id: "cron-1:project-event",
        memoryType: "project_event",
        scope: expect.objectContaining({
          visibility: "project",
          projectId: "apollo",
        }),
      }),
    );
  });

  it("builds turn narrative, learning, promotable, and project-event candidates", async () => {
    const result = await builtInLifecycleCaptureProvider.capture({
      agentId: "main",
      workspaceDir: "/tmp/workspace",
      sessionKey: "agent:main:main",
      source: "openclaw-turn-capture",
      metadata: {
        candidateId: "turn-1",
        createdAt: "2026-04-18T11:00:00.000Z",
        sourceRef: "message-1",
        scope: {
          visibility: "project",
          projectId: "apollo",
          sessionKey: "agent:main:main",
        },
        title: "Turn Constraint Memory: 以后项目绑定必须显式传 activeProjectId",
        memoryType: "constraint",
        captureText: "- 以后项目绑定必须显式传 activeProjectId。\n- 不要再猜 project scope。",
        category: "error",
        learningTitle: "User Correction: 以后项目绑定必须显式传 activeProjectId",
        learningText:
          "User correction captured from a completed turn.\n\nUser message:\n\n以后项目绑定必须显式传 activeProjectId，不要再猜。",
        promotableTitle: "Promotable User Correction: 以后项目绑定必须显式传 activeProjectId",
        promotableText: "- 以后项目绑定必须显式传 activeProjectId。\n- 不要再猜 project scope。",
        projectEventTitle: "Project Guidance Update: Apollo scope binding",
        projectEventText: "以后项目绑定必须显式传 activeProjectId，不要再猜。",
        tags: ["turn-capture", "user-correction", "project/apollo"],
        evidence: ["Assistant acknowledged the durable instruction in the same turn."],
      },
    });

    expect(result).toHaveLength(4);
    expect(result[0]).toEqual(
      expect.objectContaining({
        id: "turn-1",
        source: "openclaw-turn-capture",
        memoryType: "constraint",
        scope: expect.objectContaining({
          visibility: "project",
          projectId: "apollo",
        }),
      }),
    );
    expect(result[1]).toEqual(
      expect.objectContaining({
        id: "turn-1:learning",
        source: "openclaw-turn-capture",
        memoryType: "error",
      }),
    );
    expect(result[2]).toEqual(
      expect.objectContaining({
        id: "turn-1:promotable",
        source: "openclaw-turn-capture",
        durability: "promotable",
      }),
    );
    expect(result[3]).toEqual(
      expect.objectContaining({
        id: "turn-1:project-event",
        source: "openclaw-turn-capture",
        memoryType: "project_event",
      }),
    );
  });

  it("builds tool writeback narrative and project-event candidates", async () => {
    const result = await builtInLifecycleCaptureProvider.capture({
      agentId: "main",
      workspaceDir: "/tmp/workspace",
      sessionKey: "agent:main:main",
      source: "openclaw-tool-capture",
      metadata: {
        candidateId: "tool-capture-1",
        createdAt: "2026-04-18T11:05:00.000Z",
        sourceRef: "tool-call-1",
        title: "Cron Created: Apollo Reminder",
        projectEventTitle: "Cron add: Apollo Reminder",
        captureText: "Cron job created.\nJob ID: cron-1\nName: Apollo Reminder",
        projectEventText: "Cron job created.\nJob ID: cron-1\nName: Apollo Reminder",
        confidence: 0.84,
        scope: {
          visibility: "project",
          projectId: "apollo",
          sessionKey: "agent:main:main",
        },
        toolName: "cron",
        toolAction: "add",
        jobId: "cron-1",
      },
    });

    expect(result).toHaveLength(2);
    expect(result[0]).toEqual(
      expect.objectContaining({
        id: "tool-capture-1",
        source: "openclaw-tool-capture",
        memoryType: "safe_ops_event",
        confidence: 0.84,
      }),
    );
    expect(result[1]).toEqual(
      expect.objectContaining({
        id: "tool-capture-1:project-event",
        source: "openclaw-tool-capture",
        memoryType: "project_event",
        scope: expect.objectContaining({
          visibility: "project",
          projectId: "apollo",
        }),
      }),
    );
  });
});
