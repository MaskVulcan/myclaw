import type { OpenClawConfig } from "../config/config.js";
import { appendFileWithinRoot } from "../infra/fs-safe.js";
import type {
  MemoryGovernanceDecision,
  MemoryLifecycleCandidate,
  MemoryPromotionDecision,
} from "../plugins/memory-state.js";
import {
  evaluateRegisteredMemoryGovernancePolicies,
  runRegisteredMemoryPersistObservers,
  evaluateRegisteredMemoryPromotionPolicies,
} from "./orchestrator.js";
import { loadUnifiedMemoryPolicyState, resolvePromotionMinimumConfidence } from "./policy-state.js";
import {
  persistMemoryLifecycleCandidateToTarget,
  resolveMemoryLifecycleCandidateDateStamp,
  resolveMemoryLifecycleWriteTarget,
  type MemoryLifecycleWriteTarget,
  type PersistedMemoryLifecycleCandidateResult,
} from "./staging.js";

const SAFE_OPS_LEDGER_PATH = "memory/ledgers/safe-ops.jsonl";
const PROMOTION_LEDGER_PREFIX = "memory/promotions/";
const CURATED_PROMOTION_TARGETS = new Set(["MEMORY.md", "SOUL.md", "AGENTS.md", "TOOLS.md"]);

type MemoryLifecycleGovernanceDecisionRecord = {
  source: string;
  allow: boolean;
  reason?: string;
  metadata?: Record<string, unknown>;
};

type MemoryLifecyclePromotionDecisionRecord = {
  source: string;
  allow: boolean;
  target?: string;
  reason?: string;
  metadata?: Record<string, unknown>;
};

export type MemoryLifecycleGovernanceOutcome = {
  allowed: boolean;
  decisions: MemoryLifecycleGovernanceDecisionRecord[];
  blockedReasons: string[];
};

export type MemoryLifecyclePromotionOutcome = {
  eligible: boolean;
  recommendedTarget?: string;
  requiresApproval: boolean;
  decisions: MemoryLifecyclePromotionDecisionRecord[];
};

export type StageMemoryLifecycleCandidateResult = {
  requestedTarget: MemoryLifecycleWriteTarget;
  target: MemoryLifecycleWriteTarget;
  candidate: MemoryLifecycleCandidate;
  effectiveCandidate: MemoryLifecycleCandidate;
  governance: MemoryLifecycleGovernanceOutcome;
  promotion: MemoryLifecyclePromotionOutcome;
  persisted: PersistedMemoryLifecycleCandidateResult | null;
};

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

function cloneCandidateWithoutRelativePath(
  candidate: MemoryLifecycleCandidate,
): MemoryLifecycleCandidate {
  if (
    !candidate.metadata ||
    !Object.prototype.hasOwnProperty.call(candidate.metadata, "relativePath")
  ) {
    return candidate;
  }
  const metadata = { ...candidate.metadata };
  delete metadata.relativePath;
  return {
    ...candidate,
    metadata,
  };
}

function rewriteSecretRefOnlyCandidate(params: { candidate: MemoryLifecycleCandidate }): {
  candidate: MemoryLifecycleCandidate;
  target: MemoryLifecycleWriteTarget;
  governanceDecision: MemoryLifecycleGovernanceDecisionRecord;
} {
  const secretRef =
    typeof params.candidate.metadata?.secretRef === "string"
      ? params.candidate.metadata.secretRef.trim()
      : "";
  if (!secretRef) {
    return {
      candidate: params.candidate,
      target: resolveMemoryLifecycleWriteTarget(params.candidate),
      governanceDecision: {
        source: "built-in:secret-ref-only",
        allow: false,
        reason: "secret_ref_only candidates require metadata.secretRef",
      },
    };
  }

  const routingCandidate = cloneCandidateWithoutRelativePath({
    ...params.candidate,
    durability: "promotable",
  });
  const target = resolveMemoryLifecycleWriteTarget(routingCandidate);
  const effectiveCandidate: MemoryLifecycleCandidate = {
    ...routingCandidate,
    text: `Secret reference only. Review manually before promotion. Reference: ${secretRef}`,
    evidence: dedupePreserveOrder([
      ...(params.candidate.evidence ?? []),
      `Secret reference: ${secretRef}`,
    ]),
    tags: dedupePreserveOrder([...(params.candidate.tags ?? []), "secret-ref-only"]),
  };

  return {
    candidate: effectiveCandidate,
    target,
    governanceDecision: {
      source: "built-in:secret-ref-only",
      allow: target.kind === "candidate_inbox",
      reason:
        target.kind === "candidate_inbox"
          ? "secret_ref_only candidate rewritten to steward inbox"
          : "secret_ref_only candidate must persist to steward inbox only",
      metadata: {
        target: target.relativePath,
      },
    },
  };
}

function evaluateBuiltInScopeGovernance(params: {
  candidate: MemoryLifecycleCandidate;
  target: MemoryLifecycleWriteTarget;
}): MemoryLifecycleGovernanceDecisionRecord {
  const visibility = params.candidate.scope.visibility;
  const allowedKindsByVisibility: Record<string, Set<MemoryLifecycleWriteTarget["kind"]>> = {
    private: new Set([
      "user_scope",
      "meeting_note",
      "meeting_action_log",
      "session_scope",
      "candidate_inbox",
      "learnings",
      "corpus_manifest",
    ]),
    group: new Set([
      "group_scope",
      "meeting_note",
      "meeting_action_log",
      "session_scope",
      "candidate_inbox",
      "learnings",
      "corpus_manifest",
    ]),
    project: new Set([
      "project_scope",
      "project_event_log",
      "project_state",
      "meeting_note",
      "meeting_action_log",
      "corpus_manifest",
      "session_scope",
      "candidate_inbox",
      "learnings",
    ]),
    shared: new Set([
      "daily_note",
      "meeting_note",
      "meeting_action_log",
      "ontology_graph",
      "corpus_manifest",
      "session_scope",
      "candidate_inbox",
      "learnings",
    ]),
  };
  const allowedKinds = allowedKindsByVisibility[visibility] ?? allowedKindsByVisibility.shared;
  if (!allowedKinds.has(params.target.kind)) {
    return {
      source: "built-in:scope-routing",
      allow: false,
      reason: `${visibility} memory cannot persist to ${params.target.kind}`,
      metadata: {
        target: params.target.relativePath,
      },
    };
  }
  return {
    source: "built-in:scope-routing",
    allow: true,
    reason: `${visibility} memory routed to ${params.target.kind}`,
    metadata: {
      target: params.target.relativePath,
    },
  };
}

function evaluateBuiltInSensitivityGovernance(params: {
  candidate: MemoryLifecycleCandidate;
  target: MemoryLifecycleWriteTarget;
}): MemoryLifecycleGovernanceDecisionRecord {
  if (params.candidate.sensitivity === "secret_ref_only") {
    return {
      source: "built-in:sensitivity",
      allow: params.target.kind === "candidate_inbox",
      reason:
        params.target.kind === "candidate_inbox"
          ? "secret_ref_only candidate isolated in candidate inbox"
          : "secret_ref_only candidate cannot persist outside candidate inbox",
      metadata: {
        target: params.target.relativePath,
      },
    };
  }

  if (
    params.candidate.sensitivity !== "normal" &&
    params.target.kind === "daily_note" &&
    params.candidate.scope.visibility !== "shared"
  ) {
    return {
      source: "built-in:sensitivity",
      allow: false,
      reason: "non-shared sensitive memory cannot persist to shared daily notes",
      metadata: {
        target: params.target.relativePath,
      },
    };
  }

  return {
    source: "built-in:sensitivity",
    allow: true,
    reason: `${params.candidate.sensitivity} sensitivity accepted for ${params.target.kind}`,
  };
}

function evaluateBuiltInPromotion(
  candidate: MemoryLifecycleCandidate,
  params: {
    workspaceDir: string;
  },
): MemoryLifecyclePromotionDecisionRecord {
  if (candidate.sensitivity === "secret_ref_only") {
    return {
      source: "built-in:promotion",
      allow: false,
      reason: "secret_ref_only memory requires manual review",
    };
  }
  if (candidate.durability !== "promotable") {
    return {
      source: "built-in:promotion",
      allow: false,
      reason: "candidate is not marked promotable",
    };
  }

  const tags = new Set((candidate.tags ?? []).map((tag) => tag.toLowerCase()));
  let target: string = "MEMORY.md";
  let targetReason = "general long-term promotable memory";
  if (tags.has("tooling") || tags.has("tool") || tags.has("command") || tags.has("cli")) {
    target = "TOOLS.md";
    targetReason = "tooling-related promotable memory";
  } else if (
    tags.has("workflow") ||
    tags.has("agent") ||
    tags.has("process") ||
    tags.has("delegation")
  ) {
    target = "AGENTS.md";
    targetReason = "workflow-related promotable memory";
  } else if (candidate.memoryType === "preference" || candidate.memoryType === "persona") {
    target = "SOUL.md";
    targetReason = "behavior-related promotable memory";
  }

  const policy = loadUnifiedMemoryPolicyState({
    workspaceDir: params.workspaceDir,
  });
  const minimumConfidence = resolvePromotionMinimumConfidence({
    policy,
    target,
    visibility: candidate.scope.visibility,
  });
  if (candidate.confidence < minimumConfidence) {
    return {
      source: "built-in:promotion",
      allow: false,
      reason: `candidate confidence below promotion threshold (${minimumConfidence.toFixed(2)})`,
      metadata: {
        requiredConfidence: minimumConfidence,
        target,
      },
    };
  }
  return {
    source: "built-in:promotion",
    allow: true,
    target,
    reason: targetReason,
    metadata: {
      requiredConfidence: minimumConfidence,
    },
  };
}

function normalizeGovernanceDecision(
  source: string,
  decision: MemoryGovernanceDecision,
): MemoryLifecycleGovernanceDecisionRecord {
  return {
    source,
    allow: decision.allow,
    reason: decision.reason,
    metadata: decision.metadata,
  };
}

function normalizePromotionDecision(
  source: string,
  decision: MemoryPromotionDecision,
): MemoryLifecyclePromotionDecisionRecord {
  return {
    source,
    allow: decision.allow,
    target: decision.target,
    reason: decision.reason,
    metadata: decision.metadata,
  };
}

function resolvePromotionDecisions(params: {
  builtInDecision: MemoryLifecyclePromotionDecisionRecord;
  registeredResults: Awaited<ReturnType<typeof evaluateRegisteredMemoryPromotionPolicies>>;
}): MemoryLifecyclePromotionDecisionRecord[] {
  const normalizedRegistered = params.registeredResults.map((result) =>
    result.ok
      ? normalizePromotionDecision(`plugin:${result.pluginId}`, result.decision)
      : {
          source: `plugin:${result.pluginId}`,
          allow: false,
          reason: result.error,
        },
  );
  const hasSuccessfulRegisteredDecision = params.registeredResults.some((result) => result.ok);
  if (hasSuccessfulRegisteredDecision) {
    return normalizedRegistered;
  }
  return [params.builtInDecision, ...normalizedRegistered];
}

async function appendSafeOpsLedger(params: {
  workspaceDir: string;
  candidate: MemoryLifecycleCandidate;
  target: MemoryLifecycleWriteTarget;
  governance: MemoryLifecycleGovernanceOutcome;
  promotion: MemoryLifecyclePromotionOutcome;
  persisted: PersistedMemoryLifecycleCandidateResult | null;
}): Promise<void> {
  const line = `${JSON.stringify({
    type: "memory-lifecycle-stage",
    createdAt: new Date().toISOString(),
    candidateId: params.candidate.id,
    source: params.candidate.source,
    memoryType: params.candidate.memoryType,
    visibility: params.candidate.scope.visibility,
    sensitivity: params.candidate.sensitivity,
    target: params.target.relativePath,
    targetKind: params.target.kind,
    allowed: params.governance.allowed,
    blockedReasons: params.governance.blockedReasons,
    persisted: params.persisted != null,
    persistedPath: params.persisted?.target.relativePath,
    promotionTarget: params.promotion.recommendedTarget,
    promotionRequiresApproval: params.promotion.requiresApproval,
  })}\n`;
  await appendFileWithinRoot({
    rootDir: params.workspaceDir,
    relativePath: SAFE_OPS_LEDGER_PATH,
    data: line,
    encoding: "utf-8",
  });
}

async function appendPromotionLedger(params: {
  workspaceDir: string;
  candidate: MemoryLifecycleCandidate;
  promotion: MemoryLifecyclePromotionOutcome;
}): Promise<void> {
  if (
    params.candidate.durability !== "promotable" &&
    !params.promotion.eligible &&
    !params.promotion.recommendedTarget
  ) {
    return;
  }
  const ledgerRelativePath = `${PROMOTION_LEDGER_PREFIX}${resolveMemoryLifecycleCandidateDateStamp(params.candidate)}.jsonl`;
  const line = `${JSON.stringify({
    type: "memory-promotion-evaluation",
    createdAt: new Date().toISOString(),
    candidateId: params.candidate.id,
    source: params.candidate.source,
    memoryType: params.candidate.memoryType,
    visibility: params.candidate.scope.visibility,
    recommendedTarget: params.promotion.recommendedTarget,
    eligible: params.promotion.eligible,
    requiresApproval: params.promotion.requiresApproval,
    decisions: params.promotion.decisions,
  })}\n`;
  await appendFileWithinRoot({
    rootDir: params.workspaceDir,
    relativePath: ledgerRelativePath,
    data: line,
    encoding: "utf-8",
  });
}

export async function stageMemoryLifecycleCandidate(params: {
  workspaceDir: string;
  candidate: MemoryLifecycleCandidate;
  cfg?: OpenClawConfig;
  nowMs?: number;
  metadata?: Record<string, unknown>;
}): Promise<StageMemoryLifecycleCandidateResult> {
  const requestedTarget = resolveMemoryLifecycleWriteTarget(params.candidate);
  let effectiveCandidate = params.candidate;
  let effectiveTarget = requestedTarget;
  const builtInGovernanceDecisions: MemoryLifecycleGovernanceDecisionRecord[] = [];

  if (params.candidate.sensitivity === "secret_ref_only") {
    const rewritten = rewriteSecretRefOnlyCandidate({ candidate: params.candidate });
    effectiveCandidate = rewritten.candidate;
    effectiveTarget = rewritten.target;
    builtInGovernanceDecisions.push(rewritten.governanceDecision);
  }

  builtInGovernanceDecisions.push(
    evaluateBuiltInScopeGovernance({
      candidate: effectiveCandidate,
      target: effectiveTarget,
    }),
    evaluateBuiltInSensitivityGovernance({
      candidate: effectiveCandidate,
      target: effectiveTarget,
    }),
  );

  const registeredGovernanceResults = await evaluateRegisteredMemoryGovernancePolicies({
    operation: "persist",
    candidate: effectiveCandidate,
    cfg: params.cfg,
    nowMs: params.nowMs,
    metadata: {
      ...params.metadata,
      requestedTarget: requestedTarget.relativePath,
      target: effectiveTarget.relativePath,
    },
  });
  const registeredGovernanceDecisions = registeredGovernanceResults.map((result) =>
    result.ok
      ? normalizeGovernanceDecision(`plugin:${result.pluginId}`, result.decision)
      : {
          source: `plugin:${result.pluginId}`,
          allow: false,
          reason: result.error,
        },
  );

  const governanceDecisions = [...builtInGovernanceDecisions, ...registeredGovernanceDecisions];
  const blockedReasons = governanceDecisions
    .filter((decision) => !decision.allow)
    .map((decision) => decision.reason ?? `${decision.source} denied operation`);
  const governance: MemoryLifecycleGovernanceOutcome = {
    allowed: blockedReasons.length === 0,
    decisions: governanceDecisions,
    blockedReasons,
  };

  const builtInPromotion = evaluateBuiltInPromotion(effectiveCandidate, {
    workspaceDir: params.workspaceDir,
  });
  const registeredPromotionResults = await evaluateRegisteredMemoryPromotionPolicies({
    candidate: effectiveCandidate,
    cfg: params.cfg,
    nowMs: params.nowMs,
    metadata: params.metadata,
  });
  const promotionDecisions = resolvePromotionDecisions({
    builtInDecision: builtInPromotion,
    registeredResults: registeredPromotionResults,
  });
  const recommendedTarget = [...promotionDecisions]
    .toReversed()
    .find((decision) => decision.allow && decision.target)?.target;
  const requiresApproval = Boolean(
    recommendedTarget &&
    CURATED_PROMOTION_TARGETS.has(recommendedTarget) &&
    (effectiveCandidate.scope.visibility !== "shared" ||
      effectiveCandidate.sensitivity !== "normal"),
  );
  const promotion: MemoryLifecyclePromotionOutcome = {
    eligible: promotionDecisions.some((decision) => decision.allow),
    recommendedTarget,
    requiresApproval,
    decisions: promotionDecisions,
  };

  const persisted = governance.allowed
    ? await persistMemoryLifecycleCandidateToTarget({
        workspaceDir: params.workspaceDir,
        candidate: effectiveCandidate,
        target: effectiveTarget,
      })
    : null;

  await appendPromotionLedger({
    workspaceDir: params.workspaceDir,
    candidate: effectiveCandidate,
    promotion,
  });
  await appendSafeOpsLedger({
    workspaceDir: params.workspaceDir,
    candidate: effectiveCandidate,
    target: effectiveTarget,
    governance,
    promotion,
    persisted,
  });
  if (persisted) {
    await runRegisteredMemoryPersistObservers({
      cfg: params.cfg,
      workspaceDir: params.workspaceDir,
      nowMs: params.nowMs,
      metadata: params.metadata,
      candidate: params.candidate,
      effectiveCandidate,
      requestedTarget,
      target: effectiveTarget,
      persisted,
      governanceAllowed: governance.allowed,
      blockedReasons: governance.blockedReasons,
      promotionEligible: promotion.eligible,
      recommendedPromotionTarget: promotion.recommendedTarget,
      promotionRequiresApproval: promotion.requiresApproval,
    });
  }

  return {
    requestedTarget,
    target: effectiveTarget,
    candidate: params.candidate,
    effectiveCandidate,
    governance,
    promotion,
    persisted,
  };
}

export async function stageMemoryLifecycleCandidates(params: {
  workspaceDir: string;
  candidates: MemoryLifecycleCandidate[];
  cfg?: OpenClawConfig;
  nowMs?: number;
  metadata?: Record<string, unknown>;
}): Promise<StageMemoryLifecycleCandidateResult[]> {
  const results: StageMemoryLifecycleCandidateResult[] = [];
  for (const candidate of params.candidates) {
    results.push(
      await stageMemoryLifecycleCandidate({
        workspaceDir: params.workspaceDir,
        candidate,
        cfg: params.cfg,
        nowMs: params.nowMs,
        metadata: params.metadata,
      }),
    );
  }
  return results;
}
