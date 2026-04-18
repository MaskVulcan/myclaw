import {
  jsonResult,
  readNumberParam,
  readStringParam,
  type AnyAgentTool,
  type OpenClawConfig,
} from "openclaw/plugin-sdk/memory-core-host-runtime-core";
import { resolveMemoryRecallSupplementGet, runMemoryRecallSearchBroker } from "./recall-broker.js";
import {
  recordMemoryGetRecallFeedback,
  recordMemorySearchRecallFeedback,
} from "./recall-feedback.js";
import { parseRecallLineAnchor } from "./recall-paths.js";
import { loadMemoryRecallPolicy } from "./recall-policy.js";
import {
  evaluateRecallPathAccess,
  filterRecallSearchResultsByScope,
  prioritizeRecallSearchResultsForProjectScope,
} from "./recall-scope-filter.js";
import {
  annotatePreferredGets,
  rememberRecallSearchResults,
  resolveCitationBoundGet,
} from "./recall-session-state.js";
import {
  clampResultsByInjectedChars,
  decorateCitations,
  resolveMemoryCitationsMode,
  shouldIncludeCitations,
} from "./tools.citations.js";
import {
  buildMemorySearchUnavailableResult,
  createMemoryTool,
  getMemoryManagerContext,
  getMemoryManagerContextWithPurpose,
  loadMemoryToolRuntime,
  MemoryGetSchema,
  MemorySearchSchema,
} from "./tools.shared.js";

export function createMemorySearchTool(options: {
  config?: OpenClawConfig;
  agentSessionKey?: string;
  workspaceDir?: string;
  activeProjectId?: string;
}): AnyAgentTool | null {
  return createMemoryTool({
    options,
    label: "Memory Search",
    name: "memory_search",
    description:
      "Mandatory recall step: search MEMORY.md, memory/**/*.md, and registered structured memory corpora before answering questions about prior work, decisions, dates, people, preferences, projects, meetings, or todos; returns top snippets with paths/citations and may include preferredGet ranges for follow-up memory_get. If response has disabled=true, memory retrieval is unavailable and should be surfaced to the user.",
    parameters: MemorySearchSchema,
    execute:
      ({ cfg, agentId }) =>
      async (toolCallId, params) => {
        const query = readStringParam(params, "query", { required: true });
        const maxResults = readNumberParam(params, "maxResults");
        const minScore = readNumberParam(params, "minScore");
        const { resolveMemoryBackendConfig } = await loadMemoryToolRuntime();
        const recallPolicy = loadMemoryRecallPolicy({
          cfg,
          agentId,
          workspaceDir: options.workspaceDir,
        });
        const citationsMode = resolveMemoryCitationsMode(cfg);
        const includeCitations = shouldIncludeCitations({
          mode: citationsMode,
          sessionKey: options.agentSessionKey,
        });
        const memory = await getMemoryManagerContext({ cfg, agentId });
        const primaryManager = "error" in memory ? null : memory.manager;
        const primaryMemoryError = "error" in memory ? memory.error : undefined;
        const hasPrimaryMemory = primaryManager !== null;
        const recallExecution = await runMemoryRecallSearchBroker({
          cfg,
          agentId,
          workspaceDir: options.workspaceDir,
          agentSessionKey: options.agentSessionKey,
          query,
          maxResults: maxResults ?? undefined,
          minScore: minScore ?? undefined,
          primarySearch: hasPrimaryMemory
            ? (searchQuery, searchOptions) => primaryManager.search(searchQuery, searchOptions)
            : undefined,
        });
        const { results: scopeFilteredResults, blockedCount } = filterRecallSearchResultsByScope({
          results: recallExecution.results,
          sessionKey: options.agentSessionKey,
          activeProjectId: options.activeProjectId,
        });
        const prioritizedResults = prioritizeRecallSearchResultsForProjectScope({
          results: scopeFilteredResults,
          activeProjectId: options.activeProjectId,
          enabled: recallPolicy.preferProjectScopedSearch,
        });
        if (recallExecution.primaryError && prioritizedResults.length === 0) {
          const unavailable = buildMemorySearchUnavailableResult(recallExecution.primaryError);
          rememberRecallSearchResults({
            sessionKey: options.agentSessionKey,
            results: [],
          });
          await recordMemorySearchRecallFeedback({
            cfg,
            agentId,
            agentSessionKey: options.agentSessionKey,
            toolCallId,
            query,
            maxResults: maxResults ?? undefined,
            minScore: minScore ?? undefined,
            disabled: unavailable.disabled,
            unavailable: unavailable.unavailable,
            error: unavailable.error,
            scopeBlockedCount: blockedCount,
            results: [],
          });
          return jsonResult(unavailable);
        }
        if (!hasPrimaryMemory && prioritizedResults.length === 0) {
          const unavailable = buildMemorySearchUnavailableResult(primaryMemoryError);
          rememberRecallSearchResults({
            sessionKey: options.agentSessionKey,
            results: [],
          });
          await recordMemorySearchRecallFeedback({
            cfg,
            agentId,
            agentSessionKey: options.agentSessionKey,
            toolCallId,
            query,
            maxResults: maxResults ?? undefined,
            minScore: minScore ?? undefined,
            disabled: unavailable.disabled,
            unavailable: unavailable.unavailable,
            error: unavailable.error,
            scopeBlockedCount: 0,
            results: [],
          });
          return jsonResult(unavailable);
        }
        try {
          const primaryStatus = primaryManager?.status() ?? null;
          const decorated = decorateCitations(prioritizedResults, includeCitations);
          const resolved = resolveMemoryBackendConfig({ cfg, agentId });
          const results =
            primaryStatus?.backend === "qmd"
              ? clampResultsByInjectedChars(decorated, resolved.qmd?.limits.maxInjectedChars)
              : decorated;
          rememberRecallSearchResults({
            sessionKey: options.agentSessionKey,
            results,
          });
          const surfacedResults = recallPolicy.preferCitationBoundGets
            ? annotatePreferredGets(results)
            : results;
          const searchMode = (primaryStatus?.custom as { searchMode?: string } | undefined)
            ?.searchMode;
          const supplementWarning =
            !hasPrimaryMemory && prioritizedResults.length > 0
              ? {
                  warning: `Primary memory search is unavailable; returned ${prioritizedResults.length} structured recall result(s) from registered corpus supplements.`,
                }
              : {};
          await recordMemorySearchRecallFeedback({
            cfg,
            agentId,
            agentSessionKey: options.agentSessionKey,
            toolCallId,
            query,
            maxResults: maxResults ?? undefined,
            minScore: minScore ?? undefined,
            backend: primaryStatus?.backend,
            provider: primaryStatus?.provider,
            model: primaryStatus?.model,
            fallback: primaryStatus?.fallback,
            citations: citationsMode,
            mode: searchMode,
            error: recallExecution.primaryError,
            scopeBlockedCount: blockedCount,
            results: surfacedResults,
          });
          return jsonResult({
            results: surfacedResults,
            provider: primaryStatus?.provider,
            model: primaryStatus?.model,
            fallback: primaryStatus?.fallback,
            citations: citationsMode,
            mode: searchMode,
            ...(blockedCount > 0 ? { scopeFilter: { blockedCount } } : {}),
            recallPolicy: {
              preferCitationBoundGets: recallPolicy.preferCitationBoundGets,
              preferProjectScopedSearch: recallPolicy.preferProjectScopedSearch,
            },
            ...supplementWarning,
          });
        } catch (err) {
          const message =
            recallExecution.primaryError ?? (err instanceof Error ? err.message : String(err));
          const unavailable = buildMemorySearchUnavailableResult(message);
          rememberRecallSearchResults({
            sessionKey: options.agentSessionKey,
            results: [],
          });
          await recordMemorySearchRecallFeedback({
            cfg,
            agentId,
            agentSessionKey: options.agentSessionKey,
            toolCallId,
            query,
            maxResults: maxResults ?? undefined,
            minScore: minScore ?? undefined,
            disabled: unavailable.disabled,
            unavailable: unavailable.unavailable,
            error: unavailable.error,
            scopeBlockedCount: 0,
            results: [],
          });
          return jsonResult(unavailable);
        }
      },
  });
}

export function createMemoryGetTool(options: {
  config?: OpenClawConfig;
  agentSessionKey?: string;
  workspaceDir?: string;
  activeProjectId?: string;
}): AnyAgentTool | null {
  return createMemoryTool({
    options,
    label: "Memory Get",
    name: "memory_get",
    description:
      "Safe targeted read from MEMORY.md, memory/**/*.md, or a structured recall path returned by memory_search. Use after memory_search to pull only the needed lines or structured record and keep context small. When recall policy prefers citation-bound gets, omitting from/lines for a path from the latest memory_search result reuses that cited range automatically.",
    parameters: MemoryGetSchema,
    execute:
      ({ cfg, agentId }) =>
      async (toolCallId, params) => {
        const relPath = readStringParam(params, "path", { required: true });
        const from = readNumberParam(params, "from", { integer: true });
        const lines = readNumberParam(params, "lines", { integer: true });
        const anchoredPath = parseRecallLineAnchor(relPath);
        const recallPolicy = loadMemoryRecallPolicy({
          cfg,
          agentId,
          workspaceDir: options.workspaceDir,
        });
        const pathAccess = evaluateRecallPathAccess({
          path: anchoredPath.path,
          sessionKey: options.agentSessionKey,
          activeProjectId: options.activeProjectId,
        });
        if (!pathAccess.allow) {
          const result = {
            path: relPath,
            text: "",
            disabled: true,
            error: pathAccess.reason ?? "memory path is unavailable in the current scope",
          };
          await recordMemoryGetRecallFeedback({
            cfg,
            agentId,
            agentSessionKey: options.agentSessionKey,
            toolCallId,
            requestPath: relPath,
            returnedPath: result.path,
            text: result.text,
            disabled: result.disabled,
            error: result.error,
            scopeBlocked: true,
          });
          return jsonResult(result);
        }
        const citationBoundGet =
          recallPolicy.preferCitationBoundGets && from === undefined && lines === undefined
            ? resolveCitationBoundGet({
                sessionKey: options.agentSessionKey,
                path: anchoredPath.path,
              })
            : null;
        const effectiveFrom = from ?? anchoredPath.from ?? citationBoundGet?.from;
        const effectiveLines = lines ?? anchoredPath.lines ?? citationBoundGet?.lines;
        const responseMetadata =
          recallPolicy.preferCitationBoundGets ||
          citationBoundGet ||
          anchoredPath.from !== undefined
            ? {
                recallPolicy: {
                  preferCitationBoundGets: recallPolicy.preferCitationBoundGets,
                  citationBound: citationBoundGet !== null,
                },
                ...(citationBoundGet?.citation
                  ? { citation: citationBoundGet.citation }
                  : anchoredPath.from !== undefined
                    ? { citation: relPath }
                    : {}),
                ...(effectiveFrom !== undefined ? { from: effectiveFrom } : {}),
                ...(effectiveLines !== undefined ? { lines: effectiveLines } : {}),
              }
            : {};
        const supplementResult = await resolveMemoryRecallSupplementGet({
          cfg,
          agentId,
          workspaceDir: options.workspaceDir,
          agentSessionKey: options.agentSessionKey,
          lookup: relPath,
          fromLine: effectiveFrom,
          lineCount: effectiveLines,
        });
        if (supplementResult) {
          const result = {
            path: supplementResult.path,
            text: supplementResult.text,
            ...responseMetadata,
            ...(supplementResult.corpus ? { corpus: supplementResult.corpus } : {}),
            ...(supplementResult.title ? { title: supplementResult.title } : {}),
            ...(supplementResult.kind ? { kind: supplementResult.kind } : {}),
            ...(supplementResult.fromLine !== undefined
              ? { fromLine: supplementResult.fromLine }
              : {}),
            ...(supplementResult.lineCount !== undefined
              ? { lineCount: supplementResult.lineCount }
              : {}),
            ...(supplementResult.provenanceLabel
              ? { provenanceLabel: supplementResult.provenanceLabel }
              : {}),
            ...(supplementResult.sourceType ? { sourceType: supplementResult.sourceType } : {}),
            ...(supplementResult.sourcePath ? { sourcePath: supplementResult.sourcePath } : {}),
            ...(supplementResult.updatedAt ? { updatedAt: supplementResult.updatedAt } : {}),
          };
          await recordMemoryGetRecallFeedback({
            cfg,
            agentId,
            agentSessionKey: options.agentSessionKey,
            toolCallId,
            requestPath: relPath,
            from: effectiveFrom,
            lines: effectiveLines,
            returnedPath: result.path,
            text: result.text,
            scopeBlocked: false,
          });
          return jsonResult(result);
        }
        const { readAgentMemoryFile, resolveMemoryBackendConfig } = await loadMemoryToolRuntime();
        const resolved = resolveMemoryBackendConfig({ cfg, agentId });
        if (resolved.backend === "builtin") {
          try {
            const result = await readAgentMemoryFile({
              cfg,
              agentId,
              relPath: anchoredPath.path,
              from: effectiveFrom,
              lines: effectiveLines,
            });
            await recordMemoryGetRecallFeedback({
              cfg,
              agentId,
              agentSessionKey: options.agentSessionKey,
              toolCallId,
              requestPath: relPath,
              from: effectiveFrom,
              lines: effectiveLines,
              returnedPath: result.path,
              text: result.text,
              scopeBlocked: false,
            });
            return jsonResult({ ...result, ...responseMetadata });
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            const result = {
              path: relPath,
              text: "",
              disabled: true,
              error: message,
              ...responseMetadata,
            };
            await recordMemoryGetRecallFeedback({
              cfg,
              agentId,
              agentSessionKey: options.agentSessionKey,
              toolCallId,
              requestPath: relPath,
              from: effectiveFrom,
              lines: effectiveLines,
              returnedPath: result.path,
              text: result.text,
              disabled: result.disabled,
              error: result.error,
              scopeBlocked: false,
            });
            return jsonResult(result);
          }
        }
        const memory = await getMemoryManagerContextWithPurpose({
          cfg,
          agentId,
          purpose: "status",
        });
        if ("error" in memory) {
          const result = {
            path: relPath,
            text: "",
            disabled: true,
            error: memory.error,
            ...responseMetadata,
          };
          await recordMemoryGetRecallFeedback({
            cfg,
            agentId,
            agentSessionKey: options.agentSessionKey,
            toolCallId,
            requestPath: relPath,
            from: effectiveFrom,
            lines: effectiveLines,
            returnedPath: result.path,
            text: result.text,
            disabled: result.disabled,
            error: result.error,
            scopeBlocked: false,
          });
          return jsonResult(result);
        }
        try {
          const result = await memory.manager.readFile({
            relPath: anchoredPath.path,
            from: effectiveFrom,
            lines: effectiveLines,
          });
          await recordMemoryGetRecallFeedback({
            cfg,
            agentId,
            agentSessionKey: options.agentSessionKey,
            toolCallId,
            requestPath: relPath,
            from: effectiveFrom,
            lines: effectiveLines,
            returnedPath: result.path,
            text: result.text,
            scopeBlocked: false,
          });
          return jsonResult({ ...result, ...responseMetadata });
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          const result = {
            path: relPath,
            text: "",
            disabled: true,
            error: message,
            ...responseMetadata,
          };
          await recordMemoryGetRecallFeedback({
            cfg,
            agentId,
            agentSessionKey: options.agentSessionKey,
            toolCallId,
            requestPath: relPath,
            from: effectiveFrom,
            lines: effectiveLines,
            returnedPath: result.path,
            text: result.text,
            disabled: result.disabled,
            error: result.error,
            scopeBlocked: false,
          });
          return jsonResult(result);
        }
      },
  });
}
