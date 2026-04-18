import crypto from "node:crypto";
import type { OpenClawConfig } from "../config/config.js";
import type {
  MemoryLifecycleCandidate,
  MemoryLifecycleCandidateScope,
} from "../plugins/memory-state.js";
import {
  buildLearningCaptureCandidate,
  buildLearningPromotableCaptureCandidate,
  buildProjectEventCaptureCandidate,
  LEARNING_CAPTURE_SOURCE,
} from "./capture-candidates.js";
import { captureAndStageMemoryLifecycleCandidates } from "./capture.js";
import { resolveMemoryLifecycleScope } from "./scope.js";

export type LearningCaptureCategory = "learning" | "error" | "feature_request";

export type LearningMemoryCaptureResult = {
  captured: boolean;
  skippedReason?: string;
  category: LearningCaptureCategory;
  candidateCount: number;
  targetPaths: string[];
  promotableCandidateCount: number;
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

function resolveLearningScope(params: {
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

function renderLearningText(params: {
  category: LearningCaptureCategory;
  title?: string;
  text: string;
}): string {
  const prefix =
    params.category === "error"
      ? "Error capture"
      : params.category === "feature_request"
        ? "Feature request capture"
        : "Learning capture";
  return [params.title ? `${prefix}: ${params.title}` : prefix, "", params.text.trim()].join("\n");
}

function renderProjectLearningEventText(params: {
  category: LearningCaptureCategory;
  title?: string;
  text: string;
}): string {
  const label =
    params.category === "error"
      ? "Project error captured"
      : params.category === "feature_request"
        ? "Project feature request captured"
        : "Project learning captured";
  return [params.title ? `${label}: ${params.title}` : label, "", params.text.trim()].join("\n");
}

function resolveLearningId(params: {
  sourceRef?: string;
  createdAt: string;
  category: LearningCaptureCategory;
  title?: string;
  text: string;
  sessionKey?: string;
}): string {
  if (params.sourceRef?.trim()) {
    return params.sourceRef.trim();
  }
  return `learning-${crypto
    .createHash("sha1")
    .update(
      [
        params.createdAt,
        params.category,
        params.title ?? "",
        params.text,
        params.sessionKey ?? "",
      ].join("\n"),
    )
    .digest("hex")
    .slice(0, 12)}`;
}

function buildFallbackLearningCandidates(params: {
  learningId: string;
  category: LearningCaptureCategory;
  title?: string;
  text: string;
  promotableText?: string;
  createdAt: string;
  sourceRef?: string;
  sessionKey?: string;
  agentId?: string;
  workspaceDir?: string;
  scope: MemoryLifecycleCandidateScope;
  tags?: string[];
  evidence?: string[];
  metadata?: Record<string, unknown>;
  projectState?: Record<string, unknown>;
}): MemoryLifecycleCandidate[] {
  const captureText = renderLearningText({
    category: params.category,
    title: params.title,
    text: params.text,
  });
  const tags = dedupeDefinedStrings([
    params.category,
    ...(params.tags ?? []),
    params.scope.projectId ? `project/${params.scope.projectId}` : undefined,
  ]);
  const evidence = dedupeDefinedStrings(params.evidence ?? []);
  const candidates: MemoryLifecycleCandidate[] = [];
  const learningCandidate = buildLearningCaptureCandidate({
    id: params.learningId,
    source: LEARNING_CAPTURE_SOURCE,
    sourceRef: params.sourceRef,
    sessionKey: params.sessionKey,
    agentId: params.agentId,
    workspaceDir: params.workspaceDir,
    createdAt: params.createdAt,
    captureText,
    scope: params.scope,
    memoryType: params.category,
    title: params.title,
    evidence,
    tags,
    metadata: params.metadata,
  });
  if (learningCandidate) {
    candidates.push(learningCandidate);
  }

  const promotableText = trimToUndefined(params.promotableText);
  if (promotableText) {
    const promotableCandidate = buildLearningPromotableCaptureCandidate({
      id: `${params.learningId}:promotable`,
      source: LEARNING_CAPTURE_SOURCE,
      sourceRef: params.sourceRef,
      sessionKey: params.sessionKey,
      agentId: params.agentId,
      workspaceDir: params.workspaceDir,
      createdAt: params.createdAt,
      captureText: promotableText,
      scope: params.scope,
      title: params.title ? `Promotable Learning: ${params.title}` : "Promotable Learning",
      evidence,
      tags,
      metadata: params.metadata,
    });
    if (promotableCandidate) {
      candidates.push(promotableCandidate);
    }
  }

  if (params.scope.visibility === "project" && params.scope.projectId) {
    const projectEventCandidate = buildProjectEventCaptureCandidate({
      id: `${params.learningId}:project-event`,
      source: LEARNING_CAPTURE_SOURCE,
      sourceRef: params.sourceRef,
      sessionKey: params.sessionKey,
      agentId: params.agentId,
      workspaceDir: params.workspaceDir,
      createdAt: params.createdAt,
      captureText: renderProjectLearningEventText({
        category: params.category,
        title: params.title,
        text: params.text,
      }),
      projectId: params.scope.projectId,
      title:
        params.title ??
        (params.category === "error"
          ? "Project Error Learning"
          : params.category === "feature_request"
            ? "Project Feature Request"
            : "Project Learning"),
      evidence,
      tags,
      metadata: {
        category: params.category,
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

export async function captureLearningObservationToMemory(params: {
  workspaceDir: string;
  cfg?: OpenClawConfig;
  agentId?: string;
  sessionKey?: string;
  activeProjectId?: string;
  nowMs?: number;
  category: LearningCaptureCategory;
  title?: string;
  text: string;
  promotableText?: string;
  sourceRef?: string;
  scope?: MemoryLifecycleCandidateScope;
  tags?: string[];
  evidence?: string[];
  metadata?: Record<string, unknown>;
  projectState?: Record<string, unknown>;
}): Promise<LearningMemoryCaptureResult> {
  const text = trimToUndefined(params.text);
  if (!text) {
    return {
      captured: false,
      skippedReason: "empty-learning-capture",
      category: params.category,
      candidateCount: 0,
      targetPaths: [],
      promotableCandidateCount: 0,
    };
  }

  const nowMs = Number.isFinite(params.nowMs) ? (params.nowMs as number) : Date.now();
  const createdAt = new Date(nowMs).toISOString();
  const scope = resolveLearningScope({
    scope: params.scope,
    sessionKey: params.sessionKey,
    activeProjectId: params.activeProjectId,
  });
  const learningId = resolveLearningId({
    sourceRef: params.sourceRef,
    createdAt,
    category: params.category,
    title: params.title,
    text,
    sessionKey: params.sessionKey,
  });
  const captureText = renderLearningText({
    category: params.category,
    title: params.title,
    text,
  });
  const tags = dedupeDefinedStrings([
    params.category,
    ...(params.tags ?? []),
    params.activeProjectId ? `project/${params.activeProjectId}` : undefined,
  ]);
  const evidence = dedupeDefinedStrings(params.evidence ?? []);
  const fallbackCandidates = buildFallbackLearningCandidates({
    learningId,
    category: params.category,
    title: params.title,
    text,
    promotableText: params.promotableText,
    createdAt,
    sourceRef: params.sourceRef,
    sessionKey: params.sessionKey,
    agentId: params.agentId,
    workspaceDir: params.workspaceDir,
    scope,
    tags,
    evidence,
    metadata: params.metadata,
    projectState: params.projectState,
  });

  const result = await captureAndStageMemoryLifecycleCandidates({
    cfg: params.cfg,
    agentId: params.agentId,
    workspaceDir: params.workspaceDir,
    sessionKey: params.sessionKey,
    source: LEARNING_CAPTURE_SOURCE,
    reason: "learning-capture",
    nowMs,
    metadata: {
      candidateId: learningId,
      createdAt,
      sourceRef: params.sourceRef,
      category: params.category,
      title: params.title,
      captureText,
      scope,
      tags,
      evidence,
      ...(params.promotableText ? { promotableText: params.promotableText } : {}),
      ...(params.projectState ? { projectState: params.projectState } : {}),
      ...params.metadata,
    },
    fallbackCandidates,
  });

  return {
    captured: result.staged.length > 0,
    skippedReason: result.staged.length === 0 ? "no-candidates-staged" : undefined,
    category: params.category,
    candidateCount: result.candidates.length,
    targetPaths: result.staged.map(
      (entry) => entry.persisted?.target.relativePath ?? entry.target.relativePath,
    ),
    promotableCandidateCount: result.candidates.filter(
      (candidate) => candidate.durability === "promotable",
    ).length,
  };
}
