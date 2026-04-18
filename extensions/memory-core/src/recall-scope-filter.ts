import path from "node:path";
import type { MemorySearchResult } from "openclaw/plugin-sdk/memory-core-host-runtime-files";
import { parseWeixinDirectSessionScope } from "../../../src/agents/weixin-dm-scoped-memory.js";
import { parseScopedMemoryCorpusId } from "../../../src/memory-lifecycle/corpus.js";
import { resolveMemoryLifecycleScope } from "../../../src/memory-lifecycle/scope.js";
import {
  resolveMemoryLifecycleProjectScopeRelativePath,
  resolveMemoryLifecycleSessionScopeRelativePath,
} from "../../../src/memory-lifecycle/staging.js";
import { resolveThreadParentSessionKey } from "../../../src/sessions/session-key-utils.js";
import { normalizeRecallPath } from "./recall-paths.js";

type RecallScopedPathInfo =
  | {
      kind: "user";
      provider: string;
      subject: string;
      namespace?: string;
    }
  | {
      kind: "channel";
      provider: string;
      subject: string;
    }
  | {
      kind: "session";
      relativePath: string;
    }
  | {
      kind: "project";
      relativePath: string;
      projectId: string;
    }
  | {
      kind: "corpus_project";
      projectId: string;
    }
  | {
      kind: "corpus_user";
      provider: string;
      subject: string;
      namespace?: string;
    }
  | {
      kind: "corpus_channel";
      provider: string;
      subject: string;
    }
  | {
      kind: "other";
    };

export type RecallPathAccessDecision = {
  allow: boolean;
  reason?: string;
};

function normalizePath(value: string): string {
  return path.posix.normalize(normalizeRecallPath(value));
}

function decodePathToken(value: string | undefined): string {
  if (!value) {
    return "";
  }
  try {
    return decodeURIComponent(value).trim().toLowerCase();
  } catch {
    return value.trim().toLowerCase();
  }
}

function normalizeStem(value: string | undefined): string {
  if (!value) {
    return "";
  }
  const basename = path.posix.basename(value, path.posix.extname(value));
  return decodePathToken(basename);
}

function parseScopedPathInfo(relPath: string): RecallScopedPathInfo {
  const normalized = normalizePath(relPath);
  const segments = normalized.split("/").filter(Boolean);
  if (segments[0] === ".learnings") {
    if (segments[1] === "projects" && segments.length >= 4) {
      return {
        kind: "project",
        relativePath: normalized,
        projectId: decodePathToken(segments[2]),
      };
    }
    if (segments[1] === "users" && segments.length >= 5) {
      return {
        kind: "user",
        provider: decodePathToken(segments[2]),
        namespace: segments.length > 5 ? decodePathToken(segments[3]) : undefined,
        subject: decodePathToken(segments.at(-2)),
      };
    }
    if (segments[1] === "channels" && segments.length >= 5) {
      return {
        kind: "channel",
        provider: decodePathToken(segments[2]),
        subject: decodePathToken(segments.at(-2)),
      };
    }
    return { kind: "other" };
  }
  if (segments[0] !== "memory") {
    return { kind: "other" };
  }
  if (segments[1] === "projects" && segments.length >= 3) {
    return {
      kind: "project",
      relativePath: normalized,
      projectId: decodePathToken(segments[2]),
    };
  }
  if (segments[1] === "corpus" && segments.length >= 3) {
    const corpus = parseScopedMemoryCorpusId(segments[2] ?? "");
    if (corpus.kind === "project") {
      return {
        kind: "corpus_project",
        projectId: decodePathToken(corpus.projectId),
      };
    }
    if (corpus.kind === "user") {
      return {
        kind: "corpus_user",
        provider: decodePathToken(corpus.provider),
        subject: decodePathToken(corpus.subject),
        namespace: decodePathToken(corpus.namespace),
      };
    }
    if (corpus.kind === "channel") {
      return {
        kind: "corpus_channel",
        provider: decodePathToken(corpus.provider),
        subject: decodePathToken(corpus.subject),
      };
    }
    return { kind: "other" };
  }
  if (segments[1] === "meetings") {
    if (segments[2] === "projects" && segments.length >= 5) {
      return {
        kind: "project",
        relativePath: normalized,
        projectId: decodePathToken(segments[3]),
      };
    }
    if (segments[2] === "users" && segments.length >= 6) {
      return {
        kind: "user",
        provider: decodePathToken(segments[3]),
        namespace: segments.length > 6 ? decodePathToken(segments[4]) : undefined,
        subject: normalizeStem(segments.at(-2)),
      };
    }
    if (segments[2] === "channels" && segments.length >= 6) {
      return {
        kind: "channel",
        provider: decodePathToken(segments[3]),
        subject: normalizeStem(segments.at(-2)),
      };
    }
    return { kind: "other" };
  }
  if (segments[1] !== "scopes") {
    return { kind: "other" };
  }
  if (segments[2] === "users" && segments.length >= 5) {
    return {
      kind: "user",
      provider: decodePathToken(segments[3]),
      namespace: segments.length > 5 ? decodePathToken(segments[4]) : undefined,
      subject: normalizeStem(segments.at(-1)),
    };
  }
  if (segments[2] === "channels" && segments.length >= 5) {
    return {
      kind: "channel",
      provider: decodePathToken(segments[3]),
      subject: normalizeStem(segments.at(-1)),
    };
  }
  if (segments[2] === "sessions" && segments.length >= 4) {
    return {
      kind: "session",
      relativePath: normalized,
    };
  }
  if (segments[2] === "projects" && segments.length >= 4) {
    return {
      kind: "project",
      relativePath: normalized,
      projectId: normalizeStem(segments.at(-1)),
    };
  }
  return { kind: "other" };
}

export function evaluateRecallPathAccess(params: {
  path: string;
  sessionKey?: string;
  activeProjectId?: string;
}): RecallPathAccessDecision {
  const scopedPath = parseScopedPathInfo(params.path);
  if (scopedPath.kind === "other") {
    return {
      allow: true,
    };
  }

  const scope = resolveMemoryLifecycleScope({
    sessionKey: params.sessionKey,
  });
  const provider = decodePathToken(scope.channelId);
  const chatId = decodePathToken(scope.chatId);

  if (scopedPath.kind === "session") {
    const sessionKey = params.sessionKey?.trim();
    const parentSessionKey = resolveThreadParentSessionKey(sessionKey) ?? sessionKey;
    const allowedPaths = new Set<string>();
    if (sessionKey) {
      allowedPaths.add(normalizePath(resolveMemoryLifecycleSessionScopeRelativePath(sessionKey)));
    }
    if (parentSessionKey) {
      allowedPaths.add(
        normalizePath(resolveMemoryLifecycleSessionScopeRelativePath(parentSessionKey)),
      );
    }
    if (allowedPaths.has(scopedPath.relativePath)) {
      return {
        allow: true,
      };
    }
    return {
      allow: false,
      reason: "memory path is session-scoped and does not match the active session",
    };
  }

  if (scopedPath.kind === "project") {
    const activeProjectId = decodePathToken(params.activeProjectId);
    const allowedProjectPaths = new Set<string>();
    if (activeProjectId) {
      allowedProjectPaths.add(
        normalizePath(resolveMemoryLifecycleProjectScopeRelativePath(activeProjectId)),
      );
      allowedProjectPaths.add(
        normalizePath(`memory/projects/${encodeURIComponent(activeProjectId)}`),
      );
      allowedProjectPaths.add(normalizePath(`memory/projects/${activeProjectId}`));
    }
    if (!activeProjectId) {
      return {
        allow: false,
        reason: "memory path is project-scoped and unavailable outside the matching project scope",
      };
    }
    if (
      scopedPath.projectId === activeProjectId ||
      allowedProjectPaths.has(scopedPath.relativePath) ||
      normalizePath(scopedPath.relativePath).startsWith(
        normalizePath(`memory/projects/${activeProjectId}/`),
      )
    ) {
      return {
        allow: true,
      };
    }
    return {
      allow: false,
      reason: "memory path is project-scoped and does not match the active project scope",
    };
  }

  if (scopedPath.kind === "corpus_project") {
    const activeProjectId = decodePathToken(params.activeProjectId);
    if (!activeProjectId) {
      return {
        allow: false,
        reason: "memory path is project-scoped and unavailable outside the matching project scope",
      };
    }
    if (scopedPath.projectId === activeProjectId) {
      return {
        allow: true,
      };
    }
    return {
      allow: false,
      reason: "memory path is project-scoped and does not match the active project scope",
    };
  }

  if (scopedPath.kind === "corpus_user") {
    const userId = decodePathToken(scope.userId ?? scope.chatId);
    if (scope.visibility !== "private" || !provider || !userId) {
      return {
        allow: false,
        reason: "memory path is user-scoped and unavailable outside the matching private scope",
      };
    }
    if (provider !== scopedPath.provider || userId !== scopedPath.subject) {
      return {
        allow: false,
        reason: "memory path is user-scoped and does not match the active private scope",
      };
    }
    if (scopedPath.provider === "openclaw-weixin" && scopedPath.namespace) {
      const weixinScope = parseWeixinDirectSessionScope(params.sessionKey);
      if (!weixinScope || decodePathToken(weixinScope.accountId) !== scopedPath.namespace) {
        return {
          allow: false,
          reason: "memory path is scoped to a different Weixin account",
        };
      }
    }
    return {
      allow: true,
    };
  }

  if (scopedPath.kind === "corpus_channel") {
    if (scope.visibility !== "group" || !provider || !chatId) {
      return {
        allow: false,
        reason: "memory path is channel-scoped and unavailable outside the matching group scope",
      };
    }
    if (provider !== scopedPath.provider || chatId !== scopedPath.subject) {
      return {
        allow: false,
        reason: "memory path is channel-scoped and does not match the active group scope",
      };
    }
    return {
      allow: true,
    };
  }

  if (scopedPath.kind === "user") {
    const userId = decodePathToken(scope.userId ?? scope.chatId);
    if (scope.visibility !== "private" || !provider || !userId) {
      return {
        allow: false,
        reason: "memory path is user-scoped and unavailable outside the matching private scope",
      };
    }
    if (provider !== scopedPath.provider || userId !== scopedPath.subject) {
      return {
        allow: false,
        reason: "memory path is user-scoped and does not match the active private scope",
      };
    }
    if (scopedPath.provider === "openclaw-weixin" && scopedPath.namespace) {
      const weixinScope = parseWeixinDirectSessionScope(params.sessionKey);
      if (!weixinScope || decodePathToken(weixinScope.accountId) !== scopedPath.namespace) {
        return {
          allow: false,
          reason: "memory path is scoped to a different Weixin account",
        };
      }
    }
    return {
      allow: true,
    };
  }

  if (scope.visibility !== "group" || !provider || !chatId) {
    return {
      allow: false,
      reason: "memory path is channel-scoped and unavailable outside the matching group scope",
    };
  }
  if (provider !== scopedPath.provider || chatId !== scopedPath.subject) {
    return {
      allow: false,
      reason: "memory path is channel-scoped and does not match the active group scope",
    };
  }
  return {
    allow: true,
  };
}

export function filterRecallSearchResultsByScope(params: {
  results: MemorySearchResult[];
  sessionKey?: string;
  activeProjectId?: string;
}): {
  results: MemorySearchResult[];
  blockedCount: number;
} {
  const results: MemorySearchResult[] = [];
  let blockedCount = 0;
  for (const entry of params.results) {
    const access = evaluateRecallPathAccess({
      path: entry.path,
      sessionKey: params.sessionKey,
      activeProjectId: params.activeProjectId,
    });
    if (!access.allow) {
      blockedCount += 1;
      continue;
    }
    results.push(entry);
  }
  return {
    results,
    blockedCount,
  };
}

function resolveProjectPriority(pathValue: string, activeProjectId: string): number {
  const scopedPath = parseScopedPathInfo(pathValue);
  if (
    (scopedPath.kind === "project" || scopedPath.kind === "corpus_project") &&
    scopedPath.projectId === activeProjectId
  ) {
    return 2;
  }
  if (scopedPath.kind === "project" || scopedPath.kind === "corpus_project") {
    return 1;
  }
  return 0;
}

export function prioritizeRecallSearchResultsForProjectScope<
  T extends { path: string; score: number },
>(params: { results: T[]; activeProjectId?: string; enabled?: boolean }): T[] {
  if (!params.enabled) {
    return [...params.results];
  }
  const activeProjectId = decodePathToken(params.activeProjectId);
  if (!activeProjectId) {
    return [...params.results];
  }
  return [...params.results].sort((left, right) => {
    const leftPriority = resolveProjectPriority(left.path, activeProjectId);
    const rightPriority = resolveProjectPriority(right.path, activeProjectId);
    if (leftPriority !== rightPriority) {
      return rightPriority - leftPriority;
    }
    return 0;
  });
}
