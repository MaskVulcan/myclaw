import { describe, expect, it } from "vitest";
import { buildScopedMemoryCorpusId } from "../../../src/memory-lifecycle/corpus.js";
import {
  resolveMemoryLifecycleProjectScopeRelativePath,
  resolveMemoryLifecycleSessionScopeRelativePath,
} from "../../../src/memory-lifecycle/staging.js";
import {
  evaluateRecallPathAccess,
  filterRecallSearchResultsByScope,
} from "./recall-scope-filter.js";

describe("recall scope filter", () => {
  it("allows matching private user-scoped paths", () => {
    expect(
      evaluateRecallPathAccess({
        path: "memory/scopes/users/discord/u123.md",
        sessionKey: "agent:main:discord:dm:u123",
      }),
    ).toEqual({ allow: true });
  });

  it("blocks mismatched group-scoped paths", () => {
    expect(
      evaluateRecallPathAccess({
        path: "memory/scopes/channels/discord/c999.md",
        sessionKey: "agent:main:discord:group:c123",
      }),
    ).toEqual({
      allow: false,
      reason: "memory path is channel-scoped and does not match the active group scope",
    });
  });

  it("blocks Weixin scoped paths from a different account namespace", () => {
    expect(
      evaluateRecallPathAccess({
        path: "memory/scopes/users/openclaw-weixin/account-b/o9cq80xlx0ztnjhprklxlezdbudi%40im.wechat.md",
        sessionKey:
          "agent:main:openclaw-weixin:account-a:direct:o9cq80xlx0ztnjhprklxlezdbudi@im.wechat",
      }),
    ).toEqual({
      allow: false,
      reason: "memory path is scoped to a different Weixin account",
    });
  });

  it("allows matching session-scoped paths", () => {
    const sessionKey = "agent:main:discord:dm:u123";
    expect(
      evaluateRecallPathAccess({
        path: resolveMemoryLifecycleSessionScopeRelativePath(sessionKey),
        sessionKey,
      }),
    ).toEqual({ allow: true });
  });

  it("allows a thread session to access its parent session-scoped memory", () => {
    const parentSessionKey = "agent:main:openclaw-weixin:primary:direct:wx-user-1";
    expect(
      evaluateRecallPathAccess({
        path: resolveMemoryLifecycleSessionScopeRelativePath(parentSessionKey),
        sessionKey: `${parentSessionKey}:thread:0`,
      }),
    ).toEqual({ allow: true });
  });

  it("blocks mismatched session-scoped paths", () => {
    expect(
      evaluateRecallPathAccess({
        path: resolveMemoryLifecycleSessionScopeRelativePath("agent:main:discord:dm:u999"),
        sessionKey: "agent:main:discord:dm:u123",
      }),
    ).toEqual({
      allow: false,
      reason: "memory path is session-scoped and does not match the active session",
    });
  });

  it("allows matching project-scoped narrative paths when an active project is bound", () => {
    expect(
      evaluateRecallPathAccess({
        path: resolveMemoryLifecycleProjectScopeRelativePath("apollo"),
        activeProjectId: "apollo",
      }),
    ).toEqual({ allow: true });
  });

  it("allows matching structured project paths when an active project is bound", () => {
    expect(
      evaluateRecallPathAccess({
        path: "memory/projects/apollo/state.json",
        activeProjectId: "apollo",
      }),
    ).toEqual({ allow: true });
  });

  it("allows matching project-scoped meeting paths when an active project is bound", () => {
    expect(
      evaluateRecallPathAccess({
        path: "memory/meetings/projects/apollo/2026-04-16-kickoff.md",
        activeProjectId: "apollo",
      }),
    ).toEqual({ allow: true });
    expect(
      evaluateRecallPathAccess({
        path: "memory/meetings/projects/apollo/action-items.jsonl",
        activeProjectId: "apollo",
      }),
    ).toEqual({ allow: true });
  });

  it("allows matching project-scoped learnings when an active project is bound", () => {
    expect(
      evaluateRecallPathAccess({
        path: ".learnings/projects/apollo/LEARNINGS.md",
        activeProjectId: "apollo",
      }),
    ).toEqual({ allow: true });
  });

  it("blocks mismatched project-scoped paths", () => {
    expect(
      evaluateRecallPathAccess({
        path: "memory/projects/zeus/state.json",
        activeProjectId: "apollo",
      }),
    ).toEqual({
      allow: false,
      reason: "memory path is project-scoped and does not match the active project scope",
    });
  });

  it("blocks project-scoped paths when no active project is bound", () => {
    expect(
      evaluateRecallPathAccess({
        path: "memory/projects/apollo/state.json",
      }),
    ).toEqual({
      allow: false,
      reason: "memory path is project-scoped and unavailable outside the matching project scope",
    });
  });

  it("blocks mismatched private learnings paths", () => {
    expect(
      evaluateRecallPathAccess({
        path: ".learnings/users/discord/u999/ERRORS.md",
        sessionKey: "agent:main:discord:dm:u123",
      }),
    ).toEqual({
      allow: false,
      reason: "memory path is user-scoped and does not match the active private scope",
    });
  });

  it("allows project-scoped corpus paths only inside the matching active project", () => {
    const corpusId = buildScopedMemoryCorpusId({
      baseId: "knowledge-base",
      scope: {
        visibility: "project",
        projectId: "apollo",
      },
    });
    expect(
      evaluateRecallPathAccess({
        path: `memory/corpus/${corpusId}/docs/apollo-spec.md`,
        activeProjectId: "apollo",
      }),
    ).toEqual({ allow: true });
    expect(
      evaluateRecallPathAccess({
        path: `memory/corpus/${corpusId}/docs/apollo-spec.md`,
        activeProjectId: "zeus",
      }),
    ).toEqual({
      allow: false,
      reason: "memory path is project-scoped and does not match the active project scope",
    });
  });

  it("allows Weixin user-scoped corpus paths only for the matching account and peer", () => {
    const corpusId = buildScopedMemoryCorpusId({
      baseId: "knowledge-base",
      scope: {
        visibility: "private",
        userId: "wx-user-1",
        chatId: "wx-user-1",
        channelId: "openclaw-weixin",
        sessionKey: "agent:main:openclaw-weixin:account-a:direct:wx-user-1",
      },
    });
    expect(
      evaluateRecallPathAccess({
        path: `memory/corpus/${corpusId}/docs/user-notes.md`,
        sessionKey: "agent:main:openclaw-weixin:account-a:direct:wx-user-1",
      }),
    ).toEqual({ allow: true });
    expect(
      evaluateRecallPathAccess({
        path: `memory/corpus/${corpusId}/docs/user-notes.md`,
        sessionKey: "agent:main:openclaw-weixin:account-b:direct:wx-user-1",
      }),
    ).toEqual({
      allow: false,
      reason: "memory path is scoped to a different Weixin account",
    });
  });

  it("blocks mismatched private meeting paths", () => {
    expect(
      evaluateRecallPathAccess({
        path: "memory/meetings/users/discord/u999/2026-04-16-standup.md",
        sessionKey: "agent:main:discord:dm:u123",
      }),
    ).toEqual({
      allow: false,
      reason: "memory path is user-scoped and does not match the active private scope",
    });
  });

  it("counts blocked scoped results without removing shared memory", () => {
    const filtered = filterRecallSearchResultsByScope({
      sessionKey: "agent:main:discord:dm:u123",
      activeProjectId: "apollo",
      results: [
        {
          path: "memory/scopes/users/discord/u123.md",
          startLine: 1,
          endLine: 1,
          score: 0.9,
          snippet: "ok",
          source: "memory",
        },
        {
          path: "memory/scopes/users/discord/u999.md",
          startLine: 2,
          endLine: 2,
          score: 0.89,
          snippet: "blocked",
          source: "memory",
        },
        {
          path: "MEMORY.md",
          startLine: 3,
          endLine: 3,
          score: 0.88,
          snippet: "shared",
          source: "memory",
        },
        {
          path: resolveMemoryLifecycleSessionScopeRelativePath("agent:main:discord:dm:u999"),
          startLine: 4,
          endLine: 4,
          score: 0.87,
          snippet: "blocked session",
          source: "memory",
        },
        {
          path: "memory/projects/apollo/state.json",
          startLine: 5,
          endLine: 5,
          score: 0.86,
          snippet: "project ok",
          source: "memory",
        },
        {
          path: "memory/projects/zeus/state.json",
          startLine: 6,
          endLine: 6,
          score: 0.85,
          snippet: "project blocked",
          source: "memory",
        },
      ],
    });

    expect(filtered.blockedCount).toBe(3);
    expect(filtered.results.map((entry) => entry.path)).toEqual([
      "memory/scopes/users/discord/u123.md",
      "MEMORY.md",
      "memory/projects/apollo/state.json",
    ]);
  });
});
