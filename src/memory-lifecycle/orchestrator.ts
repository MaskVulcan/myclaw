import type {
  MemoryCaptureContext,
  MemoryGovernanceDecision,
  MemoryGovernancePolicy,
  MemoryLifecycleCandidate,
  MemoryMaintenanceContext,
  MemoryMaintenanceResult,
  MemoryPersistObserver,
  MemoryPersistObserverContext,
  MemoryPromotionDecision,
  MemoryPromotionPolicy,
} from "../plugins/memory-state.js";
import {
  listMemoryCaptureProviders,
  listMemoryGovernancePolicies,
  listMemoryMaintenanceJobs,
  listMemoryPersistObservers,
  listMemoryPromotionPolicies,
} from "../plugins/memory-state.js";

export type MemoryCaptureExecutionResult =
  | {
      pluginId: string;
      ok: true;
      candidates: MemoryLifecycleCandidate[];
    }
  | {
      pluginId: string;
      ok: false;
      error: string;
      candidates: [];
    };

export type MemoryMaintenanceExecutionResult =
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

export type MemoryPromotionEvaluationResult =
  | {
      pluginId: string;
      ok: true;
      decision: MemoryPromotionDecision;
    }
  | {
      pluginId: string;
      ok: false;
      error: string;
    };

export type MemoryGovernanceEvaluationResult =
  | {
      pluginId: string;
      ok: true;
      decision: MemoryGovernanceDecision;
    }
  | {
      pluginId: string;
      ok: false;
      error: string;
    };

export type MemoryPersistObserverExecutionResult =
  | {
      pluginId: string;
      ok: true;
    }
  | {
      pluginId: string;
      ok: false;
      error: string;
    };

function sortByPluginId<T extends { pluginId: string }>(items: T[]): T[] {
  return [...items].toSorted((left, right) => left.pluginId.localeCompare(right.pluginId));
}

function normalizeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function runRegisteredMemoryCaptureProviders(
  params: MemoryCaptureContext,
): Promise<MemoryCaptureExecutionResult[]> {
  const providers = sortByPluginId(listMemoryCaptureProviders());
  const results: MemoryCaptureExecutionResult[] = [];
  for (const registration of providers) {
    try {
      const candidates = await registration.provider.capture(params);
      results.push({
        pluginId: registration.pluginId,
        ok: true,
        candidates,
      });
    } catch (error) {
      results.push({
        pluginId: registration.pluginId,
        ok: false,
        error: normalizeError(error),
        candidates: [],
      });
    }
  }
  return results;
}

export async function runRegisteredMemoryMaintenanceJobs(
  params: MemoryMaintenanceContext,
): Promise<MemoryMaintenanceExecutionResult[]> {
  const jobs = sortByPluginId(listMemoryMaintenanceJobs());
  const results: MemoryMaintenanceExecutionResult[] = [];
  for (const registration of jobs) {
    try {
      const result = (await registration.job.run(params)) ?? null;
      results.push({
        pluginId: registration.pluginId,
        jobId: registration.job.id,
        ok: true,
        result,
      });
    } catch (error) {
      results.push({
        pluginId: registration.pluginId,
        jobId: registration.job.id,
        ok: false,
        error: normalizeError(error),
      });
    }
  }
  return results;
}

export async function runRegisteredMemoryMaintenanceJobById(
  params: MemoryMaintenanceContext & {
    jobId: string;
  },
): Promise<MemoryMaintenanceExecutionResult[]> {
  const jobs = sortByPluginId(listMemoryMaintenanceJobs()).filter(
    (registration) => registration.job.id === params.jobId,
  );
  const results: MemoryMaintenanceExecutionResult[] = [];
  for (const registration of jobs) {
    try {
      const result = (await registration.job.run(params)) ?? null;
      results.push({
        pluginId: registration.pluginId,
        jobId: registration.job.id,
        ok: true,
        result,
      });
    } catch (error) {
      results.push({
        pluginId: registration.pluginId,
        jobId: registration.job.id,
        ok: false,
        error: normalizeError(error),
      });
    }
  }
  return results;
}

export async function evaluateRegisteredMemoryPromotionPolicies(params: {
  candidate: MemoryLifecycleCandidate;
  cfg?: MemoryCaptureContext["cfg"];
  nowMs?: number;
  metadata?: Record<string, unknown>;
}): Promise<MemoryPromotionEvaluationResult[]> {
  const policies = sortByPluginId(listMemoryPromotionPolicies());
  const results: MemoryPromotionEvaluationResult[] = [];
  for (const registration of policies) {
    try {
      const decision = await evaluatePromotionPolicy(registration.policy, params);
      results.push({
        pluginId: registration.pluginId,
        ok: true,
        decision,
      });
    } catch (error) {
      results.push({
        pluginId: registration.pluginId,
        ok: false,
        error: normalizeError(error),
      });
    }
  }
  return results;
}

export async function evaluateRegisteredMemoryGovernancePolicies(params: {
  operation: string;
  candidate?: MemoryLifecycleCandidate;
  cfg?: MemoryCaptureContext["cfg"];
  nowMs?: number;
  metadata?: Record<string, unknown>;
}): Promise<MemoryGovernanceEvaluationResult[]> {
  const policies = sortByPluginId(listMemoryGovernancePolicies());
  const results: MemoryGovernanceEvaluationResult[] = [];
  for (const registration of policies) {
    try {
      const decision = await evaluateGovernancePolicy(registration.policy, params);
      results.push({
        pluginId: registration.pluginId,
        ok: true,
        decision,
      });
    } catch (error) {
      results.push({
        pluginId: registration.pluginId,
        ok: false,
        error: normalizeError(error),
      });
    }
  }
  return results;
}

export async function runRegisteredMemoryPersistObservers(
  params: MemoryPersistObserverContext,
): Promise<MemoryPersistObserverExecutionResult[]> {
  const observers = sortByPluginId(listMemoryPersistObservers());
  const results: MemoryPersistObserverExecutionResult[] = [];
  for (const registration of observers) {
    try {
      await observeMemoryPersist(registration.observer, params);
      results.push({
        pluginId: registration.pluginId,
        ok: true,
      });
    } catch (error) {
      results.push({
        pluginId: registration.pluginId,
        ok: false,
        error: normalizeError(error),
      });
    }
  }
  return results;
}

async function evaluatePromotionPolicy(
  policy: MemoryPromotionPolicy,
  params: {
    candidate: MemoryLifecycleCandidate;
    cfg?: MemoryCaptureContext["cfg"];
    nowMs?: number;
    metadata?: Record<string, unknown>;
  },
): Promise<MemoryPromotionDecision> {
  return await policy.evaluate(params);
}

async function evaluateGovernancePolicy(
  policy: MemoryGovernancePolicy,
  params: {
    operation: string;
    candidate?: MemoryLifecycleCandidate;
    cfg?: MemoryCaptureContext["cfg"];
    nowMs?: number;
    metadata?: Record<string, unknown>;
  },
): Promise<MemoryGovernanceDecision> {
  return await policy.evaluate(params);
}

async function observeMemoryPersist(
  observer: MemoryPersistObserver,
  params: MemoryPersistObserverContext,
): Promise<void> {
  await observer.observe(params);
}
