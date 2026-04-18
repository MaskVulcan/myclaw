import type { OpenClawConfig } from "../config/config.js";
import {
  captureMemoryLifecycleCandidates,
  getMemoryLifecycleOrchestrator,
  persistMemoryLifecycleCandidates,
  type MemoryLifecycleCandidate,
  type MemoryCaptureContext,
} from "../plugins/memory-state.js";
import type { MemoryCaptureExecutionResult } from "./orchestrator.js";
import { runRegisteredMemoryCaptureProviders } from "./orchestrator.js";
import type { StageMemoryLifecycleCandidateResult } from "./pipeline.js";

export type MemoryCapturePipelineResult = {
  captureResults: MemoryCaptureExecutionResult[];
  candidates: MemoryLifecycleCandidate[];
  staged: StageMemoryLifecycleCandidateResult[];
  usedFallback: boolean;
};

function flattenCapturedCandidates(
  results: MemoryCaptureExecutionResult[],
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

export async function captureAndStageMemoryLifecycleCandidates(
  params: MemoryCaptureContext & {
    workspaceDir: string;
    cfg?: OpenClawConfig;
    fallbackCandidates?: MemoryLifecycleCandidate[];
    stageMetadata?: Record<string, unknown>;
  },
): Promise<MemoryCapturePipelineResult> {
  const useLifecycleCaptureFacade = Boolean(getMemoryLifecycleOrchestrator()?.capture);
  const captureResults = useLifecycleCaptureFacade
    ? []
    : await runRegisteredMemoryCaptureProviders({
        cfg: params.cfg,
        agentId: params.agentId,
        workspaceDir: params.workspaceDir,
        sessionKey: params.sessionKey,
        source: params.source,
        reason: params.reason,
        nowMs: params.nowMs,
        metadata: params.metadata,
      });
  const capturedCandidates = useLifecycleCaptureFacade
    ? await captureMemoryLifecycleCandidates({
        cfg: params.cfg,
        agentId: params.agentId,
        workspaceDir: params.workspaceDir,
        sessionKey: params.sessionKey,
        source: params.source,
        reason: params.reason,
        nowMs: params.nowMs,
        metadata: params.metadata,
      })
    : flattenCapturedCandidates(captureResults);
  const candidates =
    capturedCandidates.length > 0 ? capturedCandidates : (params.fallbackCandidates ?? []);
  const staged =
    candidates.length > 0
      ? await persistMemoryLifecycleCandidates({
          workspaceDir: params.workspaceDir,
          candidates,
          cfg: params.cfg,
          nowMs: params.nowMs,
          metadata: params.stageMetadata,
        })
      : [];
  return {
    captureResults,
    candidates,
    staged,
    usedFallback: capturedCandidates.length === 0 && candidates.length > 0,
  };
}
