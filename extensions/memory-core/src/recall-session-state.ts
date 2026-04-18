import { normalizeRecallPath } from "./recall-paths.js";

type CitationBindableSearchResult = {
  path: string;
  citation?: string;
  startLine?: number;
  endLine?: number;
};

export type CitationBoundGet = {
  path: string;
  from: number;
  lines: number;
  citation: string;
};

type RecallSessionSnapshot = {
  updatedAt: string;
  bindings: Map<string, CitationBoundGet>;
};

const MAX_TRACKED_SESSIONS = 200;
const recallSessionSnapshots = new Map<string, RecallSessionSnapshot>();

function normalizeMemoryPath(value: string): string {
  return normalizeRecallPath(value);
}

function formatCitation(entry: { path: string; startLine: number; endLine: number }): string {
  const lineRange =
    entry.startLine === entry.endLine
      ? `#L${entry.startLine}`
      : `#L${entry.startLine}-L${entry.endLine}`;
  return `${entry.path}${lineRange}`;
}

function buildCitationBoundGet(entry: CitationBindableSearchResult): CitationBoundGet | null {
  if (
    !Number.isInteger(entry.startLine) ||
    !Number.isInteger(entry.endLine) ||
    entry.startLine <= 0 ||
    entry.endLine < entry.startLine
  ) {
    return null;
  }
  return {
    path: entry.path,
    from: entry.startLine,
    lines: Math.max(1, entry.endLine - entry.startLine + 1),
    citation: entry.citation ?? formatCitation(entry),
  };
}

function trimTrackedSessions(): void {
  while (recallSessionSnapshots.size > MAX_TRACKED_SESSIONS) {
    const oldestKey = recallSessionSnapshots.keys().next().value;
    if (!oldestKey) {
      return;
    }
    recallSessionSnapshots.delete(oldestKey);
  }
}

export function annotatePreferredGets<T extends CitationBindableSearchResult>(
  results: T[],
): Array<T & { preferredGet?: CitationBoundGet }> {
  return results.map((result) => {
    const preferredGet = buildCitationBoundGet(result);
    return preferredGet ? { ...result, preferredGet } : { ...result };
  });
}

export function rememberRecallSearchResults(params: {
  sessionKey?: string;
  results: CitationBindableSearchResult[];
}): void {
  const sessionKey = params.sessionKey?.trim();
  if (!sessionKey) {
    return;
  }
  const bindings = new Map<string, CitationBoundGet>();
  for (const result of params.results) {
    const preferredGet = buildCitationBoundGet(result);
    if (!preferredGet) {
      continue;
    }
    const normalizedPath = normalizeMemoryPath(result.path);
    if (!normalizedPath || bindings.has(normalizedPath)) {
      continue;
    }
    bindings.set(normalizedPath, preferredGet);
  }
  recallSessionSnapshots.delete(sessionKey);
  if (bindings.size === 0) {
    return;
  }
  recallSessionSnapshots.set(sessionKey, {
    updatedAt: new Date().toISOString(),
    bindings,
  });
  trimTrackedSessions();
}

export function resolveCitationBoundGet(params: {
  sessionKey?: string;
  path: string;
}): CitationBoundGet | null {
  const sessionKey = params.sessionKey?.trim();
  if (!sessionKey) {
    return null;
  }
  const snapshot = recallSessionSnapshots.get(sessionKey);
  if (!snapshot) {
    return null;
  }
  const normalizedPath = normalizeMemoryPath(params.path);
  return snapshot.bindings.get(normalizedPath) ?? null;
}
