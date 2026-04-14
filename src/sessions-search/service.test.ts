import { beforeEach, describe, expect, it, vi } from "vitest";

const hoisted = vi.hoisted(() => ({
  resolveSessionStoreTargets: vi.fn(),
  loadSessionStore: vi.fn(),
  getActiveMemorySearchManager: vi.fn(),
  resolveAgentWorkspaceDir: vi.fn(),
  loadKnowledgeReviewRecordSync: vi.fn(),
  readSessionTitleFieldsFromTranscript: vi.fn(),
  readSessionPreviewItemsFromTranscript: vi.fn(),
  readSessionMessages: vi.fn(),
}));

vi.mock("../config/sessions.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../config/sessions.js")>();
  return {
    ...actual,
    resolveSessionStoreTargets: (...args: unknown[]) => hoisted.resolveSessionStoreTargets(...args),
    loadSessionStore: (...args: unknown[]) => hoisted.loadSessionStore(...args),
  };
});

vi.mock("../plugins/memory-runtime.js", () => ({
  getActiveMemorySearchManager: (...args: unknown[]) =>
    hoisted.getActiveMemorySearchManager(...args),
}));

vi.mock("../agents/agent-scope.js", () => ({
  resolveAgentWorkspaceDir: (...args: unknown[]) => hoisted.resolveAgentWorkspaceDir(...args),
}));

vi.mock("../agents/knowledge-review-store.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../agents/knowledge-review-store.js")>();
  return {
    ...actual,
    loadKnowledgeReviewRecordSync: (...args: unknown[]) =>
      hoisted.loadKnowledgeReviewRecordSync(...args),
  };
});

vi.mock("../gateway/session-utils.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../gateway/session-utils.js")>();
  return {
    ...actual,
    readSessionTitleFieldsFromTranscript: (...args: unknown[]) =>
      hoisted.readSessionTitleFieldsFromTranscript(...args),
    readSessionPreviewItemsFromTranscript: (...args: unknown[]) =>
      hoisted.readSessionPreviewItemsFromTranscript(...args),
    readSessionMessages: (...args: unknown[]) => hoisted.readSessionMessages(...args),
  };
});

let searchSessions: typeof import("./service.js").searchSessions;
let searchMock: ReturnType<typeof vi.fn>;

describe("sessions-search service", () => {
  beforeEach(async () => {
    vi.resetModules();
    hoisted.resolveSessionStoreTargets.mockReset();
    hoisted.loadSessionStore.mockReset();
    hoisted.getActiveMemorySearchManager.mockReset();
    hoisted.resolveAgentWorkspaceDir.mockReset();
    hoisted.loadKnowledgeReviewRecordSync.mockReset();
    hoisted.readSessionTitleFieldsFromTranscript.mockReset();
    hoisted.readSessionPreviewItemsFromTranscript.mockReset();
    hoisted.readSessionMessages.mockReset();

    hoisted.resolveSessionStoreTargets.mockReturnValue([
      { agentId: "main", storePath: "/tmp/sessions-main.json" },
    ]);
    hoisted.loadSessionStore.mockReturnValue({
      "agent:main:main": {
        sessionId: "session-1",
        updatedAt: 10,
        sessionFile: "/tmp/session-1.jsonl",
      },
      "agent:main:other": {
        sessionId: "session-2",
        updatedAt: 20,
        sessionFile: "/tmp/session-2.jsonl",
      },
    });
    hoisted.resolveAgentWorkspaceDir.mockReturnValue("/tmp/workspace-main");
    hoisted.readSessionTitleFieldsFromTranscript.mockImplementation((sessionId: string) => {
      if (sessionId === "session-2") {
        return {
          firstUserMessage: "Fallback first user",
          lastMessagePreview: "Fallback last preview",
        };
      }
      return {
        firstUserMessage: "Roadmap kickoff",
        lastMessagePreview: "Roadmap plan ready",
      };
    });
    hoisted.readSessionPreviewItemsFromTranscript.mockImplementation((sessionId: string) => {
      if (sessionId === "session-2") {
        return [{ text: "fallback preview" }];
      }
      return [{ text: "roadmap preview" }];
    });
    hoisted.readSessionMessages.mockImplementation((sessionId: string) => {
      if (sessionId === "session-2") {
        return [
          {
            role: "user",
            content: "fallback cleanup plan",
            __openclaw: { seq: 3 },
          },
        ];
      }
      return [
        {
          role: "user",
          content: "roadmap implementation plan",
          __openclaw: { seq: 1 },
        },
        {
          role: "assistant",
          content: "roadmap status update",
          __openclaw: { seq: 2 },
        },
      ];
    });
    hoisted.loadKnowledgeReviewRecordSync.mockImplementation((_workspaceDir, sessionId) => {
      if (sessionId === "session-1") {
        return {
          schemaVersion: 1,
          sessionId,
          sessionKey: "agent:main:main",
          agentId: "main",
          reviewedAt: new Date().toISOString(),
          title: "Roadmap Session",
          summary: "Roadmap summary",
          tags: ["roadmap", "search"],
          previewItems: ["review preview"],
          messageCount: 2,
          userMessageCount: 1,
          assistantMessageCount: 1,
          userModel: {
            preferences: [],
            contexts: [],
            goals: [],
            notes: [],
          },
          automation: {
            commands: [],
            tools: [],
          },
        };
      }
      return null;
    });
    searchMock = vi.fn(async () => [
      {
        path: "sessions/session-1.jsonl",
        startLine: 1,
        endLine: 1,
        score: 0.92,
        snippet: "User: roadmap",
        source: "sessions",
      },
      {
        path: "memory/topic.md",
        startLine: 4,
        endLine: 8,
        score: 0.99,
        snippet: "memory hit",
        source: "memory",
      },
      {
        path: "sessions/session-1.jsonl",
        startLine: 2,
        endLine: 2,
        score: 0.83,
        snippet: "Assistant: status",
        source: "sessions",
      },
      {
        path: "sessions/session-2.jsonl",
        startLine: 1,
        endLine: 1,
        score: 0.71,
        snippet: "User: fallback",
        source: "sessions",
      },
    ]);
    hoisted.getActiveMemorySearchManager.mockResolvedValue({
      manager: {
        status: () => ({ sources: ["sessions"] }),
        search: searchMock,
      },
    });

    ({ searchSessions } = await import("./service.js"));
  });

  it("merges semantic hits with review metadata and transcript decorations", async () => {
    const result = await searchSessions({
      cfg: {} as never,
      query: "roadmap",
      maxResults: 5,
      maxHitsPerSession: 3,
      requesterSessionKey: "agent:main:main",
    });

    expect(result.disabled).toBe(false);
    expect(result.warnings).toEqual([]);
    expect(result.results).toHaveLength(2);
    expect(result.results[0]).toMatchObject({
      sessionKey: "agent:main:main",
      title: "Roadmap Session",
      summary: "Roadmap summary",
      previewItems: ["review preview"],
      tags: ["roadmap", "search"],
      maxScore: 0.92,
    });
    expect(result.results[0]?.hitCount).toBeGreaterThanOrEqual(2);
    expect(result.results[0]?.hits).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          backend: "semantic-memory",
          citation: "sessions/session-1.jsonl:1-1",
          score: 0.92,
        }),
        expect.objectContaining({
          backend: "knowledge-review",
          citation: expect.stringContaining("#title"),
        }),
      ]),
    );
    expect(result.results[1]).toMatchObject({
      sessionKey: "agent:main:other",
      title: "Fallback first user",
      previewItems: ["fallback preview"],
      maxScore: 0.71,
    });
    expect(searchMock).toHaveBeenCalledWith(
      "roadmap",
      expect.objectContaining({
        maxResults: 60,
        sessionKey: "agent:main:main",
        sources: ["sessions"],
      }),
    );
  });

  it("falls back to transcript lexical search when semantic sessions search is unavailable", async () => {
    hoisted.getActiveMemorySearchManager.mockResolvedValueOnce({
      manager: {
        status: () => ({ sources: ["memory"] }),
        search: vi.fn(async () => []),
      },
    });

    const result = await searchSessions({
      cfg: {} as never,
      query: "fallback",
      maxResults: 5,
      maxHitsPerSession: 3,
    });

    expect(result.disabled).toBe(false);
    expect(result.warnings).toEqual([]);
    expect(result.results).toHaveLength(1);
    expect(result.results[0]).toMatchObject({
      sessionKey: "agent:main:other",
      title: "Fallback first user",
    });
    expect(result.results[0]?.hits).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          backend: "transcript-lexical",
          source: "transcript",
          citation: "sessions/session-2.jsonl:3-3",
        }),
      ]),
    );
  });
});
