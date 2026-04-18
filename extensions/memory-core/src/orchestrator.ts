import { generateUnifiedArchiveRollups } from "../../../src/memory-lifecycle/archive.js";
import { promoteEligibleCuratedMemoryCandidates } from "../../../src/memory-lifecycle/curated-promotion.js";
import {
  runRegisteredMemoryCaptureProviders,
  runRegisteredMemoryMaintenanceJobById,
  runRegisteredMemoryMaintenanceJobs,
} from "../../../src/memory-lifecycle/orchestrator.js";
import { stageMemoryLifecycleCandidates } from "../../../src/memory-lifecycle/pipeline.js";
import {
  queueUnifiedMemoryPrefetchContextFiles,
  resolveUnifiedMemoryPrefetchContextFiles,
} from "../../../src/memory-lifecycle/prefetch.js";
import type { MemoryLifecycleOrchestrator } from "../../../src/plugins/memory-state.js";
import { buildPromptSection } from "./prompt-section.js";
import { memoryRuntime } from "./runtime-provider.js";

export const memoryCoreLifecycleOrchestrator: MemoryLifecycleOrchestrator = {
  async initialize(params) {
    const tasks: Promise<unknown>[] = [
      queueUnifiedMemoryPrefetchContextFiles({
        workspaceDir: params.workspaceDir,
        sessionKey: params.sessionKey,
        activeProjectId: params.activeProjectId,
        reason: params.reason ?? "initialize",
        nowMs: params.nowMs,
        maxChars: params.maxChars,
      }),
    ];

    if (params.cfg && params.agentId) {
      tasks.push(
        memoryRuntime.getMemorySearchManager({
          cfg: params.cfg,
          agentId: params.agentId,
          purpose: "default",
        }),
      );
    }

    await Promise.all(tasks);
  },

  buildSystemPrompt(params) {
    return buildPromptSection(params);
  },

  async prefetch(params) {
    return resolveUnifiedMemoryPrefetchContextFiles({
      workspaceDir: params.workspaceDir,
      sessionKey: params.sessionKey,
      activeProjectId: params.activeProjectId,
      nowMs: params.nowMs,
      maxChars: params.maxChars,
    });
  },

  async queuePrefetch(params) {
    await queueUnifiedMemoryPrefetchContextFiles({
      workspaceDir: params.workspaceDir,
      sessionKey: params.sessionKey,
      activeProjectId: params.activeProjectId,
      reason: params.reason,
      nowMs: params.nowMs,
      maxChars: params.maxChars,
    });
  },

  async capture(params) {
    const results = await runRegisteredMemoryCaptureProviders(params);
    return results.flatMap((result) => (result.ok ? result.candidates : []));
  },

  async persist(params) {
    return await stageMemoryLifecycleCandidates(params);
  },

  async promote(params) {
    return await promoteEligibleCuratedMemoryCandidates({
      workspaceDir: params.workspaceDir,
      limit: params.limit,
    });
  },

  async archive(params) {
    return await generateUnifiedArchiveRollups({
      workspaceDir: params.workspaceDir,
      retainDailyDays: params.retainDailyDays,
    });
  },

  async maintain(params) {
    if (params.jobId?.trim()) {
      return await runRegisteredMemoryMaintenanceJobById({
        ...params,
        jobId: params.jobId.trim(),
      });
    }
    return await runRegisteredMemoryMaintenanceJobs(params);
  },
};
