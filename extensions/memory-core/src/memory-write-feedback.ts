import { appendFileWithinRoot } from "../../../src/infra/fs-safe.js";
import type {
  MemoryPersistObserver,
  MemoryPersistObserverContext,
} from "../../../src/plugins/memory-state.js";

const WRITE_FEEDBACK_LEDGER_PREFIX = "memory/ledgers/write-feedback";

function resolveObservedDateStamp(nowMs?: number): string {
  return new Date(nowMs ?? Date.now()).toISOString().slice(0, 10);
}

function readTitle(params: MemoryPersistObserverContext): string | undefined {
  const effectiveTitle = params.effectiveCandidate.metadata?.title;
  if (typeof effectiveTitle === "string" && effectiveTitle.trim()) {
    return effectiveTitle.trim();
  }
  const requestedTitle = params.candidate.metadata?.title;
  return typeof requestedTitle === "string" && requestedTitle.trim()
    ? requestedTitle.trim()
    : undefined;
}

async function appendWriteFeedbackLedger(params: MemoryPersistObserverContext): Promise<void> {
  const dateStamp = resolveObservedDateStamp(params.nowMs);
  const relativePath = `${WRITE_FEEDBACK_LEDGER_PREFIX}/${dateStamp}.jsonl`;
  const line = `${JSON.stringify({
    type: "memory-write-feedback",
    observedAt: new Date(params.nowMs ?? Date.now()).toISOString(),
    workspaceDir: params.workspaceDir,
    candidateId: params.candidate.id,
    effectiveCandidateId: params.effectiveCandidate.id,
    source: params.effectiveCandidate.source,
    sourceRef: params.effectiveCandidate.sourceRef,
    memoryType: params.effectiveCandidate.memoryType,
    durability: params.effectiveCandidate.durability,
    sensitivity: params.effectiveCandidate.sensitivity,
    visibility: params.effectiveCandidate.scope.visibility,
    projectId: params.effectiveCandidate.scope.projectId,
    sessionKey: params.effectiveCandidate.sessionKey ?? params.effectiveCandidate.scope.sessionKey,
    title: readTitle(params),
    createdAt: params.effectiveCandidate.createdAt,
    requestedTarget: params.requestedTarget.relativePath,
    requestedTargetKind: params.requestedTarget.kind,
    target: params.target.relativePath,
    targetKind: params.target.kind,
    action: params.persisted.action,
    persistedPath: params.persisted.target.relativePath,
    persistedKind: params.persisted.target.kind,
    auxiliaryPaths: params.persisted.auxiliaryRelativePaths,
    ledgerRelativePath: params.persisted.ledgerRelativePath,
    governanceAllowed: params.governanceAllowed,
    blockedReasons: params.blockedReasons,
    promotionEligible: params.promotionEligible,
    recommendedPromotionTarget: params.recommendedPromotionTarget,
    promotionRequiresApproval: params.promotionRequiresApproval,
    tags: params.effectiveCandidate.tags ?? [],
  })}\n`;
  await appendFileWithinRoot({
    rootDir: params.workspaceDir,
    relativePath,
    data: line,
    encoding: "utf-8",
  });
}

export const memoryWriteFeedbackObserver: MemoryPersistObserver = {
  async observe(params) {
    await appendWriteFeedbackLedger(params);
  },
};
