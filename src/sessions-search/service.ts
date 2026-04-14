import path from "node:path";
import { resolveAgentWorkspaceDir } from "../agents/agent-scope.js";
import {
  KNOWLEDGE_REVIEW_ROOT,
  loadKnowledgeReviewRecordSync,
} from "../agents/knowledge-review-store.js";
import type { OpenClawConfig } from "../config/config.js";
import {
  loadSessionStore,
  resolveSessionStoreTargets,
  type SessionEntry,
  type SessionStoreSelectionOptions,
  type SessionStoreTarget,
} from "../config/sessions.js";
import {
  readSessionMessages,
  readSessionPreviewItemsFromTranscript,
  readSessionTitleFieldsFromTranscript,
} from "../gateway/session-utils.js";
import { getActiveMemorySearchManager } from "../plugins/memory-runtime.js";
import { extractToolCallNames } from "../utils/transcript-tools.js";

const DEFAULT_SESSION_RESULT_LIMIT = 5;
const DEFAULT_SESSION_HITS_PER_RESULT = 2;
const MAX_SESSION_RESULT_LIMIT = 20;
const MAX_SESSION_HITS_PER_RESULT = 5;
const MAX_SESSION_RAW_HITS = 80;
const MAX_TRANSCRIPT_MESSAGE_HITS = 3;

export type SessionSearchBackendId = "semantic-memory" | "knowledge-review" | "transcript-lexical";

export type SessionSearchHit = {
  backend: SessionSearchBackendId;
  source: "memory" | "knowledge-review" | "transcript";
  path: string;
  startLine: number;
  endLine: number;
  score: number;
  snippet: string;
  citation: string;
};

export type SessionSearchResult = {
  sessionKey: string;
  sessionId: string;
  agentId: string;
  updatedAt: number | null;
  title: string;
  summary?: string;
  previewItems: string[];
  tags: string[];
  hitCount: number;
  maxScore: number;
  hits: SessionSearchHit[];
};

export type SessionSearchWarning = {
  agentId: string;
  message: string;
};

export type SearchSessionsParams = SessionStoreSelectionOptions & {
  cfg: OpenClawConfig;
  query: string;
  maxResults?: number;
  maxHitsPerSession?: number;
  minScore?: number;
  requesterSessionKey?: string;
  filterSessionKey?: (sessionKey: string) => boolean | Promise<boolean>;
};

export type SearchSessionsResult = {
  query: string;
  targets: Array<{ agentId: string; storePath: string }>;
  disabled: boolean;
  warnings: SessionSearchWarning[];
  results: SessionSearchResult[];
};

type SessionSearchMeta = {
  agentId: string;
  sessionKey: string;
  sessionId: string;
  updatedAt: number | null;
  entry: SessionEntry;
  storePath: string;
};

type SessionDecoration = {
  title: string;
  summary?: string;
  previewItems: string[];
  tags: string[];
};

type SearchQuery = {
  tokens: string[];
};

type SessionSearchCandidate = {
  meta: SessionSearchMeta;
  hit: SessionSearchHit;
};

type SessionSearchTargetContext = {
  target: SessionStoreTarget;
  metas: SessionSearchMeta[];
  bySessionId: Map<string, SessionSearchMeta>;
};

function clampPositive(value: number | undefined, fallback: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return fallback;
  }
  return Math.min(max, Math.max(1, Math.floor(value)));
}

function normalizePreviewText(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function normalizeSearchText(value: string): string {
  return normalizePreviewText(value).toLowerCase();
}

function truncate(value: string, maxChars: number): string {
  const normalized = normalizePreviewText(value);
  if (normalized.length <= maxChars) {
    return normalized;
  }
  return `${normalized.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

function parseQuery(rawQuery: string): SearchQuery {
  const normalized = normalizeSearchText(rawQuery);
  const tokenMatches = normalized.match(/[\p{L}\p{N}_-]{2,}/gu) ?? [];
  const tokens = Array.from(new Set(tokenMatches.filter(Boolean)));
  return {
    tokens: tokens.length > 0 ? tokens : [normalized].filter(Boolean),
  };
}

function computeCoverageScore(params: {
  text: string;
  query: SearchQuery;
  weight: number;
}): number {
  const haystack = normalizeSearchText(params.text);
  if (!haystack) {
    return 0;
  }
  const matched = params.query.tokens.filter((token) => token && haystack.includes(token));
  if (matched.length === 0) {
    return 0;
  }
  const coverage = matched.length / Math.max(1, params.query.tokens.length);
  return Number((params.weight * (0.5 + coverage * 0.5)).toFixed(4));
}

function extractSessionIdFromHitPath(hitPath: string): string | null {
  const normalized = hitPath.trim().replace(/\\/g, "/");
  if (!normalized.startsWith("sessions/") || !normalized.endsWith(".jsonl")) {
    return null;
  }
  const base = path.basename(normalized, ".jsonl").trim();
  return base || null;
}

function buildCitation(pathname: string, startLine: number, endLine: number): string {
  const start = Math.max(1, Math.floor(startLine));
  const end = Math.max(start, Math.floor(endLine));
  return `${pathname}:${start}-${end}`;
}

function buildSessionMetaIndex(target: SessionStoreTarget): SessionSearchTargetContext {
  const store = loadSessionStore(target.storePath);
  const bySessionId = new Map<string, SessionSearchMeta>();
  for (const [sessionKey, entry] of Object.entries(store)) {
    const sessionId = typeof entry.sessionId === "string" ? entry.sessionId.trim() : "";
    if (!sessionId) {
      continue;
    }
    const updatedAt = typeof entry.updatedAt === "number" ? entry.updatedAt : null;
    const existing = bySessionId.get(sessionId);
    if ((existing?.updatedAt ?? 0) > (updatedAt ?? 0)) {
      continue;
    }
    bySessionId.set(sessionId, {
      agentId: target.agentId,
      sessionKey,
      sessionId,
      updatedAt,
      entry,
      storePath: target.storePath,
    });
  }
  return {
    target,
    metas: Array.from(bySessionId.values()),
    bySessionId,
  };
}

function resolveSessionDecoration(params: {
  cfg: OpenClawConfig;
  meta: SessionSearchMeta;
  cache: Map<string, SessionDecoration>;
}): SessionDecoration {
  const cached = params.cache.get(params.meta.sessionKey);
  if (cached) {
    return cached;
  }

  const workspaceDir = resolveAgentWorkspaceDir(params.cfg, params.meta.agentId);
  const review = loadKnowledgeReviewRecordSync(workspaceDir, params.meta.sessionId);
  let decoration: SessionDecoration;
  if (review) {
    decoration = {
      title: review.title,
      summary: review.summary || undefined,
      previewItems: review.previewItems.slice(0, 3).map((item) => normalizePreviewText(item)),
      tags: review.tags.slice(0, 6),
    };
  } else {
    const titleFields = readSessionTitleFieldsFromTranscript(
      params.meta.sessionId,
      params.meta.storePath,
      params.meta.entry.sessionFile,
      params.meta.agentId,
    );
    const previewItems = readSessionPreviewItemsFromTranscript(
      params.meta.sessionId,
      params.meta.storePath,
      params.meta.entry.sessionFile,
      params.meta.agentId,
      3,
      140,
    )
      .map((item) => normalizePreviewText(item.text))
      .filter(Boolean)
      .slice(0, 3);
    const title =
      titleFields.firstUserMessage?.trim() ||
      titleFields.lastMessagePreview?.trim() ||
      previewItems[0] ||
      params.meta.entry.displayName?.trim() ||
      params.meta.entry.subject?.trim() ||
      params.meta.sessionId;
    const summary =
      titleFields.lastMessagePreview?.trim() ||
      titleFields.firstUserMessage?.trim() ||
      previewItems[0];
    decoration = {
      title: truncate(title, 80),
      ...(summary ? { summary: truncate(summary, 200) } : {}),
      previewItems,
      tags: [],
    };
  }

  params.cache.set(params.meta.sessionKey, decoration);
  return decoration;
}

function extractMessageText(message: unknown): string {
  if (!message || typeof message !== "object") {
    return "";
  }
  const entry = message as Record<string, unknown>;
  if (typeof entry.content === "string") {
    return normalizePreviewText(entry.content);
  }
  if (typeof entry.text === "string") {
    return normalizePreviewText(entry.text);
  }
  if (Array.isArray(entry.content)) {
    return entry.content
      .flatMap((block) => {
        if (!block || typeof block !== "object") {
          return [];
        }
        const text =
          typeof (block as Record<string, unknown>).text === "string"
            ? String((block as Record<string, unknown>).text)
            : "";
        return text ? [normalizePreviewText(text)] : [];
      })
      .filter(Boolean)
      .join("\n")
      .trim();
  }
  return "";
}

function formatTranscriptSnippet(role: string, text: string, toolNames: string[]): string {
  const label = role === "assistant" ? "Assistant" : role === "user" ? "User" : "Message";
  if (text) {
    return truncate(`${label}: ${text}`, 220);
  }
  if (toolNames.length > 0) {
    return truncate(`${label}: call ${toolNames.slice(0, 2).join(", ")}`, 220);
  }
  return label;
}

function collectKnowledgeReviewHits(params: {
  contexts: SessionSearchTargetContext[];
  cfg: OpenClawConfig;
  query: SearchQuery;
}): SessionSearchCandidate[] {
  const candidates: SessionSearchCandidate[] = [];

  for (const context of params.contexts) {
    for (const meta of context.metas) {
      const workspaceDir = resolveAgentWorkspaceDir(params.cfg, meta.agentId);
      const review = loadKnowledgeReviewRecordSync(workspaceDir, meta.sessionId);
      if (!review) {
        continue;
      }
      const reviewPath = path.join(KNOWLEDGE_REVIEW_ROOT, `${meta.sessionId}.json`);
      const reviewHits: SessionSearchHit[] = [];

      const titleScore = computeCoverageScore({
        text: review.title,
        query: params.query,
        weight: 0.88,
      });
      if (titleScore > 0) {
        reviewHits.push({
          backend: "knowledge-review",
          source: "knowledge-review",
          path: reviewPath,
          startLine: 1,
          endLine: 1,
          score: titleScore,
          snippet: truncate(review.title, 220),
          citation: `${reviewPath}#title`,
        });
      }

      const summaryScore = computeCoverageScore({
        text: review.summary,
        query: params.query,
        weight: 0.78,
      });
      if (summaryScore > 0) {
        reviewHits.push({
          backend: "knowledge-review",
          source: "knowledge-review",
          path: reviewPath,
          startLine: 1,
          endLine: 1,
          score: summaryScore,
          snippet: truncate(review.summary, 220),
          citation: `${reviewPath}#summary`,
        });
      }

      for (const [index, tag] of review.tags.entries()) {
        const tagScore = computeCoverageScore({
          text: tag,
          query: params.query,
          weight: 0.82,
        });
        if (tagScore <= 0) {
          continue;
        }
        reviewHits.push({
          backend: "knowledge-review",
          source: "knowledge-review",
          path: reviewPath,
          startLine: 1,
          endLine: 1,
          score: tagScore,
          snippet: `tag: ${tag}`,
          citation: `${reviewPath}#tag-${index + 1}`,
        });
      }

      for (const [index, preview] of review.previewItems.entries()) {
        const previewScore = computeCoverageScore({
          text: preview,
          query: params.query,
          weight: 0.72,
        });
        if (previewScore <= 0) {
          continue;
        }
        reviewHits.push({
          backend: "knowledge-review",
          source: "knowledge-review",
          path: reviewPath,
          startLine: 1,
          endLine: 1,
          score: previewScore,
          snippet: truncate(preview, 220),
          citation: `${reviewPath}#preview-${index + 1}`,
        });
      }

      for (const hit of reviewHits) {
        candidates.push({ meta, hit });
      }
    }
  }

  return candidates;
}

function collectTranscriptLexicalHits(params: {
  contexts: SessionSearchTargetContext[];
  query: SearchQuery;
}): SessionSearchCandidate[] {
  const candidates: SessionSearchCandidate[] = [];

  for (const context of params.contexts) {
    for (const meta of context.metas) {
      const transcriptPath = `sessions/${meta.sessionId}.jsonl`;
      const titleFields = readSessionTitleFieldsFromTranscript(
        meta.sessionId,
        meta.storePath,
        meta.entry.sessionFile,
        meta.agentId,
      );
      const titleCandidates = [
        titleFields.firstUserMessage?.trim(),
        titleFields.lastMessagePreview?.trim(),
      ].filter((value): value is string => Boolean(value));

      for (const [index, titleCandidate] of titleCandidates.entries()) {
        const score = computeCoverageScore({
          text: titleCandidate,
          query: params.query,
          weight: 0.74,
        });
        if (score <= 0) {
          continue;
        }
        candidates.push({
          meta,
          hit: {
            backend: "transcript-lexical",
            source: "transcript",
            path: transcriptPath,
            startLine: 1,
            endLine: 1,
            score,
            snippet: truncate(titleCandidate, 220),
            citation: `${transcriptPath}#title-${index + 1}`,
          },
        });
      }

      const previewItems = readSessionPreviewItemsFromTranscript(
        meta.sessionId,
        meta.storePath,
        meta.entry.sessionFile,
        meta.agentId,
        3,
        180,
      );
      for (const [index, preview] of previewItems.entries()) {
        const score = computeCoverageScore({
          text: preview.text,
          query: params.query,
          weight: 0.68,
        });
        if (score <= 0) {
          continue;
        }
        candidates.push({
          meta,
          hit: {
            backend: "transcript-lexical",
            source: "transcript",
            path: transcriptPath,
            startLine: 1,
            endLine: 1,
            score,
            snippet: truncate(preview.text, 220),
            citation: `${transcriptPath}#preview-${index + 1}`,
          },
        });
      }

      const transcriptMessages = readSessionMessages(
        meta.sessionId,
        meta.storePath,
        meta.entry.sessionFile,
      );
      const messageHits: SessionSearchHit[] = [];
      for (const message of transcriptMessages) {
        if (!message || typeof message !== "object") {
          continue;
        }
        const record = message as Record<string, unknown>;
        const role = typeof record.role === "string" ? record.role.trim().toLowerCase() : "";
        if (role !== "user" && role !== "assistant") {
          continue;
        }
        const text = extractMessageText(record);
        const toolNames = extractToolCallNames(record);
        const lexicalText = [text, toolNames.join(" ")].filter(Boolean).join("\n");
        const score = computeCoverageScore({
          text: lexicalText,
          query: params.query,
          weight: role === "user" ? 0.76 : 0.72,
        });
        if (score <= 0) {
          continue;
        }
        const openclawMeta =
          record.__openclaw &&
          typeof record.__openclaw === "object" &&
          !Array.isArray(record.__openclaw)
            ? (record.__openclaw as Record<string, unknown>)
            : undefined;
        const seqRaw = openclawMeta?.seq;
        const seq =
          typeof seqRaw === "number" && Number.isFinite(seqRaw) && seqRaw > 0
            ? Math.floor(seqRaw)
            : 1;
        messageHits.push({
          backend: "transcript-lexical",
          source: "transcript",
          path: transcriptPath,
          startLine: seq,
          endLine: seq,
          score,
          snippet: formatTranscriptSnippet(role, text, toolNames),
          citation: buildCitation(transcriptPath, seq, seq),
        });
      }

      for (const hit of messageHits
        .toSorted((a, b) => b.score - a.score)
        .slice(0, MAX_TRANSCRIPT_MESSAGE_HITS)) {
        candidates.push({ meta, hit });
      }
    }
  }

  return candidates;
}

async function collectSemanticMemoryHits(params: {
  cfg: OpenClawConfig;
  context: SessionSearchTargetContext;
  query: string;
  maxRawHits: number;
  minScore?: number;
  requesterSessionKey?: string;
}): Promise<{ hits: SessionSearchCandidate[]; warning?: SessionSearchWarning }> {
  const { manager, error } = await getActiveMemorySearchManager({
    cfg: params.cfg,
    agentId: params.context.target.agentId,
  });
  if (!manager) {
    return {
      hits: [],
      warning: {
        agentId: params.context.target.agentId,
        message: error ?? "memory runtime unavailable",
      },
    };
  }

  const status = manager.status();
  if (!status.sources?.includes("sessions")) {
    return {
      hits: [],
      warning: {
        agentId: params.context.target.agentId,
        message: "sessions source is not enabled for memory search",
      },
    };
  }

  const rawHits = await manager.search(params.query, {
    maxResults: params.maxRawHits,
    minScore: params.minScore,
    sessionKey: params.requesterSessionKey,
    sources: ["sessions"],
  });
  const hits: SessionSearchCandidate[] = [];
  for (const rawHit of rawHits) {
    if (rawHit.source !== "sessions") {
      continue;
    }
    const sessionId = extractSessionIdFromHitPath(rawHit.path);
    if (!sessionId) {
      continue;
    }
    const meta = params.context.bySessionId.get(sessionId);
    if (!meta) {
      continue;
    }
    hits.push({
      meta,
      hit: {
        backend: "semantic-memory",
        source: "memory",
        path: rawHit.path,
        startLine: rawHit.startLine,
        endLine: rawHit.endLine,
        score: rawHit.score,
        snippet: truncate(rawHit.snippet, 220),
        citation: buildCitation(rawHit.path, rawHit.startLine, rawHit.endLine),
      },
    });
  }
  return { hits };
}

function mergeSessionHit(params: {
  grouped: Map<string, SessionSearchResult>;
  candidate: SessionSearchCandidate;
  decorationCache: Map<string, SessionDecoration>;
  cfg: OpenClawConfig;
}) {
  const existing = params.grouped.get(params.candidate.meta.sessionKey);
  if (existing) {
    existing.hitCount += 1;
    existing.maxScore = Math.max(existing.maxScore, params.candidate.hit.score);
    existing.hits.push(params.candidate.hit);
    return;
  }

  const decoration = resolveSessionDecoration({
    cfg: params.cfg,
    meta: params.candidate.meta,
    cache: params.decorationCache,
  });
  params.grouped.set(params.candidate.meta.sessionKey, {
    sessionKey: params.candidate.meta.sessionKey,
    sessionId: params.candidate.meta.sessionId,
    agentId: params.candidate.meta.agentId,
    updatedAt: params.candidate.meta.updatedAt,
    title: decoration.title,
    ...(decoration.summary ? { summary: decoration.summary } : {}),
    previewItems: decoration.previewItems,
    tags: decoration.tags,
    hitCount: 1,
    maxScore: params.candidate.hit.score,
    hits: [params.candidate.hit],
  });
}

function dedupeHits(hits: SessionSearchHit[]): SessionSearchHit[] {
  const seen = new Set<string>();
  const deduped: SessionSearchHit[] = [];
  for (const hit of hits) {
    const key = `${hit.backend}\t${hit.citation}\t${hit.snippet}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    deduped.push(hit);
  }
  return deduped;
}

async function filterVisibleTargetContexts(params: {
  contexts: SessionSearchTargetContext[];
  filterSessionKey?: (sessionKey: string) => boolean | Promise<boolean>;
}): Promise<SessionSearchTargetContext[]> {
  if (!params.filterSessionKey) {
    return params.contexts;
  }
  const visibilityCache = new Map<string, boolean>();
  const contexts: SessionSearchTargetContext[] = [];
  for (const context of params.contexts) {
    const metas: SessionSearchMeta[] = [];
    for (const meta of context.metas) {
      const cachedAllowed = visibilityCache.get(meta.sessionKey);
      const allowed = cachedAllowed ?? (await params.filterSessionKey(meta.sessionKey));
      visibilityCache.set(meta.sessionKey, allowed);
      if (allowed) {
        metas.push(meta);
      }
    }
    contexts.push({
      ...context,
      metas,
      bySessionId: new Map(metas.map((meta) => [meta.sessionId, meta])),
    });
  }
  return contexts;
}

export async function searchSessions(params: SearchSessionsParams): Promise<SearchSessionsResult> {
  const query = params.query.trim();
  const parsedQuery = parseQuery(query);
  const targets = resolveSessionStoreTargets(params.cfg, {
    store: params.store,
    agent: params.agent,
    allAgents: params.allAgents,
  });
  const maxResults = clampPositive(
    params.maxResults,
    DEFAULT_SESSION_RESULT_LIMIT,
    MAX_SESSION_RESULT_LIMIT,
  );
  const maxHitsPerSession = clampPositive(
    params.maxHitsPerSession,
    DEFAULT_SESSION_HITS_PER_RESULT,
    MAX_SESSION_HITS_PER_RESULT,
  );
  const maxRawHits = Math.min(MAX_SESSION_RAW_HITS, maxResults * maxHitsPerSession * 4);
  const minScore =
    typeof params.minScore === "number" && Number.isFinite(params.minScore)
      ? params.minScore
      : undefined;
  const decorationCache = new Map<string, SessionDecoration>();
  const grouped = new Map<string, SessionSearchResult>();
  const rawWarnings: SessionSearchWarning[] = [];

  const targetContexts = await filterVisibleTargetContexts({
    contexts: targets.map((target) => buildSessionMetaIndex(target)),
    filterSessionKey: params.filterSessionKey,
  });

  const candidates: SessionSearchCandidate[] = [];
  candidates.push(
    ...collectKnowledgeReviewHits({
      contexts: targetContexts,
      cfg: params.cfg,
      query: parsedQuery,
    }),
  );
  candidates.push(
    ...collectTranscriptLexicalHits({
      contexts: targetContexts,
      query: parsedQuery,
    }),
  );

  const semanticResults = await Promise.all(
    targetContexts.map(
      async (context) =>
        await collectSemanticMemoryHits({
          cfg: params.cfg,
          context,
          query,
          maxRawHits,
          minScore,
          requesterSessionKey: params.requesterSessionKey,
        }),
    ),
  );
  for (const result of semanticResults) {
    candidates.push(...result.hits);
    if (result.warning) {
      rawWarnings.push(result.warning);
    }
  }

  for (const candidate of candidates) {
    if (typeof minScore === "number" && candidate.hit.score < minScore) {
      continue;
    }
    mergeSessionHit({
      grouped,
      candidate,
      decorationCache,
      cfg: params.cfg,
    });
  }

  const results = Array.from(grouped.values())
    .map((result) => ({
      ...result,
      hitCount: dedupeHits(result.hits).length,
      hits: dedupeHits(result.hits)
        .toSorted((a, b) => b.score - a.score)
        .slice(0, maxHitsPerSession),
    }))
    .toSorted((a, b) => b.maxScore - a.maxScore || (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
    .slice(0, maxResults);

  return {
    query,
    targets: targets.map((target) => ({ agentId: target.agentId, storePath: target.storePath })),
    disabled: targets.length === 0,
    warnings: results.length > 0 ? [] : rawWarnings,
    results,
  };
}
