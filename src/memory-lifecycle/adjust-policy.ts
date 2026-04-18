import fs from "node:fs";
import path from "node:path";
import { appendFileWithinRoot } from "../infra/fs-safe.js";
import type { MemoryPolicyAdjustmentRecommendation } from "./evaluate.js";
import {
  CURATED_TARGETS,
  MEMORY_POLICY_STATE_PATH,
  isCuratedTarget,
  loadUnifiedMemoryPolicyState,
  writeUnifiedMemoryPolicyState,
  type UnifiedMemoryPolicyState,
} from "./policy-state.js";

const POLICY_ADJUSTMENTS_ROOT = "memory/ledgers/policy-adjustments";
const POLICY_APPLIED_ROOT = "memory/ledgers/policy-applied";
const SAFE_OPS_LEDGER_PATH = "memory/ledgers/safe-ops.jsonl";

type PolicyAdjustmentLedgerRow = {
  type: "memory-policy-adjustment-suggestions";
  createdAt: string;
  recommendations: MemoryPolicyAdjustmentRecommendation[];
};

export type MemoryPolicyAdjustmentAction = {
  recommendationId: string;
  path: string;
  previousValue: string | number | boolean | null;
  nextValue: string | number | boolean;
  rationale: string;
};

export type AdjustUnifiedMemoryPolicyResult = {
  generatedAt: string;
  workspaceDir: string;
  policyPath: string;
  sourceCreatedAt?: string;
  recommendationCount: number;
  changed: boolean;
  alreadyApplied: boolean;
  appliedActions: MemoryPolicyAdjustmentAction[];
  skippedRecommendationIds: string[];
  ledgerPaths: string[];
  policy: UnifiedMemoryPolicyState;
};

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

function readJsonLines(filePath: string): unknown[] {
  const raw = fs.readFileSync(filePath, "utf-8");
  return raw
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean)
    .flatMap((line) => {
      try {
        return [JSON.parse(line) as unknown];
      } catch {
        return [];
      }
    });
}

function parseAdjustmentLedgerRow(value: unknown): PolicyAdjustmentLedgerRow | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const record = value as Record<string, unknown>;
  if (record.type !== "memory-policy-adjustment-suggestions") {
    return null;
  }
  if (typeof record.createdAt !== "string" || !record.createdAt.trim()) {
    return null;
  }
  const recommendations = Array.isArray(record.recommendations)
    ? record.recommendations.filter(
        (entry): entry is MemoryPolicyAdjustmentRecommendation =>
          Boolean(entry) &&
          typeof entry === "object" &&
          !Array.isArray(entry) &&
          typeof (entry as { id?: unknown }).id === "string" &&
          typeof (entry as { category?: unknown }).category === "string" &&
          typeof (entry as { severity?: unknown }).severity === "string" &&
          typeof (entry as { summary?: unknown }).summary === "string" &&
          typeof (entry as { rationale?: unknown }).rationale === "string" &&
          typeof (entry as { suggestedAction?: unknown }).suggestedAction === "string" &&
          Boolean((entry as { metrics?: unknown }).metrics) &&
          typeof (entry as { metrics?: unknown }).metrics === "object" &&
          !Array.isArray((entry as { metrics?: unknown }).metrics),
      )
    : [];
  return {
    type: "memory-policy-adjustment-suggestions",
    createdAt: record.createdAt,
    recommendations,
  };
}

function loadLatestPolicyAdjustmentLedger(workspaceDir: string): PolicyAdjustmentLedgerRow | null {
  const files = listJsonlFilesRecursive(path.join(workspaceDir, POLICY_ADJUSTMENTS_ROOT));
  let latest: PolicyAdjustmentLedgerRow | null = null;
  for (const file of files) {
    for (const row of readJsonLines(file)) {
      const parsed = parseAdjustmentLedgerRow(row);
      if (!parsed) {
        continue;
      }
      if (!latest || latest.createdAt < parsed.createdAt) {
        latest = parsed;
      }
    }
  }
  return latest;
}

function appendAction(
  actions: MemoryPolicyAdjustmentAction[],
  params: {
    recommendationId: string;
    path: string;
    previousValue: string | number | boolean | null;
    nextValue: string | number | boolean;
    rationale: string;
  },
): void {
  if (params.previousValue === params.nextValue) {
    return;
  }
  actions.push({
    recommendationId: params.recommendationId,
    path: params.path,
    previousValue: params.previousValue,
    nextValue: params.nextValue,
    rationale: params.rationale,
  });
}

function maybeRaiseNumber(current: number, target: number): number {
  return Number(Math.max(current, target).toFixed(4));
}

function applyRecommendationToPolicy(
  policy: UnifiedMemoryPolicyState,
  recommendation: MemoryPolicyAdjustmentRecommendation,
  actions: MemoryPolicyAdjustmentAction[],
): boolean {
  let changed = false;

  if (recommendation.id === "recall-availability-degraded") {
    for (const target of CURATED_TARGETS) {
      const previous = policy.promotion.autoApplyCuratedTargets[target] !== false;
      if (!previous) {
        continue;
      }
      policy.promotion.autoApplyCuratedTargets[target] = false;
      appendAction(actions, {
        recommendationId: recommendation.id,
        path: `promotion.autoApplyCuratedTargets.${target}`,
        previousValue: previous,
        nextValue: false,
        rationale: recommendation.summary,
      });
      changed = true;
    }
    return changed;
  }

  if (recommendation.id === "promotion-approval-backlog") {
    const previous = policy.promotion.nonSharedScopeMinimumConfidence;
    const next = maybeRaiseNumber(previous, 0.82);
    policy.promotion.nonSharedScopeMinimumConfidence = next;
    appendAction(actions, {
      recommendationId: recommendation.id,
      path: "promotion.nonSharedScopeMinimumConfidence",
      previousValue: previous,
      nextValue: next,
      rationale: recommendation.summary,
    });
    return next !== previous;
  }

  if (recommendation.id === "memory-writes-without-recall-feedback") {
    const previousDefault = policy.promotion.defaultMinimumConfidence;
    const nextDefault = maybeRaiseNumber(previousDefault, 0.76);
    policy.promotion.defaultMinimumConfidence = nextDefault;
    appendAction(actions, {
      recommendationId: recommendation.id,
      path: "promotion.defaultMinimumConfidence",
      previousValue: previousDefault,
      nextValue: nextDefault,
      rationale: recommendation.summary,
    });

    const previousNonShared = policy.promotion.nonSharedScopeMinimumConfidence;
    const nextNonShared = maybeRaiseNumber(previousNonShared, 0.8);
    policy.promotion.nonSharedScopeMinimumConfidence = nextNonShared;
    appendAction(actions, {
      recommendationId: recommendation.id,
      path: "promotion.nonSharedScopeMinimumConfidence",
      previousValue: previousNonShared,
      nextValue: nextNonShared,
      rationale: recommendation.summary,
    });
    return nextDefault !== previousDefault || nextNonShared !== previousNonShared;
  }

  if (recommendation.id === "scope-private-dominates-recall") {
    const previous = policy.promotion.nonSharedScopeMinimumConfidence;
    const next = maybeRaiseNumber(previous, 0.78);
    policy.promotion.nonSharedScopeMinimumConfidence = next;
    appendAction(actions, {
      recommendationId: recommendation.id,
      path: "promotion.nonSharedScopeMinimumConfidence",
      previousValue: previous,
      nextValue: next,
      rationale: recommendation.summary,
    });
    return next !== previous;
  }

  if (recommendation.id === "recall-empty-get-rate-high") {
    const previous = policy.recall.preferCitationBoundGets;
    policy.recall.preferCitationBoundGets = true;
    appendAction(actions, {
      recommendationId: recommendation.id,
      path: "recall.preferCitationBoundGets",
      previousValue: previous,
      nextValue: true,
      rationale: recommendation.summary,
    });
    return previous !== true;
  }

  if (recommendation.id === "project-writes-without-project-recall") {
    const previous = policy.recall.preferProjectScopedSearch;
    policy.recall.preferProjectScopedSearch = true;
    appendAction(actions, {
      recommendationId: recommendation.id,
      path: "recall.preferProjectScopedSearch",
      previousValue: previous,
      nextValue: true,
      rationale: recommendation.summary,
    });
    return previous !== true;
  }

  const recommendationTarget =
    typeof recommendation.metrics.target === "string" ? recommendation.metrics.target : undefined;
  if (recommendation.id.startsWith("stale-curated-") && isCuratedTarget(recommendationTarget)) {
    const previous =
      policy.promotion.targetMinimumConfidence[recommendationTarget] ??
      policy.promotion.defaultMinimumConfidence;
    const next = Number(Math.min(previous + 0.05, 0.95).toFixed(4));
    policy.promotion.targetMinimumConfidence[recommendationTarget] = next;
    appendAction(actions, {
      recommendationId: recommendation.id,
      path: `promotion.targetMinimumConfidence.${recommendationTarget}`,
      previousValue: previous,
      nextValue: next,
      rationale: recommendation.summary,
    });
    return next !== previous;
  }

  return false;
}

async function appendPolicyAppliedLedgers(params: {
  workspaceDir: string;
  result: AdjustUnifiedMemoryPolicyResult;
}): Promise<void> {
  const ledgerRelativePath = `${POLICY_APPLIED_ROOT}/${params.result.generatedAt.slice(0, 10)}.jsonl`;
  const line = `${JSON.stringify({
    type: "memory-policy-applied",
    createdAt: params.result.generatedAt,
    sourceCreatedAt: params.result.sourceCreatedAt,
    policyPath: params.result.policyPath,
    recommendationCount: params.result.recommendationCount,
    changed: params.result.changed,
    alreadyApplied: params.result.alreadyApplied,
    appliedActions: params.result.appliedActions,
    skippedRecommendationIds: params.result.skippedRecommendationIds,
  })}\n`;
  await appendFileWithinRoot({
    rootDir: params.workspaceDir,
    relativePath: ledgerRelativePath,
    data: line,
    encoding: "utf-8",
  });
  await appendFileWithinRoot({
    rootDir: params.workspaceDir,
    relativePath: SAFE_OPS_LEDGER_PATH,
    data: `${JSON.stringify({
      type: "memory-policy-applied",
      createdAt: params.result.generatedAt,
      sourceCreatedAt: params.result.sourceCreatedAt,
      changed: params.result.changed,
      alreadyApplied: params.result.alreadyApplied,
      actionCount: params.result.appliedActions.length,
    })}\n`,
    encoding: "utf-8",
  });
}

export async function adjustUnifiedMemoryPolicy(params: {
  workspaceDir: string;
}): Promise<AdjustUnifiedMemoryPolicyResult> {
  const generatedAt = new Date().toISOString();
  const policyPath = MEMORY_POLICY_STATE_PATH;
  const policyAbsolutePath = path.join(params.workspaceDir, policyPath);
  const policyExisted = fs.existsSync(policyAbsolutePath);
  const latestLedger = loadLatestPolicyAdjustmentLedger(params.workspaceDir);
  const policy = loadUnifiedMemoryPolicyState({
    workspaceDir: params.workspaceDir,
    nowIso: generatedAt,
  });
  const appliedActions: MemoryPolicyAdjustmentAction[] = [];
  const skippedRecommendationIds: string[] = [];
  const recommendations = latestLedger?.recommendations ?? [];
  const alreadyApplied =
    Boolean(latestLedger?.createdAt) &&
    latestLedger?.createdAt === policy.evolution.lastAdjustmentSource;

  let changed = false;
  if (!alreadyApplied) {
    for (const recommendation of recommendations) {
      const didChange = applyRecommendationToPolicy(policy, recommendation, appliedActions);
      if (!didChange) {
        skippedRecommendationIds.push(recommendation.id);
        continue;
      }
      changed = true;
    }
    if (latestLedger?.createdAt) {
      policy.evolution.lastAdjustmentAppliedAt = generatedAt;
      policy.evolution.lastAdjustmentSource = latestLedger.createdAt;
      policy.evolution.appliedRecommendationIds = recommendations.map(
        (recommendation) => recommendation.id,
      );
    }
  }

  policy.updatedAt = generatedAt;

  if (changed || !policyExisted) {
    await writeUnifiedMemoryPolicyState({
      workspaceDir: params.workspaceDir,
      policy,
    });
  }

  const result: AdjustUnifiedMemoryPolicyResult = {
    generatedAt,
    workspaceDir: params.workspaceDir,
    policyPath,
    sourceCreatedAt: latestLedger?.createdAt,
    recommendationCount: recommendations.length,
    changed: changed || !policyExisted,
    alreadyApplied,
    appliedActions,
    skippedRecommendationIds,
    ledgerPaths: [
      `${params.workspaceDir}/${POLICY_APPLIED_ROOT}/${generatedAt.slice(0, 10)}.jsonl`,
    ],
    policy,
  };

  await appendPolicyAppliedLedgers({
    workspaceDir: params.workspaceDir,
    result,
  });
  return result;
}
