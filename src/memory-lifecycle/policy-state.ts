import fs from "node:fs";
import path from "node:path";
import { writeFileWithinRoot } from "../infra/fs-safe.js";

export const CURATED_TARGETS = ["MEMORY.md", "SOUL.md", "AGENTS.md", "TOOLS.md"] as const;
export const MEMORY_POLICY_STATE_PATH = "memory/policies/current.json";

export type CuratedTarget = (typeof CURATED_TARGETS)[number];

export type UnifiedMemoryPolicyState = {
  version: 1;
  updatedAt: string;
  promotion: {
    defaultMinimumConfidence: number;
    nonSharedScopeMinimumConfidence: number;
    targetMinimumConfidence: Partial<Record<CuratedTarget, number>>;
    autoApplyCuratedTargets: Partial<Record<CuratedTarget, boolean>>;
  };
  recall: {
    preferCitationBoundGets: boolean;
    preferProjectScopedSearch: boolean;
  };
  evolution: {
    lastAdjustmentAppliedAt?: string;
    lastAdjustmentSource?: string;
    appliedRecommendationIds: string[];
  };
};

function clampConfidence(value: number, fallback: number): number {
  if (!Number.isFinite(value)) {
    return fallback;
  }
  return Math.max(0, Math.min(1, Number(value.toFixed(4))));
}

function dedupePreserveOrder(values: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    const normalized = value.trim();
    if (!normalized || seen.has(normalized)) {
      continue;
    }
    seen.add(normalized);
    out.push(normalized);
  }
  return out;
}

export function isCuratedTarget(value: string | undefined): value is CuratedTarget {
  return Boolean(value) && CURATED_TARGETS.includes(value as CuratedTarget);
}

export function createDefaultUnifiedMemoryPolicyState(
  nowIso: string = new Date().toISOString(),
): UnifiedMemoryPolicyState {
  return {
    version: 1,
    updatedAt: nowIso,
    promotion: {
      defaultMinimumConfidence: 0.7,
      nonSharedScopeMinimumConfidence: 0.7,
      targetMinimumConfidence: {},
      autoApplyCuratedTargets: {
        "MEMORY.md": true,
        "SOUL.md": true,
        "AGENTS.md": true,
        "TOOLS.md": true,
      },
    },
    recall: {
      preferCitationBoundGets: false,
      preferProjectScopedSearch: false,
    },
    evolution: {
      appliedRecommendationIds: [],
    },
  };
}

function normalizeTargetMinimumConfidence(
  value: unknown,
  fallback: Partial<Record<CuratedTarget, number>>,
): Partial<Record<CuratedTarget, number>> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { ...fallback };
  }
  const next: Partial<Record<CuratedTarget, number>> = {};
  for (const target of CURATED_TARGETS) {
    const raw = (value as Record<string, unknown>)[target];
    if (typeof raw === "number") {
      next[target] = clampConfidence(raw, fallback[target] ?? 0.7);
    }
  }
  return next;
}

function normalizeAutoApplyCuratedTargets(
  value: unknown,
  fallback: Partial<Record<CuratedTarget, boolean>>,
): Partial<Record<CuratedTarget, boolean>> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { ...fallback };
  }
  const next: Partial<Record<CuratedTarget, boolean>> = {};
  for (const target of CURATED_TARGETS) {
    if (typeof (value as Record<string, unknown>)[target] === "boolean") {
      next[target] = (value as Record<string, unknown>)[target] === true;
    } else if (fallback[target] !== undefined) {
      next[target] = fallback[target];
    }
  }
  return next;
}

export function normalizeUnifiedMemoryPolicyState(
  value: unknown,
  nowIso: string = new Date().toISOString(),
): UnifiedMemoryPolicyState {
  const fallback = createDefaultUnifiedMemoryPolicyState(nowIso);
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return fallback;
  }
  const record = value as Record<string, unknown>;
  const promotion =
    record.promotion && typeof record.promotion === "object" && !Array.isArray(record.promotion)
      ? (record.promotion as Record<string, unknown>)
      : {};
  const recall =
    record.recall && typeof record.recall === "object" && !Array.isArray(record.recall)
      ? (record.recall as Record<string, unknown>)
      : {};
  const evolution =
    record.evolution && typeof record.evolution === "object" && !Array.isArray(record.evolution)
      ? (record.evolution as Record<string, unknown>)
      : {};

  return {
    version: 1,
    updatedAt:
      typeof record.updatedAt === "string" && record.updatedAt.trim() ? record.updatedAt : nowIso,
    promotion: {
      defaultMinimumConfidence:
        typeof promotion.defaultMinimumConfidence === "number"
          ? clampConfidence(
              promotion.defaultMinimumConfidence,
              fallback.promotion.defaultMinimumConfidence,
            )
          : fallback.promotion.defaultMinimumConfidence,
      nonSharedScopeMinimumConfidence:
        typeof promotion.nonSharedScopeMinimumConfidence === "number"
          ? clampConfidence(
              promotion.nonSharedScopeMinimumConfidence,
              fallback.promotion.nonSharedScopeMinimumConfidence,
            )
          : fallback.promotion.nonSharedScopeMinimumConfidence,
      targetMinimumConfidence: normalizeTargetMinimumConfidence(
        promotion.targetMinimumConfidence,
        fallback.promotion.targetMinimumConfidence,
      ),
      autoApplyCuratedTargets: normalizeAutoApplyCuratedTargets(
        promotion.autoApplyCuratedTargets,
        fallback.promotion.autoApplyCuratedTargets,
      ),
    },
    recall: {
      preferCitationBoundGets:
        typeof recall.preferCitationBoundGets === "boolean"
          ? recall.preferCitationBoundGets
          : fallback.recall.preferCitationBoundGets,
      preferProjectScopedSearch:
        typeof recall.preferProjectScopedSearch === "boolean"
          ? recall.preferProjectScopedSearch
          : fallback.recall.preferProjectScopedSearch,
    },
    evolution: {
      lastAdjustmentAppliedAt:
        typeof evolution.lastAdjustmentAppliedAt === "string"
          ? evolution.lastAdjustmentAppliedAt
          : undefined,
      lastAdjustmentSource:
        typeof evolution.lastAdjustmentSource === "string"
          ? evolution.lastAdjustmentSource
          : undefined,
      appliedRecommendationIds: Array.isArray(evolution.appliedRecommendationIds)
        ? dedupePreserveOrder(
            evolution.appliedRecommendationIds.filter(
              (entry): entry is string => typeof entry === "string",
            ),
          )
        : [],
    },
  };
}

export function loadUnifiedMemoryPolicyState(params: {
  workspaceDir: string;
  nowIso?: string;
}): UnifiedMemoryPolicyState {
  const absolutePath = path.join(params.workspaceDir, MEMORY_POLICY_STATE_PATH);
  const nowIso = params.nowIso ?? new Date().toISOString();
  if (!fs.existsSync(absolutePath)) {
    return createDefaultUnifiedMemoryPolicyState(nowIso);
  }
  try {
    const raw = fs.readFileSync(absolutePath, "utf-8");
    return normalizeUnifiedMemoryPolicyState(JSON.parse(raw) as unknown, nowIso);
  } catch {
    return createDefaultUnifiedMemoryPolicyState(nowIso);
  }
}

export async function writeUnifiedMemoryPolicyState(params: {
  workspaceDir: string;
  policy: UnifiedMemoryPolicyState;
}): Promise<void> {
  await writeFileWithinRoot({
    rootDir: params.workspaceDir,
    relativePath: MEMORY_POLICY_STATE_PATH,
    data: `${JSON.stringify(params.policy, null, 2)}\n`,
    encoding: "utf-8",
  });
}

export function resolvePromotionMinimumConfidence(params: {
  policy: UnifiedMemoryPolicyState;
  target?: string;
  visibility: string;
}): number {
  const defaultFloor = params.policy.promotion.defaultMinimumConfidence;
  const targetFloor = isCuratedTarget(params.target)
    ? params.policy.promotion.targetMinimumConfidence[params.target]
    : undefined;
  const visibilityFloor =
    params.visibility !== "shared"
      ? params.policy.promotion.nonSharedScopeMinimumConfidence
      : undefined;
  return Math.max(defaultFloor, targetFloor ?? defaultFloor, visibilityFloor ?? defaultFloor);
}

export function shouldAutoApplyCuratedTarget(params: {
  policy: UnifiedMemoryPolicyState;
  target: CuratedTarget;
}): boolean {
  return params.policy.promotion.autoApplyCuratedTargets[params.target] !== false;
}
