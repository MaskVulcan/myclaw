import type { OpenClawConfig } from "openclaw/plugin-sdk/memory-core-host-runtime-core";
import { loadMemoryToolRuntime } from "./tools.shared.js";

const RECALL_FEEDBACK_LEDGER_ROOT = "memory/ledgers/recall-feedback";

type SearchFeedbackResult = {
  path?: string;
  citation?: string;
  score?: number;
  startLine?: number;
  endLine?: number;
  corpus?: string;
  title?: string;
  kind?: string;
  source?: string;
  sourceType?: string;
  provenanceLabel?: string;
};

function buildRecallFeedbackLedgerRelativePath(): string {
  return `${RECALL_FEEDBACK_LEDGER_ROOT}/${new Date().toISOString().slice(0, 10)}.jsonl`;
}

function summarizeSearchResults(results: SearchFeedbackResult[]) {
  return results.map((result) => ({
    path: result.path,
    citation: result.citation,
    score: typeof result.score === "number" ? Number(result.score.toFixed(4)) : undefined,
    startLine: result.startLine,
    endLine: result.endLine,
    corpus: result.corpus,
    title: result.title,
    kind: result.kind,
    source: result.source,
    sourceType: result.sourceType,
    provenanceLabel: result.provenanceLabel,
  }));
}

async function appendRecallFeedbackRecord(params: {
  cfg: OpenClawConfig;
  agentId: string;
  record: Record<string, unknown>;
}): Promise<void> {
  try {
    const runtime = await loadMemoryToolRuntime();
    await runtime.appendAgentWorkspaceFile({
      cfg: params.cfg,
      agentId: params.agentId,
      relativePath: buildRecallFeedbackLedgerRelativePath(),
      data: `${JSON.stringify(params.record)}\n`,
      encoding: "utf-8",
    });
  } catch {
    // Recall feedback should never block memory tool availability.
  }
}

export async function recordMemorySearchRecallFeedback(params: {
  cfg: OpenClawConfig;
  agentId: string;
  agentSessionKey?: string;
  toolCallId: string;
  query: string;
  maxResults?: number;
  minScore?: number;
  backend?: string;
  provider?: string;
  model?: string;
  fallback?: boolean;
  citations?: string;
  mode?: string;
  disabled?: boolean;
  unavailable?: boolean;
  error?: string;
  scopeBlockedCount?: number;
  results?: SearchFeedbackResult[];
}): Promise<void> {
  const summarizedResults = summarizeSearchResults(params.results ?? []);
  await appendRecallFeedbackRecord({
    cfg: params.cfg,
    agentId: params.agentId,
    record: {
      type: "memory-recall-feedback",
      action: "search",
      createdAt: new Date().toISOString(),
      toolCallId: params.toolCallId,
      agentId: params.agentId,
      sessionKey: params.agentSessionKey,
      query: params.query,
      maxResults: params.maxResults,
      minScore: params.minScore,
      backend: params.backend,
      provider: params.provider,
      model: params.model,
      fallback: params.fallback,
      citations: params.citations,
      mode: params.mode,
      disabled: params.disabled === true,
      unavailable: params.unavailable === true,
      error: params.error,
      scopeBlockedCount: params.scopeBlockedCount,
      resultCount: summarizedResults.length,
      results: summarizedResults,
    },
  });
}

export async function recordMemoryGetRecallFeedback(params: {
  cfg: OpenClawConfig;
  agentId: string;
  agentSessionKey?: string;
  toolCallId: string;
  requestPath: string;
  from?: number;
  lines?: number;
  returnedPath?: string;
  text?: string;
  disabled?: boolean;
  error?: string;
  scopeBlocked?: boolean;
}): Promise<void> {
  await appendRecallFeedbackRecord({
    cfg: params.cfg,
    agentId: params.agentId,
    record: {
      type: "memory-recall-feedback",
      action: "get",
      createdAt: new Date().toISOString(),
      toolCallId: params.toolCallId,
      agentId: params.agentId,
      sessionKey: params.agentSessionKey,
      requestPath: params.requestPath,
      from: params.from,
      lines: params.lines,
      returnedPath: params.returnedPath,
      disabled: params.disabled === true,
      error: params.error,
      scopeBlocked: params.scopeBlocked === true,
      empty: (params.text ?? "").length === 0,
      textChars: (params.text ?? "").length,
    },
  });
}
