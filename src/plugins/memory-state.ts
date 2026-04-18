import type { OpenClawConfig } from "../config/config.js";
import type { MemoryCitationsMode } from "../config/types.memory.js";
import type {
  MemoryEmbeddingProbeResult,
  MemoryProviderStatus,
  MemorySyncProgressUpdate,
} from "../plugin-sdk/memory-core-host-engine-storage.js";

export type MemoryPromptSectionContext = {
  cfg?: OpenClawConfig;
  agentId?: string;
  workspaceDir?: string;
  sessionKey?: string;
  sessionId?: string;
  nowMs?: number;
  availableTools: Set<string>;
  citationsMode?: MemoryCitationsMode;
  activeProjectId?: string;
  contextFiles?: Array<{ path: string; content: string }>;
};

export type MemoryPromptSectionBuilder = (params: MemoryPromptSectionContext) => string[];

export type MemoryPrefetchContextFile = {
  path: string;
  content: string;
};

export type MemoryPrefetchContext = {
  cfg?: OpenClawConfig;
  agentId?: string;
  workspaceDir: string;
  sessionKey?: string;
  activeProjectId?: string;
  reason?: string;
  nowMs?: number;
  maxChars?: number;
};

export type MemoryLifecycleInitializeContext = MemoryPrefetchContext & {
  sessionId?: string;
  warn?: (message: string) => void;
};

export type MemoryPrefetchProvider = {
  prefetch(
    params: MemoryPrefetchContext,
  ): Promise<MemoryPrefetchContextFile[]> | MemoryPrefetchContextFile[];
  queuePrefetch?(params: MemoryPrefetchContext): Promise<void> | void;
};

export type MemoryCorpusSearchResult = {
  corpus: string;
  path: string;
  lookup?: string;
  title?: string;
  kind?: string;
  score: number;
  snippet: string;
  id?: string;
  startLine?: number;
  endLine?: number;
  citation?: string;
  source?: string;
  provenanceLabel?: string;
  sourceType?: string;
  sourcePath?: string;
  updatedAt?: string;
};

export type MemoryCorpusGetResult = {
  corpus: string;
  path: string;
  lookup?: string;
  title?: string;
  kind?: string;
  content: string;
  fromLine: number;
  lineCount: number;
  id?: string;
  provenanceLabel?: string;
  sourceType?: string;
  sourcePath?: string;
  updatedAt?: string;
};

export type MemoryCorpusContext = {
  cfg?: OpenClawConfig;
  agentId?: string;
  workspaceDir?: string;
  agentSessionKey?: string;
};

export type MemoryCorpusSupplement = {
  search(
    params: MemoryCorpusContext & {
      query: string;
      maxResults?: number;
    },
  ): Promise<MemoryCorpusSearchResult[]>;
  get(
    params: MemoryCorpusContext & {
      lookup: string;
      fromLine?: number;
      lineCount?: number;
    },
  ): Promise<MemoryCorpusGetResult | null>;
};

export type MemoryCorpusSupplementRegistration = {
  pluginId: string;
  supplement: MemoryCorpusSupplement;
};

export type MemoryPromptSupplementRegistration = {
  pluginId: string;
  builder: MemoryPromptSectionBuilder;
};

export type MemoryFlushPlan = {
  softThresholdTokens: number;
  forceFlushTranscriptBytes: number;
  reserveTokensFloor: number;
  prompt: string;
  systemPrompt: string;
  relativePath: string;
};

export type MemoryFlushPlanResolver = (params: {
  cfg?: OpenClawConfig;
  nowMs?: number;
}) => MemoryFlushPlan | null;

export type RegisteredMemorySearchManager = {
  status(): MemoryProviderStatus;
  probeEmbeddingAvailability(): Promise<MemoryEmbeddingProbeResult>;
  probeVectorAvailability(): Promise<boolean>;
  sync?(params?: {
    reason?: string;
    force?: boolean;
    sessionFiles?: string[];
    progress?: (update: MemorySyncProgressUpdate) => void;
  }): Promise<void>;
  close?(): Promise<void>;
};

export type MemoryRuntimeBackendConfig =
  | {
      backend: "builtin";
    }
  | {
      backend: "qmd";
      qmd?: object;
    };

export type MemoryPluginRuntime = {
  getMemorySearchManager(params: {
    cfg: OpenClawConfig;
    agentId: string;
    purpose?: "default" | "status";
  }): Promise<{
    manager: RegisteredMemorySearchManager | null;
    error?: string;
  }>;
  resolveMemoryBackendConfig(params: {
    cfg: OpenClawConfig;
    agentId: string;
  }): MemoryRuntimeBackendConfig;
  closeAllMemorySearchManagers?(): Promise<void>;
};

export type MemoryPluginPublicArtifactContentType = "markdown" | "json" | "text";

export type MemoryPluginPublicArtifact = {
  kind: string;
  workspaceDir: string;
  relativePath: string;
  absolutePath: string;
  agentIds: string[];
  contentType: MemoryPluginPublicArtifactContentType;
};

export type MemoryPluginPublicArtifactsProvider = {
  listArtifacts(params: { cfg: OpenClawConfig }): Promise<MemoryPluginPublicArtifact[]>;
};

export type MemoryPluginCapability = {
  orchestrator?: MemoryLifecycleOrchestrator;
  promptBuilder?: MemoryPromptSectionBuilder;
  flushPlanResolver?: MemoryFlushPlanResolver;
  runtime?: MemoryPluginRuntime;
  publicArtifacts?: MemoryPluginPublicArtifactsProvider;
  prefetchProvider?: MemoryPrefetchProvider;
};

export type MemoryPluginCapabilityRegistration = {
  pluginId: string;
  capability: MemoryPluginCapability;
};

export type MemoryLifecycleVisibility = "private" | "shared" | "group" | "project";

export type MemoryLifecycleCandidateType =
  | "daily_note"
  | "long_term_fact"
  | "preference"
  | "constraint"
  | "persona"
  | "corpus_document"
  | "meeting"
  | "action_item"
  | "project_event"
  | "learning"
  | "error"
  | "feature_request"
  | "ontology_entity"
  | "ontology_relation"
  | "digest_item"
  | "safe_ops_event";

export type MemoryLifecycleCandidateDurability = "transient" | "session" | "durable" | "promotable";

export type MemoryLifecycleCandidateSensitivity =
  | "normal"
  | "private"
  | "restricted"
  | "secret_ref_only";

export type MemoryLifecycleCandidateScope = {
  visibility: MemoryLifecycleVisibility;
  userId?: string;
  channelId?: string;
  chatId?: string;
  projectId?: string;
  sessionKey?: string;
};

export type MemoryLifecycleCandidate = {
  id: string;
  source: string;
  sourceRef?: string;
  agentId?: string;
  workspaceDir?: string;
  sessionKey?: string;
  scope: MemoryLifecycleCandidateScope;
  memoryType: MemoryLifecycleCandidateType;
  durability: MemoryLifecycleCandidateDurability;
  sensitivity: MemoryLifecycleCandidateSensitivity;
  confidence: number;
  text: string;
  evidence?: string[];
  tags?: string[];
  createdAt: string;
  metadata?: Record<string, unknown>;
};

export type MemoryCaptureContext = {
  cfg?: OpenClawConfig;
  agentId?: string;
  workspaceDir?: string;
  sessionKey?: string;
  source?: string;
  reason?: string;
  nowMs?: number;
  metadata?: Record<string, unknown>;
};

export type MemoryCaptureProvider = {
  capture(params: MemoryCaptureContext): Promise<MemoryLifecycleCandidate[]>;
};

export type MemoryCaptureProviderRegistration = {
  pluginId: string;
  provider: MemoryCaptureProvider;
};

export type MemoryMaintenanceContext = {
  cfg?: OpenClawConfig;
  agentId?: string;
  workspaceDir?: string;
  sessionKey?: string;
  reason?: string;
  nowMs?: number;
  metadata?: Record<string, unknown>;
};

export type MemoryMaintenanceResult = {
  jobId?: string;
  changed?: boolean;
  summary?: string;
  metadata?: Record<string, unknown>;
};

export type MemoryMaintenanceJob = {
  id: string;
  run(params: MemoryMaintenanceContext): Promise<MemoryMaintenanceResult | void | null>;
};

export type MemoryMaintenanceJobRegistration = {
  pluginId: string;
  job: MemoryMaintenanceJob;
};

export type MemoryPromotionDecision = {
  allow: boolean;
  target?: string;
  reason?: string;
  metadata?: Record<string, unknown>;
};

export type MemoryPromotionPolicy = {
  evaluate(params: {
    candidate: MemoryLifecycleCandidate;
    cfg?: OpenClawConfig;
    nowMs?: number;
    metadata?: Record<string, unknown>;
  }): Promise<MemoryPromotionDecision> | MemoryPromotionDecision;
};

export type MemoryPromotionPolicyRegistration = {
  pluginId: string;
  policy: MemoryPromotionPolicy;
};

export type MemoryPersistObserverTarget = {
  kind: string;
  mode: string;
  relativePath: string;
};

export type MemoryPersistObserverPersisted = {
  target: MemoryPersistObserverTarget;
  action: "append" | "write";
  absolutePath: string;
  ledgerRelativePath: string;
  auxiliaryRelativePaths: string[];
};

export type MemoryPersistObserverContext = {
  cfg?: OpenClawConfig;
  workspaceDir: string;
  nowMs?: number;
  metadata?: Record<string, unknown>;
  candidate: MemoryLifecycleCandidate;
  effectiveCandidate: MemoryLifecycleCandidate;
  requestedTarget: MemoryPersistObserverTarget;
  target: MemoryPersistObserverTarget;
  persisted: MemoryPersistObserverPersisted;
  governanceAllowed: boolean;
  blockedReasons: string[];
  promotionEligible: boolean;
  recommendedPromotionTarget?: string;
  promotionRequiresApproval: boolean;
};

export type MemoryPersistObserver = {
  observe(params: MemoryPersistObserverContext): Promise<void> | void;
};

export type MemoryPersistObserverRegistration = {
  pluginId: string;
  observer: MemoryPersistObserver;
};

export type MemoryGovernanceDecision = {
  allow: boolean;
  reason?: string;
  metadata?: Record<string, unknown>;
};

export type MemoryGovernancePolicy = {
  evaluate(params: {
    operation: string;
    candidate?: MemoryLifecycleCandidate;
    cfg?: OpenClawConfig;
    nowMs?: number;
    metadata?: Record<string, unknown>;
  }): Promise<MemoryGovernanceDecision> | MemoryGovernanceDecision;
};

export type MemoryGovernancePolicyRegistration = {
  pluginId: string;
  policy: MemoryGovernancePolicy;
};

export type MemoryLifecyclePersistContext = {
  cfg?: OpenClawConfig;
  workspaceDir: string;
  candidates: MemoryLifecycleCandidate[];
  nowMs?: number;
  metadata?: Record<string, unknown>;
};

export type MemoryLifecycleWriteTargetView = {
  kind: string;
  mode: string;
  relativePath: string;
};

export type MemoryLifecycleGovernanceOutcomeView = {
  allowed: boolean;
  blockedReasons: string[];
  decisions: Array<{
    source: string;
    allow: boolean;
    reason?: string;
    metadata?: Record<string, unknown>;
  }>;
};

export type MemoryLifecyclePromotionOutcomeView = {
  eligible: boolean;
  recommendedTarget?: string;
  requiresApproval: boolean;
  decisions: Array<{
    source: string;
    allow: boolean;
    target?: string;
    reason?: string;
    metadata?: Record<string, unknown>;
  }>;
};

export type MemoryLifecyclePersistResult = {
  requestedTarget: MemoryLifecycleWriteTargetView;
  target: MemoryLifecycleWriteTargetView;
  candidate: MemoryLifecycleCandidate;
  effectiveCandidate: MemoryLifecycleCandidate;
  governance: MemoryLifecycleGovernanceOutcomeView;
  promotion: MemoryLifecyclePromotionOutcomeView;
  persisted: MemoryPersistObserverPersisted | null;
};

export type MemoryLifecyclePromoteContext = {
  cfg?: OpenClawConfig;
  workspaceDir: string;
  limit?: number;
  nowMs?: number;
  metadata?: Record<string, unknown>;
};

export type MemoryLifecyclePromoteResult = {
  generatedAt: string;
  workspaceDir: string;
  scannedCandidates?: number;
  promotedCount?: number;
  pendingApprovalCount?: number;
  skippedCount?: number;
  plans?: unknown[];
  metadata?: Record<string, unknown>;
};

export type MemoryLifecycleArchiveContext = {
  cfg?: OpenClawConfig;
  workspaceDir: string;
  retainDailyDays?: number;
  nowMs?: number;
  metadata?: Record<string, unknown>;
};

export type MemoryLifecycleArchiveResult = {
  generatedAt: string;
  workspaceDir: string;
  archivePaths?: string[];
  artifactPaths?: string[];
  ledgerPaths?: string[];
  metadata?: Record<string, unknown>;
};

export type MemoryLifecycleMaintainContext = MemoryMaintenanceContext & {
  jobId?: string;
};

export type MemoryLifecycleMaintainResult =
  | {
      pluginId: string;
      jobId: string;
      ok: true;
      result: MemoryMaintenanceResult | null;
    }
  | {
      pluginId: string;
      jobId: string;
      ok: false;
      error: string;
    };

export type MemoryLifecycleOrchestrator = {
  initialize?(params: MemoryLifecycleInitializeContext): Promise<void> | void;
  buildSystemPrompt?(params: MemoryPromptSectionContext): string[];
  prefetch?(
    params: MemoryPrefetchContext,
  ): Promise<MemoryPrefetchContextFile[]> | MemoryPrefetchContextFile[];
  queuePrefetch?(params: MemoryPrefetchContext): Promise<void> | void;
  capture?(params: MemoryCaptureContext): Promise<MemoryLifecycleCandidate[]>;
  persist?(params: MemoryLifecyclePersistContext): Promise<MemoryLifecyclePersistResult[]>;
  promote?(params: MemoryLifecyclePromoteContext): Promise<MemoryLifecyclePromoteResult>;
  archive?(params: MemoryLifecycleArchiveContext): Promise<MemoryLifecycleArchiveResult>;
  maintain?(params: MemoryLifecycleMaintainContext): Promise<MemoryLifecycleMaintainResult[]>;
};

export type MemoryPluginStateSnapshot = {
  capability?: MemoryPluginCapabilityRegistration;
  corpusSupplements: MemoryCorpusSupplementRegistration[];
  promptSupplements: MemoryPromptSupplementRegistration[];
  captureProviders: MemoryCaptureProviderRegistration[];
  persistObservers: MemoryPersistObserverRegistration[];
  maintenanceJobs: MemoryMaintenanceJobRegistration[];
  promotionPolicies: MemoryPromotionPolicyRegistration[];
  governancePolicies: MemoryGovernancePolicyRegistration[];
  promptBuilder?: MemoryPromptSectionBuilder;
  flushPlanResolver?: MemoryFlushPlanResolver;
  runtime?: MemoryPluginRuntime;
};

const memoryPluginState: MemoryPluginStateSnapshot = {
  corpusSupplements: [],
  promptSupplements: [],
  captureProviders: [],
  persistObservers: [],
  maintenanceJobs: [],
  promotionPolicies: [],
  governancePolicies: [],
};

function cloneCapabilityRegistration(
  registration: MemoryPluginCapabilityRegistration | undefined,
): MemoryPluginCapabilityRegistration | undefined {
  return registration
    ? {
        pluginId: registration.pluginId,
        capability: { ...registration.capability },
      }
    : undefined;
}

export function registerMemoryCorpusSupplement(
  pluginId: string,
  supplement: MemoryCorpusSupplement,
): void {
  memoryPluginState.corpusSupplements = [
    ...memoryPluginState.corpusSupplements,
    {
      pluginId,
      supplement,
    },
  ];
}

export function registerMemoryCapability(
  pluginId: string,
  capability: MemoryPluginCapability,
): void {
  memoryPluginState.capability = {
    pluginId,
    capability: { ...capability },
  };
}

export function getMemoryCapabilityRegistration(): MemoryPluginCapabilityRegistration | undefined {
  return cloneCapabilityRegistration(memoryPluginState.capability);
}

export function listMemoryCorpusSupplements(): MemoryCorpusSupplementRegistration[] {
  return [...memoryPluginState.corpusSupplements];
}

/** @deprecated Use registerMemoryCapability(pluginId, { promptBuilder }) instead. */
export function registerMemoryPromptSection(builder: MemoryPromptSectionBuilder): void {
  memoryPluginState.promptBuilder = builder;
}

export function registerMemoryPromptSupplement(
  pluginId: string,
  builder: MemoryPromptSectionBuilder,
): void {
  memoryPluginState.promptSupplements = [
    ...memoryPluginState.promptSupplements,
    {
      pluginId,
      builder,
    },
  ];
}

export function buildMemoryPromptSection(params: MemoryPromptSectionContext): string[] {
  const primary =
    memoryPluginState.capability?.capability.orchestrator?.buildSystemPrompt?.(params) ??
    memoryPluginState.capability?.capability.promptBuilder?.(params) ??
    memoryPluginState.promptBuilder?.(params) ??
    [];
  const supplements = memoryPluginState.promptSupplements
    .toSorted((left, right) => left.pluginId.localeCompare(right.pluginId))
    .flatMap((registration) => registration.builder(params));
  return [...primary, ...supplements];
}

export function getMemoryPromptSectionBuilder(): MemoryPromptSectionBuilder | undefined {
  return (
    memoryPluginState.capability?.capability.orchestrator?.buildSystemPrompt ??
    memoryPluginState.capability?.capability.promptBuilder ??
    memoryPluginState.promptBuilder
  );
}

export function listMemoryPromptSupplements(): MemoryPromptSupplementRegistration[] {
  return [...memoryPluginState.promptSupplements];
}

/** @deprecated Use registerMemoryCapability(pluginId, { flushPlanResolver }) instead. */
export function registerMemoryFlushPlanResolver(resolver: MemoryFlushPlanResolver): void {
  memoryPluginState.flushPlanResolver = resolver;
}

export function resolveMemoryFlushPlan(params: {
  cfg?: OpenClawConfig;
  nowMs?: number;
}): MemoryFlushPlan | null {
  return (
    memoryPluginState.capability?.capability.flushPlanResolver?.(params) ??
    memoryPluginState.flushPlanResolver?.(params) ??
    null
  );
}

export function getMemoryFlushPlanResolver(): MemoryFlushPlanResolver | undefined {
  return (
    memoryPluginState.capability?.capability.flushPlanResolver ??
    memoryPluginState.flushPlanResolver
  );
}

/** @deprecated Use registerMemoryCapability(pluginId, { runtime }) instead. */
export function registerMemoryRuntime(runtime: MemoryPluginRuntime): void {
  memoryPluginState.runtime = runtime;
}

export function getMemoryRuntime(): MemoryPluginRuntime | undefined {
  return memoryPluginState.capability?.capability.runtime ?? memoryPluginState.runtime;
}

export function getMemoryPublicArtifactsProvider():
  | MemoryPluginPublicArtifactsProvider
  | undefined {
  return memoryPluginState.capability?.capability.publicArtifacts;
}

export function getMemoryPrefetchProvider(): MemoryPrefetchProvider | undefined {
  return memoryPluginState.capability?.capability.prefetchProvider;
}

export function getMemoryLifecycleOrchestrator(): MemoryLifecycleOrchestrator | undefined {
  return memoryPluginState.capability?.capability.orchestrator;
}

function flattenCaptureCandidates(
  results: Array<{
    ok: boolean;
    candidates: MemoryLifecycleCandidate[];
  }>,
): MemoryLifecycleCandidate[] {
  const candidates: MemoryLifecycleCandidate[] = [];
  for (const result of results) {
    if (!result.ok || result.candidates.length === 0) {
      continue;
    }
    candidates.push(...result.candidates);
  }
  return candidates;
}

export async function initializeMemoryLifecycle(
  params: MemoryLifecycleInitializeContext,
): Promise<void> {
  const orchestrator = getMemoryLifecycleOrchestrator();
  if (orchestrator?.initialize) {
    await orchestrator.initialize(params);
    return;
  }
  const provider = getMemoryPrefetchProvider();
  if (!provider?.queuePrefetch) {
    return;
  }
  await provider.queuePrefetch(params);
}

export async function resolveMemoryPrefetchContextFiles(
  params: MemoryPrefetchContext,
): Promise<MemoryPrefetchContextFile[]> {
  const orchestrator = getMemoryLifecycleOrchestrator();
  if (orchestrator?.prefetch) {
    return await orchestrator.prefetch(params);
  }
  const provider = getMemoryPrefetchProvider();
  if (!provider) {
    return [];
  }
  return await provider.prefetch(params);
}

export async function queueMemoryPrefetch(params: MemoryPrefetchContext): Promise<void> {
  const orchestrator = getMemoryLifecycleOrchestrator();
  if (orchestrator?.queuePrefetch) {
    await orchestrator.queuePrefetch(params);
    return;
  }
  const provider = getMemoryPrefetchProvider();
  if (!provider?.queuePrefetch) {
    return;
  }
  await provider.queuePrefetch(params);
}

export async function captureMemoryLifecycleCandidates(
  params: MemoryCaptureContext,
): Promise<MemoryLifecycleCandidate[]> {
  const orchestrator = getMemoryLifecycleOrchestrator();
  if (orchestrator?.capture) {
    return await orchestrator.capture(params);
  }
  const lifecycle = await import("../memory-lifecycle/orchestrator.js");
  return flattenCaptureCandidates(await lifecycle.runRegisteredMemoryCaptureProviders(params));
}

export async function persistMemoryLifecycleCandidates(
  params: MemoryLifecyclePersistContext,
): Promise<MemoryLifecyclePersistResult[]> {
  const orchestrator = getMemoryLifecycleOrchestrator();
  if (orchestrator?.persist) {
    return await orchestrator.persist(params);
  }
  const lifecycle = await import("../memory-lifecycle/pipeline.js");
  return await lifecycle.stageMemoryLifecycleCandidates(params);
}

export async function promoteMemoryLifecycle(
  params: MemoryLifecyclePromoteContext,
): Promise<MemoryLifecyclePromoteResult> {
  const orchestrator = getMemoryLifecycleOrchestrator();
  if (orchestrator?.promote) {
    return await orchestrator.promote(params);
  }
  const lifecycle = await import("../memory-lifecycle/curated-promotion.js");
  return await lifecycle.promoteEligibleCuratedMemoryCandidates({
    workspaceDir: params.workspaceDir,
    limit: params.limit,
  });
}

export async function archiveMemoryLifecycle(
  params: MemoryLifecycleArchiveContext,
): Promise<MemoryLifecycleArchiveResult> {
  const orchestrator = getMemoryLifecycleOrchestrator();
  if (orchestrator?.archive) {
    return await orchestrator.archive(params);
  }
  const lifecycle = await import("../memory-lifecycle/archive.js");
  return await lifecycle.generateUnifiedArchiveRollups({
    workspaceDir: params.workspaceDir,
    retainDailyDays: params.retainDailyDays,
  });
}

export async function maintainMemoryLifecycle(
  params: MemoryLifecycleMaintainContext,
): Promise<MemoryLifecycleMaintainResult[]> {
  const orchestrator = getMemoryLifecycleOrchestrator();
  if (orchestrator?.maintain) {
    return await orchestrator.maintain(params);
  }
  const lifecycle = await import("../memory-lifecycle/orchestrator.js");
  if (params.jobId?.trim()) {
    return await lifecycle.runRegisteredMemoryMaintenanceJobById({
      ...params,
      jobId: params.jobId.trim(),
    });
  }
  return await lifecycle.runRegisteredMemoryMaintenanceJobs(params);
}

export function hasMemoryRuntime(): boolean {
  return getMemoryRuntime() !== undefined;
}

export function registerMemoryCaptureProvider(
  pluginId: string,
  provider: MemoryCaptureProvider,
): void {
  memoryPluginState.captureProviders = [
    ...memoryPluginState.captureProviders,
    {
      pluginId,
      provider,
    },
  ];
}

export function listMemoryCaptureProviders(): MemoryCaptureProviderRegistration[] {
  return [...memoryPluginState.captureProviders];
}

export function registerMemoryPersistObserver(
  pluginId: string,
  observer: MemoryPersistObserver,
): void {
  memoryPluginState.persistObservers = [
    ...memoryPluginState.persistObservers,
    {
      pluginId,
      observer,
    },
  ];
}

export function listMemoryPersistObservers(): MemoryPersistObserverRegistration[] {
  return [...memoryPluginState.persistObservers];
}

export function registerMemoryMaintenanceJob(pluginId: string, job: MemoryMaintenanceJob): void {
  memoryPluginState.maintenanceJobs = [
    ...memoryPluginState.maintenanceJobs,
    {
      pluginId,
      job,
    },
  ];
}

export function listMemoryMaintenanceJobs(): MemoryMaintenanceJobRegistration[] {
  return [...memoryPluginState.maintenanceJobs];
}

export function registerMemoryPromotionPolicy(
  pluginId: string,
  policy: MemoryPromotionPolicy,
): void {
  memoryPluginState.promotionPolicies = [
    ...memoryPluginState.promotionPolicies,
    {
      pluginId,
      policy,
    },
  ];
}

export function listMemoryPromotionPolicies(): MemoryPromotionPolicyRegistration[] {
  return [...memoryPluginState.promotionPolicies];
}

export function registerMemoryGovernancePolicy(
  pluginId: string,
  policy: MemoryGovernancePolicy,
): void {
  memoryPluginState.governancePolicies = [
    ...memoryPluginState.governancePolicies,
    {
      pluginId,
      policy,
    },
  ];
}

export function listMemoryGovernancePolicies(): MemoryGovernancePolicyRegistration[] {
  return [...memoryPluginState.governancePolicies];
}

export function snapshotMemoryPluginState(): MemoryPluginStateSnapshot {
  return {
    capability: cloneCapabilityRegistration(memoryPluginState.capability),
    corpusSupplements: [...memoryPluginState.corpusSupplements],
    promptSupplements: [...memoryPluginState.promptSupplements],
    captureProviders: [...memoryPluginState.captureProviders],
    persistObservers: [...memoryPluginState.persistObservers],
    maintenanceJobs: [...memoryPluginState.maintenanceJobs],
    promotionPolicies: [...memoryPluginState.promotionPolicies],
    governancePolicies: [...memoryPluginState.governancePolicies],
    promptBuilder: memoryPluginState.promptBuilder,
    flushPlanResolver: memoryPluginState.flushPlanResolver,
    runtime: memoryPluginState.runtime,
  };
}

export function restoreMemoryPluginState(state: Partial<MemoryPluginStateSnapshot>): void {
  memoryPluginState.capability = cloneCapabilityRegistration(state.capability);
  memoryPluginState.corpusSupplements = [...(state.corpusSupplements ?? [])];
  memoryPluginState.promptSupplements = [...(state.promptSupplements ?? [])];
  memoryPluginState.captureProviders = [...(state.captureProviders ?? [])];
  memoryPluginState.persistObservers = [...(state.persistObservers ?? [])];
  memoryPluginState.maintenanceJobs = [...(state.maintenanceJobs ?? [])];
  memoryPluginState.promotionPolicies = [...(state.promotionPolicies ?? [])];
  memoryPluginState.governancePolicies = [...(state.governancePolicies ?? [])];
  memoryPluginState.promptBuilder = state.promptBuilder;
  memoryPluginState.flushPlanResolver = state.flushPlanResolver;
  memoryPluginState.runtime = state.runtime;
}

export function clearMemoryPluginState(): void {
  memoryPluginState.capability = undefined;
  memoryPluginState.corpusSupplements = [];
  memoryPluginState.promptSupplements = [];
  memoryPluginState.captureProviders = [];
  memoryPluginState.persistObservers = [];
  memoryPluginState.maintenanceJobs = [];
  memoryPluginState.promotionPolicies = [];
  memoryPluginState.governancePolicies = [];
  memoryPluginState.promptBuilder = undefined;
  memoryPluginState.flushPlanResolver = undefined;
  memoryPluginState.runtime = undefined;
}

export const _resetMemoryPluginState = clearMemoryPluginState;
