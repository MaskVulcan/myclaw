import crypto from "node:crypto";
import type { OpenClawConfig } from "../config/config.js";
import type {
  MemoryLifecycleCandidate,
  MemoryLifecycleCandidateScope,
} from "../plugins/memory-state.js";
import {
  buildCronNarrativeCaptureCandidate,
  buildLearningCaptureCandidate,
  buildProjectEventCaptureCandidate,
  CRON_CAPTURE_SOURCE,
} from "./capture-candidates.js";
import { captureAndStageMemoryLifecycleCandidates } from "./capture.js";
import { resolveMemoryLifecycleScope } from "./scope.js";

export type CronRunMemoryCaptureResult = {
  captured: boolean;
  skippedReason?: string;
  candidateCount: number;
  targetPaths: string[];
  errorCandidateCount: number;
};

function trimToUndefined(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function dedupeDefinedStrings(values: Array<string | undefined>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    const trimmed = value?.trim();
    if (!trimmed || seen.has(trimmed)) {
      continue;
    }
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function resolveCronScope(params: {
  scope?: MemoryLifecycleCandidateScope;
  sessionKey?: string;
  activeProjectId?: string;
}): MemoryLifecycleCandidateScope {
  if (params.scope) {
    return params.scope;
  }
  if (params.activeProjectId?.trim()) {
    return resolveMemoryLifecycleScope({
      sessionKey: params.sessionKey,
      projectId: params.activeProjectId,
    });
  }
  return resolveMemoryLifecycleScope({
    sessionKey: params.sessionKey,
  });
}

function renderCronNarrativeText(params: {
  jobName?: string;
  jobId: string;
  status: "ok" | "error" | "skipped";
  summary?: string;
  error?: string;
  deliveryStatus?: string;
  durationMs?: number;
  nextRunAtMs?: number;
  model?: string;
  provider?: string;
}): string {
  const title = trimToUndefined(params.jobName) ?? params.jobId;
  return [
    `Cron job "${title}" finished with status ${params.status}.`,
    `Job ID: ${params.jobId}`,
    params.summary ? `Summary: ${params.summary}` : undefined,
    params.error ? `Error: ${params.error}` : undefined,
    params.deliveryStatus ? `Delivery: ${params.deliveryStatus}` : undefined,
    typeof params.durationMs === "number" ? `Duration: ${String(params.durationMs)}ms` : undefined,
    typeof params.nextRunAtMs === "number"
      ? `Next run: ${new Date(params.nextRunAtMs).toISOString()}`
      : undefined,
    params.model ? `Model: ${params.model}` : undefined,
    params.provider ? `Provider: ${params.provider}` : undefined,
  ]
    .filter((line): line is string => Boolean(line))
    .join("\n");
}

function renderCronErrorLearningText(params: {
  jobName?: string;
  jobId: string;
  error: string;
  summary?: string;
}): string {
  return [
    `Cron job "${trimToUndefined(params.jobName) ?? params.jobId}" failed.`,
    `Job ID: ${params.jobId}`,
    `Error: ${params.error}`,
    params.summary ? `Summary: ${params.summary}` : undefined,
  ]
    .filter((line): line is string => Boolean(line))
    .join("\n");
}

function resolveCronCaptureId(params: {
  sourceRef?: string;
  createdAt: string;
  jobId: string;
  status: "ok" | "error" | "skipped";
  summary?: string;
  error?: string;
  sessionKey?: string;
}): string {
  if (params.sourceRef?.trim()) {
    return params.sourceRef.trim();
  }
  return `cron-${crypto
    .createHash("sha1")
    .update(
      [
        params.createdAt,
        params.jobId,
        params.status,
        params.summary ?? "",
        params.error ?? "",
        params.sessionKey ?? "",
      ].join("\n"),
    )
    .digest("hex")
    .slice(0, 12)}`;
}

function buildFallbackCronCandidates(params: {
  captureId: string;
  title: string;
  narrativeText: string;
  createdAt: string;
  sourceRef?: string;
  sessionKey?: string;
  agentId?: string;
  workspaceDir?: string;
  scope: MemoryLifecycleCandidateScope;
  status: "ok" | "error" | "skipped";
  error?: string;
  summary?: string;
  tags?: string[];
  evidence?: string[];
  metadata?: Record<string, unknown>;
  projectState?: Record<string, unknown>;
}): MemoryLifecycleCandidate[] {
  const tags = dedupeDefinedStrings([
    "cron",
    `cron-status/${params.status}`,
    ...(params.tags ?? []),
    params.scope.projectId ? `project/${params.scope.projectId}` : undefined,
  ]);
  const evidence = dedupeDefinedStrings(params.evidence ?? []);
  const candidates: MemoryLifecycleCandidate[] = [];

  const narrativeCandidate = buildCronNarrativeCaptureCandidate({
    id: params.captureId,
    sourceRef: params.sourceRef,
    sessionKey: params.sessionKey,
    agentId: params.agentId,
    workspaceDir: params.workspaceDir,
    createdAt: params.createdAt,
    captureText: params.narrativeText,
    scope: params.scope,
    title: params.title,
    evidence,
    tags,
    metadata: params.metadata,
  });
  if (narrativeCandidate) {
    candidates.push(narrativeCandidate);
  }

  if (params.error) {
    const errorCandidate = buildLearningCaptureCandidate({
      id: `${params.captureId}:error`,
      source: CRON_CAPTURE_SOURCE,
      sourceRef: params.sourceRef,
      sessionKey: params.sessionKey,
      agentId: params.agentId,
      workspaceDir: params.workspaceDir,
      createdAt: params.createdAt,
      captureText: renderCronErrorLearningText({
        jobName: params.title,
        jobId:
          typeof params.metadata?.jobId === "string" ? String(params.metadata.jobId) : params.title,
        error: params.error,
        summary: params.summary,
      }),
      scope: params.scope,
      memoryType: "error",
      title: `Cron Failure: ${params.title}`,
      evidence,
      tags,
      metadata: params.metadata,
    });
    if (errorCandidate) {
      candidates.push(errorCandidate);
    }
  }

  if (params.scope.visibility === "project" && params.scope.projectId) {
    const projectEventCandidate = buildProjectEventCaptureCandidate({
      id: `${params.captureId}:project-event`,
      source: CRON_CAPTURE_SOURCE,
      sourceRef: params.sourceRef,
      sessionKey: params.sessionKey,
      agentId: params.agentId,
      workspaceDir: params.workspaceDir,
      createdAt: params.createdAt,
      captureText: params.narrativeText,
      projectId: params.scope.projectId,
      title: `Cron Update: ${params.title}`,
      evidence,
      tags,
      metadata: {
        status: params.status,
        projectState: params.projectState,
        ...params.metadata,
      },
    });
    if (projectEventCandidate) {
      candidates.push(projectEventCandidate);
    }
  }

  return candidates;
}

export async function captureCronRunToMemory(params: {
  workspaceDir: string;
  cfg?: OpenClawConfig;
  agentId?: string;
  sessionKey?: string;
  activeProjectId?: string;
  nowMs?: number;
  sourceRef?: string;
  jobId: string;
  jobName?: string;
  status: "ok" | "error" | "skipped";
  summary?: string;
  error?: string;
  deliveryStatus?: string;
  durationMs?: number;
  nextRunAtMs?: number;
  model?: string;
  provider?: string;
  scope?: MemoryLifecycleCandidateScope;
  tags?: string[];
  evidence?: string[];
  metadata?: Record<string, unknown>;
  projectState?: Record<string, unknown>;
}): Promise<CronRunMemoryCaptureResult> {
  const summary = trimToUndefined(params.summary);
  const error = trimToUndefined(params.error);
  if (!summary && !error) {
    return {
      captured: false,
      skippedReason: "empty-cron-capture",
      candidateCount: 0,
      targetPaths: [],
      errorCandidateCount: 0,
    };
  }

  const nowMs = Number.isFinite(params.nowMs) ? (params.nowMs as number) : Date.now();
  const createdAt = new Date(nowMs).toISOString();
  const scope = resolveCronScope({
    scope: params.scope,
    sessionKey: params.sessionKey,
    activeProjectId: params.activeProjectId,
  });
  const title = trimToUndefined(params.jobName) ?? params.jobId.trim();
  const captureId = resolveCronCaptureId({
    sourceRef: params.sourceRef,
    createdAt,
    jobId: params.jobId,
    status: params.status,
    summary,
    error,
    sessionKey: params.sessionKey,
  });
  const narrativeText = renderCronNarrativeText({
    jobName: title,
    jobId: params.jobId,
    status: params.status,
    summary,
    error,
    deliveryStatus: params.deliveryStatus,
    durationMs: params.durationMs,
    nextRunAtMs: params.nextRunAtMs,
    model: params.model,
    provider: params.provider,
  });
  const tags = dedupeDefinedStrings([
    "cron",
    `cron-status/${params.status}`,
    ...(params.tags ?? []),
    params.activeProjectId ? `project/${params.activeProjectId}` : undefined,
  ]);
  const evidence = dedupeDefinedStrings([
    params.deliveryStatus ? `Delivery: ${params.deliveryStatus}` : undefined,
    typeof params.durationMs === "number" ? `Duration: ${String(params.durationMs)}ms` : undefined,
    ...(params.evidence ?? []),
  ]);
  const metadata = {
    jobId: params.jobId,
    status: params.status,
    summary,
    error,
    ...(error
      ? {
          errorCaptureText: renderCronErrorLearningText({
            jobName: title,
            jobId: params.jobId,
            error,
            summary,
          }),
        }
      : {}),
    deliveryStatus: params.deliveryStatus,
    durationMs: params.durationMs,
    nextRunAtMs: params.nextRunAtMs,
    model: params.model,
    provider: params.provider,
    ...(params.projectState ? { projectState: params.projectState } : {}),
    ...params.metadata,
  };
  const fallbackCandidates = buildFallbackCronCandidates({
    captureId,
    title,
    narrativeText,
    createdAt,
    sourceRef: params.sourceRef,
    sessionKey: params.sessionKey,
    agentId: params.agentId,
    workspaceDir: params.workspaceDir,
    scope,
    status: params.status,
    error,
    summary,
    tags,
    evidence,
    metadata,
    projectState: params.projectState,
  });
  const result = await captureAndStageMemoryLifecycleCandidates({
    cfg: params.cfg,
    agentId: params.agentId,
    workspaceDir: params.workspaceDir,
    sessionKey: params.sessionKey,
    source: CRON_CAPTURE_SOURCE,
    reason: "cron-capture",
    nowMs,
    metadata: {
      candidateId: captureId,
      createdAt,
      sourceRef: params.sourceRef,
      title,
      captureText: narrativeText,
      scope,
      tags,
      evidence,
      jobId: params.jobId,
      status: params.status,
      ...(summary ? { summary } : {}),
      ...(error ? { error } : {}),
      ...(error ? { errorCaptureText: metadata.errorCaptureText } : {}),
      ...(params.deliveryStatus ? { deliveryStatus: params.deliveryStatus } : {}),
      ...(typeof params.durationMs === "number" ? { durationMs: params.durationMs } : {}),
      ...(typeof params.nextRunAtMs === "number" ? { nextRunAtMs: params.nextRunAtMs } : {}),
      ...(params.model ? { model: params.model } : {}),
      ...(params.provider ? { provider: params.provider } : {}),
      ...(params.projectState ? { projectState: params.projectState } : {}),
      ...params.metadata,
    },
    fallbackCandidates,
  });

  return {
    captured: result.staged.length > 0,
    skippedReason: result.staged.length === 0 ? "no-candidates-staged" : undefined,
    candidateCount: result.candidates.length,
    targetPaths: result.staged.map(
      (entry) => entry.persisted?.target.relativePath ?? entry.target.relativePath,
    ),
    errorCandidateCount: result.candidates.filter((candidate) => candidate.memoryType === "error")
      .length,
  };
}
