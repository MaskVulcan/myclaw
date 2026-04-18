import type { MemorySearchResult } from "openclaw/plugin-sdk/memory-core-host-runtime-files";
import { resolveAgentWorkspaceDir } from "../../../src/agents/agent-scope.js";
import type { OpenClawConfig } from "../../../src/config/config.js";
import { listMemoryCorpusSupplements } from "../../../src/plugins/memory-state.js";
import type {
  MemoryCorpusGetResult,
  MemoryCorpusSearchResult,
} from "../../../src/plugins/memory-state.js";

export type MemoryRecallSearchResult = {
  path: string;
  score: number;
  snippet: string;
  source: MemorySearchResult["source"];
  startLine?: number;
  endLine?: number;
  citation?: string;
  corpus?: string;
  title?: string;
  kind?: string;
  sourceType?: string;
  sourcePath?: string;
  provenanceLabel?: string;
  updatedAt?: string;
};

export type MemoryRecallGetResult = {
  path: string;
  text: string;
  corpus?: string;
  title?: string;
  kind?: string;
  fromLine?: number;
  lineCount?: number;
  provenanceLabel?: string;
  sourceType?: string;
  sourcePath?: string;
  updatedAt?: string;
};

export type MemoryRecallSearchExecution = {
  results: MemoryRecallSearchResult[];
  primaryError?: string;
  supplementErrors: Array<{ pluginId: string; error: string }>;
};

function normalizeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function resolveMemoryRecallWorkspaceDir(params: {
  cfg?: OpenClawConfig;
  agentId?: string;
  workspaceDir?: string;
}): string | undefined {
  const direct = params.workspaceDir?.trim();
  if (direct) {
    return direct;
  }
  if (!params.cfg || !params.agentId) {
    return undefined;
  }
  try {
    return resolveAgentWorkspaceDir(params.cfg, params.agentId);
  } catch {
    return undefined;
  }
}

function normalizePrimaryResult(result: MemorySearchResult): MemoryRecallSearchResult {
  return {
    path: result.path,
    score: result.score,
    snippet: result.snippet,
    source: result.source,
    startLine: result.startLine,
    endLine: result.endLine,
    citation: result.citation,
  };
}

function normalizeSupplementResult(
  result: MemoryCorpusSearchResult,
): MemoryRecallSearchResult | null {
  const path = result.path?.trim() || result.lookup?.trim() || "";
  if (!path) {
    return null;
  }
  return {
    path,
    score: result.score,
    snippet: result.snippet,
    source: result.source === "sessions" ? "sessions" : "memory",
    startLine: result.startLine,
    endLine: result.endLine,
    citation: result.citation,
    corpus: result.corpus,
    title: result.title,
    kind: result.kind,
    sourceType: result.sourceType ?? "corpus-supplement",
    sourcePath: result.sourcePath,
    provenanceLabel: result.provenanceLabel,
    updatedAt: result.updatedAt,
  };
}

function normalizeSupplementGetResult(result: MemoryCorpusGetResult): MemoryRecallGetResult {
  return {
    path: result.path,
    text: result.content,
    corpus: result.corpus,
    title: result.title,
    kind: result.kind,
    fromLine: result.fromLine,
    lineCount: result.lineCount,
    provenanceLabel: result.provenanceLabel,
    sourceType: result.sourceType ?? "corpus-supplement",
    sourcePath: result.sourcePath,
    updatedAt: result.updatedAt,
  };
}

function compareRecallResults(
  left: MemoryRecallSearchResult,
  right: MemoryRecallSearchResult,
): number {
  if (left.score !== right.score) {
    return right.score - left.score;
  }
  if (left.source !== right.source) {
    return left.source.localeCompare(right.source);
  }
  return left.path.localeCompare(right.path);
}

export async function runMemoryRecallSearchBroker(params: {
  cfg?: OpenClawConfig;
  agentId?: string;
  workspaceDir?: string;
  agentSessionKey?: string;
  query: string;
  maxResults?: number;
  minScore?: number;
  primarySearch?: (
    query: string,
    opts?: { maxResults?: number; minScore?: number; sessionKey?: string },
  ) => Promise<MemorySearchResult[]>;
}): Promise<MemoryRecallSearchExecution> {
  const workspaceDir = resolveMemoryRecallWorkspaceDir(params);
  const results: MemoryRecallSearchResult[] = [];
  const supplementErrors: Array<{ pluginId: string; error: string }> = [];
  let primaryError: string | undefined;

  if (params.primarySearch) {
    try {
      const primaryResults = await params.primarySearch(params.query, {
        maxResults: params.maxResults,
        minScore: params.minScore,
        sessionKey: params.agentSessionKey,
      });
      results.push(...primaryResults.map(normalizePrimaryResult));
    } catch (error) {
      primaryError = normalizeError(error);
    }
  }

  const supplementRegistrations = [...listMemoryCorpusSupplements()].sort((left, right) =>
    left.pluginId.localeCompare(right.pluginId),
  );
  const supplementResults = await Promise.all(
    supplementRegistrations.map(async (registration) => {
      try {
        const supplementMatches = await registration.supplement.search({
          cfg: params.cfg,
          agentId: params.agentId,
          workspaceDir,
          agentSessionKey: params.agentSessionKey,
          query: params.query,
          maxResults: params.maxResults,
        });
        return {
          pluginId: registration.pluginId,
          results: supplementMatches,
        };
      } catch (error) {
        supplementErrors.push({
          pluginId: registration.pluginId,
          error: normalizeError(error),
        });
        return {
          pluginId: registration.pluginId,
          results: [],
        };
      }
    }),
  );
  for (const registration of supplementResults) {
    for (const result of registration.results) {
      const normalized = normalizeSupplementResult(result);
      if (!normalized) {
        continue;
      }
      results.push(normalized);
    }
  }

  const filtered = results
    .filter((entry) =>
      typeof params.minScore === "number" && Number.isFinite(params.minScore)
        ? entry.score >= params.minScore
        : true,
    )
    .sort(compareRecallResults);

  return {
    results:
      typeof params.maxResults === "number" &&
      Number.isFinite(params.maxResults) &&
      params.maxResults > 0
        ? filtered.slice(0, Math.floor(params.maxResults))
        : filtered,
    primaryError,
    supplementErrors,
  };
}

export async function resolveMemoryRecallSupplementGet(params: {
  cfg?: OpenClawConfig;
  agentId?: string;
  workspaceDir?: string;
  agentSessionKey?: string;
  lookup: string;
  fromLine?: number;
  lineCount?: number;
}): Promise<MemoryRecallGetResult | null> {
  const workspaceDir = resolveMemoryRecallWorkspaceDir(params);
  const supplementRegistrations = [...listMemoryCorpusSupplements()].sort((left, right) =>
    left.pluginId.localeCompare(right.pluginId),
  );
  for (const registration of supplementRegistrations) {
    try {
      const result = await registration.supplement.get({
        cfg: params.cfg,
        agentId: params.agentId,
        workspaceDir,
        agentSessionKey: params.agentSessionKey,
        lookup: params.lookup,
        fromLine: params.fromLine,
        lineCount: params.lineCount,
      });
      if (result) {
        return normalizeSupplementGetResult(result);
      }
    } catch {
      // Supplement failures should never block fallback memory_get behavior.
    }
  }
  return null;
}
