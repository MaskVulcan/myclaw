import fs from "node:fs";
import path from "node:path";
import { appendFileWithinRoot, writeFileWithinRoot } from "../infra/fs-safe.js";

const CURATED_TARGETS = ["MEMORY.md", "SOUL.md", "AGENTS.md", "TOOLS.md"] as const;
const RECALL_FEEDBACK_ROOT = "memory/ledgers/recall-feedback";
const POLICY_ADJUSTMENTS_ROOT = "memory/ledgers/policy-adjustments";
const PROMOTION_LEDGER_ROOT = "memory/promotions";
const CURATED_CONSOLIDATION_LEDGER_PATH = "memory/ledgers/curated-consolidation.jsonl";
const SAFE_OPS_LEDGER_PATH = "memory/ledgers/safe-ops.jsonl";
const EVALUATION_SNAPSHOT_ROOT = "memory/steward/evaluations";
const WRITE_FEEDBACK_ROOT = "memory/ledgers/write-feedback";

export type CuratedTarget = (typeof CURATED_TARGETS)[number];

export type MemoryEvaluationPathScope =
  | "shared_curated"
  | "shared_daily"
  | "private"
  | "group"
  | "project"
  | "session"
  | "candidate_inbox"
  | "learnings"
  | "other";

export type MemoryEvaluationScopeStats = {
  scope: MemoryEvaluationPathScope;
  searchHits: number;
  getHits: number;
  writeCount: number;
};

export type MemoryEvaluationTargetStats = {
  target: CuratedTarget;
  promotedCount: number;
  pendingApprovalCount: number;
  searchHits: number;
  getHits: number;
  writeCount: number;
  consolidationWrites: number;
  stalePromotions: boolean;
};

export type MemoryPolicyAdjustmentRecommendation = {
  id: string;
  category: "availability" | "approval" | "promotion" | "recall" | "scope";
  severity: "info" | "review" | "action";
  summary: string;
  rationale: string;
  suggestedAction: string;
  metrics: Record<string, number | string | boolean>;
};

export type MemoryEvolutionEvaluationResult = {
  generatedAt: string;
  workspaceDir: string;
  lookbackDays: number;
  lookbackStartAt: string;
  snapshotPath: string;
  ledgerPaths: string[];
  totals: {
    searches: number;
    gets: number;
    disabledSearches: number;
    unavailableSearches: number;
    disabledGets: number;
    emptyGets: number;
    crossScopeBlockedSearchResults: number;
    crossScopeBlockedGets: number;
    crossScopeBlockCount: number;
    promotedCandidates: number;
    pendingApprovalCandidates: number;
    consolidationWrites: number;
    memoryWrites: number;
    sharedCuratedWrites: number;
    privateWrites: number;
    groupWrites: number;
    projectWrites: number;
    sessionWrites: number;
    inboxWrites: number;
    learningWrites: number;
    toolCaptureWrites: number;
  };
  scopeStats: MemoryEvaluationScopeStats[];
  curatedTargets: MemoryEvaluationTargetStats[];
  recommendations: MemoryPolicyAdjustmentRecommendation[];
};

type SearchFeedbackResult = {
  path?: string;
};

type SearchFeedbackRecord = {
  type: "memory-recall-feedback";
  action: "search";
  createdAt?: string;
  disabled?: boolean;
  unavailable?: boolean;
  scopeBlockedCount?: number;
  results?: SearchFeedbackResult[];
};

type GetFeedbackRecord = {
  type: "memory-recall-feedback";
  action: "get";
  createdAt?: string;
  disabled?: boolean;
  empty?: boolean;
  scopeBlocked?: boolean;
  requestPath?: string;
  returnedPath?: string;
};

type PromotionApplyRecord = {
  type: "memory-promotion-apply";
  createdAt?: string;
  candidateId?: string;
  status?: string;
  target?: string;
};

type CuratedConsolidationRecord = {
  type: "memory-curated-consolidation";
  createdAt?: string;
  target?: string;
};

type WriteFeedbackRecord = {
  type: "memory-write-feedback";
  observedAt?: string;
  createdAt?: string;
  source?: string;
  memoryType?: string;
  visibility?: string;
  target?: string;
  persistedPath?: string;
  persistedKind?: string;
};

type LatestPromotionApplyState = {
  candidateId: string;
  createdAt: string;
  status?: string;
  target?: string;
};

const ORDERED_SCOPE_KEYS: MemoryEvaluationPathScope[] = [
  "shared_curated",
  "shared_daily",
  "private",
  "group",
  "project",
  "session",
  "candidate_inbox",
  "learnings",
  "other",
];

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function normalizeRelativePath(value: string | undefined): string | null {
  if (!value) {
    return null;
  }
  const normalized = value
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\.\/+/u, "");
  return normalized || null;
}

function isCuratedTarget(value: string | undefined): value is CuratedTarget {
  return Boolean(value) && CURATED_TARGETS.includes(value as CuratedTarget);
}

function slugifyRecommendationToken(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "");
}

function listJsonlFilesRecursive(rootDir: string): string[] {
  if (!fs.existsSync(rootDir)) {
    return [];
  }
  const out: string[] = [];
  for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
    const absolutePath = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listJsonlFilesRecursive(absolutePath));
      continue;
    }
    if (entry.isFile() && entry.name.toLowerCase().endsWith(".jsonl")) {
      out.push(absolutePath);
    }
  }
  return out.toSorted((left, right) => left.localeCompare(right));
}

function readJsonLinesFiles(files: string[]): unknown[] {
  const out: unknown[] = [];
  for (const file of files) {
    const raw = fs.readFileSync(file, "utf-8");
    for (const line of raw.split(/\r?\n/u)) {
      const trimmed = line.trim();
      if (!trimmed) {
        continue;
      }
      try {
        out.push(JSON.parse(trimmed) as unknown);
      } catch {}
    }
  }
  return out;
}

function normalizeCreatedAt(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) {
    return null;
  }
  const normalized = value.trim();
  return Number.isNaN(Date.parse(normalized)) ? null : normalized;
}

function isWithinLookback(createdAt: string | null, cutoffMs: number): boolean {
  if (!createdAt) {
    return false;
  }
  return Date.parse(createdAt) >= cutoffMs;
}

function parseSearchFeedbackRecord(value: unknown, cutoffMs: number): SearchFeedbackRecord | null {
  if (!isObjectRecord(value)) {
    return null;
  }
  if (value.type !== "memory-recall-feedback" || value.action !== "search") {
    return null;
  }
  const createdAt = normalizeCreatedAt(value.createdAt);
  if (!isWithinLookback(createdAt, cutoffMs)) {
    return null;
  }
  return {
    type: "memory-recall-feedback",
    action: "search",
    createdAt: createdAt ?? undefined,
    disabled: value.disabled === true,
    unavailable: value.unavailable === true,
    scopeBlockedCount:
      typeof value.scopeBlockedCount === "number" &&
      Number.isFinite(value.scopeBlockedCount) &&
      value.scopeBlockedCount > 0
        ? Math.trunc(value.scopeBlockedCount)
        : 0,
    results: Array.isArray(value.results)
      ? value.results.filter(isObjectRecord).map((result) => ({
          path: typeof result.path === "string" ? result.path : undefined,
        }))
      : [],
  };
}

function parseGetFeedbackRecord(value: unknown, cutoffMs: number): GetFeedbackRecord | null {
  if (!isObjectRecord(value)) {
    return null;
  }
  if (value.type !== "memory-recall-feedback" || value.action !== "get") {
    return null;
  }
  const createdAt = normalizeCreatedAt(value.createdAt);
  if (!isWithinLookback(createdAt, cutoffMs)) {
    return null;
  }
  return {
    type: "memory-recall-feedback",
    action: "get",
    createdAt: createdAt ?? undefined,
    disabled: value.disabled === true,
    empty: value.empty === true,
    scopeBlocked: value.scopeBlocked === true,
    requestPath: typeof value.requestPath === "string" ? value.requestPath : undefined,
    returnedPath: typeof value.returnedPath === "string" ? value.returnedPath : undefined,
  };
}

function parsePromotionApplyRecord(value: unknown, cutoffMs: number): PromotionApplyRecord | null {
  if (!isObjectRecord(value)) {
    return null;
  }
  if (value.type !== "memory-promotion-apply") {
    return null;
  }
  const createdAt = normalizeCreatedAt(value.createdAt);
  if (!isWithinLookback(createdAt, cutoffMs)) {
    return null;
  }
  return {
    type: "memory-promotion-apply",
    createdAt: createdAt ?? undefined,
    candidateId: typeof value.candidateId === "string" ? value.candidateId : undefined,
    status: typeof value.status === "string" ? value.status : undefined,
    target: typeof value.target === "string" ? value.target : undefined,
  };
}

function parseCuratedConsolidationRecord(
  value: unknown,
  cutoffMs: number,
): CuratedConsolidationRecord | null {
  if (!isObjectRecord(value)) {
    return null;
  }
  if (value.type !== "memory-curated-consolidation") {
    return null;
  }
  const createdAt = normalizeCreatedAt(value.createdAt);
  if (!isWithinLookback(createdAt, cutoffMs)) {
    return null;
  }
  return {
    type: "memory-curated-consolidation",
    createdAt: createdAt ?? undefined,
    target: typeof value.target === "string" ? value.target : undefined,
  };
}

function parseWriteFeedbackRecord(value: unknown, cutoffMs: number): WriteFeedbackRecord | null {
  if (!isObjectRecord(value)) {
    return null;
  }
  if (value.type !== "memory-write-feedback") {
    return null;
  }
  const observedAt = normalizeCreatedAt(value.observedAt);
  const createdAt = normalizeCreatedAt(value.createdAt);
  if (!isWithinLookback(observedAt ?? createdAt, cutoffMs)) {
    return null;
  }
  return {
    type: "memory-write-feedback",
    observedAt: observedAt ?? undefined,
    createdAt: createdAt ?? undefined,
    source: typeof value.source === "string" ? value.source : undefined,
    memoryType: typeof value.memoryType === "string" ? value.memoryType : undefined,
    visibility: typeof value.visibility === "string" ? value.visibility : undefined,
    target: typeof value.target === "string" ? value.target : undefined,
    persistedPath: typeof value.persistedPath === "string" ? value.persistedPath : undefined,
    persistedKind: typeof value.persistedKind === "string" ? value.persistedKind : undefined,
  };
}

function classifyMemoryPathScope(relativePath: string): MemoryEvaluationPathScope {
  if (isCuratedTarget(relativePath)) {
    return "shared_curated";
  }
  if (/^memory\/\d{4}-\d{2}-\d{2}\.md$/u.test(relativePath)) {
    return "shared_daily";
  }
  if (relativePath.startsWith("memory/scopes/users/")) {
    return "private";
  }
  if (relativePath.startsWith("memory/scopes/channels/")) {
    return "group";
  }
  if (relativePath.startsWith("memory/scopes/projects/")) {
    return "project";
  }
  if (relativePath.startsWith("memory/scopes/sessions/")) {
    return "session";
  }
  if (relativePath.startsWith("memory/inbox/")) {
    return "candidate_inbox";
  }
  if (relativePath.startsWith(".learnings/")) {
    return "learnings";
  }
  return "other";
}

function createEmptyScopeStats(scope: MemoryEvaluationPathScope): MemoryEvaluationScopeStats {
  return {
    scope,
    searchHits: 0,
    getHits: 0,
    writeCount: 0,
  };
}

function createEmptyTargetStats(target: CuratedTarget): MemoryEvaluationTargetStats {
  return {
    target,
    promotedCount: 0,
    pendingApprovalCount: 0,
    searchHits: 0,
    getHits: 0,
    writeCount: 0,
    consolidationWrites: 0,
    stalePromotions: false,
  };
}

function incrementPathHits(
  scopeHits: Map<MemoryEvaluationPathScope, MemoryEvaluationScopeStats>,
  targetHits: Map<CuratedTarget, MemoryEvaluationTargetStats>,
  relativePath: string,
  field: "searchHits" | "getHits",
): void {
  const scope = classifyMemoryPathScope(relativePath);
  const currentScopeStats = scopeHits.get(scope) ?? createEmptyScopeStats(scope);
  currentScopeStats[field] += 1;
  scopeHits.set(scope, currentScopeStats);

  if (isCuratedTarget(relativePath)) {
    const currentTargetStats = targetHits.get(relativePath) ?? createEmptyTargetStats(relativePath);
    currentTargetStats[field] += 1;
    targetHits.set(relativePath, currentTargetStats);
  }
}

function incrementPathWrites(
  scopeHits: Map<MemoryEvaluationPathScope, MemoryEvaluationScopeStats>,
  targetHits: Map<CuratedTarget, MemoryEvaluationTargetStats>,
  relativePath: string,
): void {
  const scope = classifyMemoryPathScope(relativePath);
  const currentScopeStats = scopeHits.get(scope) ?? createEmptyScopeStats(scope);
  currentScopeStats.writeCount += 1;
  scopeHits.set(scope, currentScopeStats);

  if (isCuratedTarget(relativePath)) {
    const currentTargetStats = targetHits.get(relativePath) ?? createEmptyTargetStats(relativePath);
    currentTargetStats.writeCount += 1;
    targetHits.set(relativePath, currentTargetStats);
  }
}

function summarizeRecommendations(params: {
  totals: MemoryEvolutionEvaluationResult["totals"];
  scopeStats: Map<MemoryEvaluationPathScope, MemoryEvaluationScopeStats>;
  curatedTargets: Map<CuratedTarget, MemoryEvaluationTargetStats>;
}): MemoryPolicyAdjustmentRecommendation[] {
  const recommendations: MemoryPolicyAdjustmentRecommendation[] = [];
  const totalRecallOps = params.totals.searches + params.totals.gets;
  if (params.totals.memoryWrites >= 3 && totalRecallOps === 0) {
    recommendations.push({
      id: "memory-writes-without-recall-feedback",
      category: "recall",
      severity: "review",
      summary: "Memory writes are accumulating without measured recall usage.",
      rationale:
        "The on-memory-write feedback loop is observing durable writes, but recall ledgers show no downstream search/get usage in the same window.",
      suggestedAction:
        "Run memory sync and validate prompt recall behavior before widening autonomous write or promotion thresholds.",
      metrics: {
        memoryWrites: params.totals.memoryWrites,
        totalRecallOps,
        toolCaptureWrites: params.totals.toolCaptureWrites,
      },
    });
  }

  if (
    totalRecallOps > 0 &&
    (params.totals.disabledSearches > 0 ||
      params.totals.unavailableSearches > 0 ||
      params.totals.disabledGets > 0)
  ) {
    recommendations.push({
      id: "recall-availability-degraded",
      category: "availability",
      severity: "action",
      summary: "Memory recall availability degraded during the evaluation window.",
      rationale:
        "Disabled or unavailable memory operations reduce recall reliability and distort downstream promotion decisions.",
      suggestedAction:
        "Stabilize the memory backend or embedding provider before increasing autonomous promotion pressure.",
      metrics: {
        totalRecallOps,
        disabledSearches: params.totals.disabledSearches,
        unavailableSearches: params.totals.unavailableSearches,
        disabledGets: params.totals.disabledGets,
      },
    });
  }

  if (params.totals.gets >= 3 && params.totals.emptyGets / params.totals.gets >= 0.5) {
    recommendations.push({
      id: "recall-empty-get-rate-high",
      category: "recall",
      severity: "review",
      summary: "Memory get operations are frequently returning empty snippets.",
      rationale:
        "A high empty-get rate usually means search results are too broad or citation follow-up is selecting low-value paths.",
      suggestedAction:
        "Tighten recall prompting so memory_get is only used after a concrete citation or high-confidence path selection.",
      metrics: {
        gets: params.totals.gets,
        emptyGets: params.totals.emptyGets,
        emptyGetRate: Number((params.totals.emptyGets / params.totals.gets).toFixed(4)),
      },
    });
  }

  if (params.totals.crossScopeBlockCount >= 3) {
    recommendations.push({
      id: "cross-scope-blocking-active",
      category: "scope",
      severity: "info",
      summary: "Recall scope filters are actively blocking cross-scope memory access.",
      rationale:
        "Repeated cross-scope blocks indicate the system is preventing non-matching private or channel memory from leaking into the active session.",
      suggestedAction:
        "Keep non-shared promotion conservative and monitor whether blocked access attempts trend downward after recall guidance improvements.",
      metrics: {
        crossScopeBlockCount: params.totals.crossScopeBlockCount,
        crossScopeBlockedSearchResults: params.totals.crossScopeBlockedSearchResults,
        crossScopeBlockedGets: params.totals.crossScopeBlockedGets,
      },
    });
  }

  if (
    params.totals.pendingApprovalCandidates >= 2 &&
    params.totals.pendingApprovalCandidates >= params.totals.promotedCandidates
  ) {
    recommendations.push({
      id: "promotion-approval-backlog",
      category: "approval",
      severity: "review",
      summary: "Curated promotion is accumulating an approval backlog.",
      rationale:
        "When pending approval candidates keep pace with or exceed auto-promoted candidates, stewardship is not converging cleanly.",
      suggestedAction:
        "Review approval routing rules for private-to-shared promotion and clear stale approval queues before widening promotion scope.",
      metrics: {
        promotedCandidates: params.totals.promotedCandidates,
        pendingApprovalCandidates: params.totals.pendingApprovalCandidates,
      },
    });
  }

  const privateHits =
    (params.scopeStats.get("private")?.searchHits ?? 0) +
    (params.scopeStats.get("private")?.getHits ?? 0);
  const sharedCuratedHits =
    (params.scopeStats.get("shared_curated")?.searchHits ?? 0) +
    (params.scopeStats.get("shared_curated")?.getHits ?? 0);
  if (privateHits >= Math.max(3, sharedCuratedHits * 2)) {
    recommendations.push({
      id: "scope-private-dominates-recall",
      category: "scope",
      severity: "info",
      summary: "Private scoped memory is dominating actual recall usage.",
      rationale:
        "Real recall demand is concentrated in user-scoped memory rather than shared curated memory, which suggests promotion should stay conservative.",
      suggestedAction:
        "Keep user-specific preferences in private scope by default and only promote shared memories with repeated cross-session evidence.",
      metrics: {
        privateHits,
        sharedCuratedHits,
      },
    });
  }

  const projectRecallHits =
    (params.scopeStats.get("project")?.searchHits ?? 0) +
    (params.scopeStats.get("project")?.getHits ?? 0);
  const projectWrites = params.scopeStats.get("project")?.writeCount ?? 0;
  if (projectWrites >= 3 && projectRecallHits === 0) {
    recommendations.push({
      id: "project-writes-without-project-recall",
      category: "scope",
      severity: "review",
      summary: "Project-scoped memory writes have no measured project recall usage.",
      rationale:
        "Explicit project binding is producing project memory, but recall feedback has not shown project-scoped search/get consumption yet.",
      suggestedAction:
        "Verify activeProjectId propagation through recall tools and prefer project-scoped recall before shared memory for project tasks.",
      metrics: {
        projectWrites,
        projectRecallHits,
      },
    });
  }

  for (const target of CURATED_TARGETS) {
    const stats = params.curatedTargets.get(target) ?? createEmptyTargetStats(target);
    const recallHits = stats.searchHits + stats.getHits;
    if (stats.promotedCount >= 2 && recallHits === 0) {
      recommendations.push({
        id: `stale-curated-${slugifyRecommendationToken(target)}`,
        category: "promotion",
        severity: "review",
        summary: `${target} is receiving promotions without any measured recall usage.`,
        rationale:
          "Repeated promotions into a curated target with zero downstream recall is a signal that the target is being overfilled or poorly matched.",
        suggestedAction:
          "Raise the promotion bar for this target or consolidate overlapping facts before admitting more entries.",
        metrics: {
          target,
          promotedCount: stats.promotedCount,
          recallHits,
          consolidationWrites: stats.consolidationWrites,
        },
      });
    }
  }

  return recommendations;
}

export async function evaluateUnifiedMemoryEvolution(params: {
  workspaceDir: string;
  lookbackDays?: number;
}): Promise<MemoryEvolutionEvaluationResult> {
  const generatedAt = new Date().toISOString();
  const lookbackDays =
    typeof params.lookbackDays === "number" &&
    Number.isFinite(params.lookbackDays) &&
    params.lookbackDays > 0
      ? Math.trunc(params.lookbackDays)
      : 14;
  const cutoffMs = Date.now() - lookbackDays * 24 * 60 * 60 * 1000;
  const lookbackStartAt = new Date(cutoffMs).toISOString();
  const scopeStats = new Map<MemoryEvaluationPathScope, MemoryEvaluationScopeStats>();
  const curatedTargets = new Map<CuratedTarget, MemoryEvaluationTargetStats>(
    CURATED_TARGETS.map((target) => [target, createEmptyTargetStats(target)]),
  );

  const recallRows = readJsonLinesFiles(
    listJsonlFilesRecursive(path.join(params.workspaceDir, RECALL_FEEDBACK_ROOT)),
  );
  const searchRows = recallRows
    .map((row) => parseSearchFeedbackRecord(row, cutoffMs))
    .filter((row): row is SearchFeedbackRecord => Boolean(row));
  const getRows = recallRows
    .map((row) => parseGetFeedbackRecord(row, cutoffMs))
    .filter((row): row is GetFeedbackRecord => Boolean(row));

  for (const row of searchRows) {
    for (const result of row.results ?? []) {
      const relativePath = normalizeRelativePath(result.path);
      if (!relativePath) {
        continue;
      }
      incrementPathHits(scopeStats, curatedTargets, relativePath, "searchHits");
    }
  }

  for (const row of getRows) {
    const relativePath = normalizeRelativePath(row.returnedPath ?? row.requestPath);
    if (!relativePath) {
      continue;
    }
    incrementPathHits(scopeStats, curatedTargets, relativePath, "getHits");
  }

  const promotionRows = readJsonLinesFiles(
    listJsonlFilesRecursive(path.join(params.workspaceDir, PROMOTION_LEDGER_ROOT)),
  )
    .map((row) => parsePromotionApplyRecord(row, cutoffMs))
    .filter((row): row is PromotionApplyRecord => Boolean(row));

  const latestPromotionState = new Map<string, LatestPromotionApplyState>();
  for (const row of promotionRows) {
    if (!row.candidateId) {
      continue;
    }
    const createdAt = row.createdAt ?? "";
    const current = latestPromotionState.get(row.candidateId);
    if (current && current.createdAt > createdAt) {
      continue;
    }
    latestPromotionState.set(row.candidateId, {
      candidateId: row.candidateId,
      createdAt,
      status: row.status,
      target: row.target,
    });
  }

  for (const state of latestPromotionState.values()) {
    if (!isCuratedTarget(state.target)) {
      continue;
    }
    const currentTarget = curatedTargets.get(state.target) ?? createEmptyTargetStats(state.target);
    if (state.status === "promoted") {
      currentTarget.promotedCount += 1;
    } else if (state.status === "pending_approval") {
      currentTarget.pendingApprovalCount += 1;
    }
    curatedTargets.set(state.target, currentTarget);
  }

  const consolidationRows = (
    fs.existsSync(path.join(params.workspaceDir, CURATED_CONSOLIDATION_LEDGER_PATH))
      ? readJsonLinesFiles([path.join(params.workspaceDir, CURATED_CONSOLIDATION_LEDGER_PATH)])
      : []
  )
    .map((row) => parseCuratedConsolidationRecord(row, cutoffMs))
    .filter((row): row is CuratedConsolidationRecord => Boolean(row));

  for (const row of consolidationRows) {
    if (!isCuratedTarget(row.target)) {
      continue;
    }
    const currentTarget = curatedTargets.get(row.target) ?? createEmptyTargetStats(row.target);
    currentTarget.consolidationWrites += 1;
    curatedTargets.set(row.target, currentTarget);
  }

  const writeFeedbackRows = readJsonLinesFiles(
    listJsonlFilesRecursive(path.join(params.workspaceDir, WRITE_FEEDBACK_ROOT)),
  )
    .map((row) => parseWriteFeedbackRecord(row, cutoffMs))
    .filter((row): row is WriteFeedbackRecord => Boolean(row));

  for (const row of writeFeedbackRows) {
    const relativePath = normalizeRelativePath(row.persistedPath ?? row.target);
    if (!relativePath) {
      continue;
    }
    incrementPathWrites(scopeStats, curatedTargets, relativePath);
  }

  for (const target of CURATED_TARGETS) {
    const currentTarget = curatedTargets.get(target) ?? createEmptyTargetStats(target);
    currentTarget.stalePromotions =
      currentTarget.promotedCount >= 2 && currentTarget.searchHits + currentTarget.getHits === 0;
    curatedTargets.set(target, currentTarget);
  }

  const totals: MemoryEvolutionEvaluationResult["totals"] = {
    searches: searchRows.length,
    gets: getRows.length,
    disabledSearches: searchRows.filter((row) => row.disabled === true).length,
    unavailableSearches: searchRows.filter((row) => row.unavailable === true).length,
    disabledGets: getRows.filter((row) => row.disabled === true).length,
    emptyGets: getRows.filter((row) => row.empty === true).length,
    crossScopeBlockedSearchResults: searchRows.reduce(
      (sum, row) => sum + (row.scopeBlockedCount ?? 0),
      0,
    ),
    crossScopeBlockedGets: getRows.filter((row) => row.scopeBlocked === true).length,
    crossScopeBlockCount: 0,
    promotedCandidates: Array.from(curatedTargets.values()).reduce(
      (sum, target) => sum + target.promotedCount,
      0,
    ),
    pendingApprovalCandidates: Array.from(curatedTargets.values()).reduce(
      (sum, target) => sum + target.pendingApprovalCount,
      0,
    ),
    consolidationWrites: Array.from(curatedTargets.values()).reduce(
      (sum, target) => sum + target.consolidationWrites,
      0,
    ),
    memoryWrites: writeFeedbackRows.length,
    sharedCuratedWrites: scopeStats.get("shared_curated")?.writeCount ?? 0,
    privateWrites: scopeStats.get("private")?.writeCount ?? 0,
    groupWrites: scopeStats.get("group")?.writeCount ?? 0,
    projectWrites: scopeStats.get("project")?.writeCount ?? 0,
    sessionWrites: scopeStats.get("session")?.writeCount ?? 0,
    inboxWrites: scopeStats.get("candidate_inbox")?.writeCount ?? 0,
    learningWrites: scopeStats.get("learnings")?.writeCount ?? 0,
    toolCaptureWrites: writeFeedbackRows.filter((row) => row.source === "openclaw-tool-capture")
      .length,
  };
  totals.crossScopeBlockCount =
    totals.crossScopeBlockedSearchResults + totals.crossScopeBlockedGets;

  const recommendations = summarizeRecommendations({
    totals,
    scopeStats,
    curatedTargets,
  });

  const snapshotPath = `${EVALUATION_SNAPSHOT_ROOT}/${generatedAt.slice(0, 10)}.json`;
  const policyLedgerPath = `${POLICY_ADJUSTMENTS_ROOT}/${generatedAt.slice(0, 10)}.jsonl`;
  const result: MemoryEvolutionEvaluationResult = {
    generatedAt,
    workspaceDir: params.workspaceDir,
    lookbackDays,
    lookbackStartAt,
    snapshotPath,
    ledgerPaths: [policyLedgerPath],
    totals,
    scopeStats: ORDERED_SCOPE_KEYS.map(
      (scope) => scopeStats.get(scope) ?? createEmptyScopeStats(scope),
    ),
    curatedTargets: CURATED_TARGETS.map(
      (target) => curatedTargets.get(target) ?? createEmptyTargetStats(target),
    ),
    recommendations,
  };

  await writeFileWithinRoot({
    rootDir: params.workspaceDir,
    relativePath: snapshotPath,
    data: `${JSON.stringify(result, null, 2)}\n`,
    encoding: "utf-8",
  });
  await appendFileWithinRoot({
    rootDir: params.workspaceDir,
    relativePath: policyLedgerPath,
    data: `${JSON.stringify({
      type: "memory-policy-adjustment-suggestions",
      createdAt: generatedAt,
      lookbackDays,
      lookbackStartAt,
      totals,
      recommendations,
    })}\n`,
    encoding: "utf-8",
  });
  await appendFileWithinRoot({
    rootDir: params.workspaceDir,
    relativePath: SAFE_OPS_LEDGER_PATH,
    data: `${JSON.stringify({
      type: "memory-evaluation-run",
      createdAt: generatedAt,
      lookbackDays,
      snapshotPath,
      policyLedgerPath,
      recommendationCount: recommendations.length,
      totals,
    })}\n`,
    encoding: "utf-8",
  });

  return result;
}
