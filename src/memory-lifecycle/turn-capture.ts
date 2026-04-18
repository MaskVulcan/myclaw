import crypto from "node:crypto";
import type { TemplateContext } from "../auto-reply/templating.js";
import type { OpenClawConfig } from "../config/config.js";
import type {
  MemoryLifecycleCandidate,
  MemoryLifecycleCandidateScope,
} from "../plugins/memory-state.js";
import {
  buildLearningCaptureCandidate,
  buildLearningPromotableCaptureCandidate,
  buildProjectEventCaptureCandidate,
  buildTurnNarrativeCaptureCandidate,
  TURN_CAPTURE_SOURCE,
} from "./capture-candidates.js";
import { captureAndStageMemoryLifecycleCandidates } from "./capture.js";
import { resolveMemoryLifecycleScope } from "./scope.js";

const EXPLICIT_MEMORY_RE =
  /(?:记住(?:这个)?|记一下|记下来|记好|记着|remember(?: this| that)?|keep this in mind)/i;
const DURABLE_PREFERENCE_RE =
  /(?:默认|以后|今后|总是|优先|尽量|不要|别再|习惯|偏好|原则|风格|格式|口吻|人设|需求|约束|边界|工作方式|固定|统一|隔离|保留|共享|default|prefer|always|never|style|format|persona|principle|constraint|workflow)/i;
const USER_PROFILE_RE =
  /(?:我是|我在做|我主要|我的项目|我的库|我的仓库|我的目标|我的团队|my project|my repo|i am\b|i'm\b|i usually\b|i prefer\b)/i;
const CORRECTION_RE =
  /(?:你(?:理解|记|搞)?错了?|这不对|不对|错了|不是.+(?:是|而是)|应该|应当|请改成|改成|改为|别再|不要再|以后不要|以后别|下次别|别把|不要把|我说的是|理解反了|搞反了|记反了)/i;
const CONSTRAINT_RE = /(?:不要|别再|不要再|必须|只能|禁止|不可|never|must|only|do not|don't)/i;
const ASSISTANT_ACK_RE =
  /(?:我会记住|记住了|已记下|后续默认|按这个来|以后按这个|收到，我会改|明白，我会改|下次不会|不会再|noted|i(?:'| wi)ll remember|i(?:'| wi)ll adjust|won't do that again)/i;
const BULLET_LIST_RE = /^(?:[-*]|\d+\.)\s+/m;
const WEIXIN_PROVIDER_ID = "openclaw-weixin";

export type TurnMemoryCaptureResult = {
  captured: boolean;
  skippedReason?: string;
  candidateCount: number;
  targetPaths: string[];
  narrativeCandidateCount: number;
  learningCandidateCount: number;
  promotableCandidateCount: number;
};

type TurnObservation = {
  narrativeText?: string;
  narrativeMemoryType?: "preference" | "constraint" | "persona";
  narrativeTitle?: string;
  learningText?: string;
  learningCategory?: "learning" | "error";
  learningTitle?: string;
  promotableText?: string;
  promotableTitle?: string;
  projectEventText?: string;
  projectEventTitle?: string;
  tags: string[];
  evidence: string[];
};

function trimToUndefined(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const normalized = value
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .trim();
  return normalized || undefined;
}

function truncateText(value: string | undefined, maxChars: number): string | undefined {
  const trimmed = trimToUndefined(value);
  if (!trimmed) {
    return undefined;
  }
  if (trimmed.length <= maxChars) {
    return trimmed;
  }
  return `${trimmed.slice(0, Math.max(1, maxChars - 3)).trimEnd()}...`;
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

function buildTurnCaptureId(params: {
  createdAt: string;
  sourceRef?: string;
  sessionKey?: string;
  userText: string;
  assistantText?: string;
}): string {
  if (params.sourceRef?.trim()) {
    return `turn-${crypto
      .createHash("sha1")
      .update(
        [
          params.createdAt,
          params.sourceRef.trim(),
          params.sessionKey ?? "",
          params.userText,
          params.assistantText ?? "",
        ].join("\n"),
      )
      .digest("hex")
      .slice(0, 12)}`;
  }
  return `turn-${crypto
    .createHash("sha1")
    .update(
      [params.createdAt, params.sessionKey ?? "", params.userText, params.assistantText ?? ""].join(
        "\n",
      ),
    )
    .digest("hex")
    .slice(0, 12)}`;
}

function stripExplicitMemoryPrefix(text: string): string {
  return text
    .replace(
      /^(?:请\s*)?(?:你\s*)?(?:帮我\s*)?(?:记住(?:这个)?|记一下|记下来|记好|记着|记为)\s*[:：,，-]?\s*/iu,
      "",
    )
    .replace(/^(?:please\s*)?(?:remember(?: this| that)?|note(?: this)?)\s*[:,:-]?\s*/iu, "")
    .trim();
}

function normalizeFactBullets(text: string): string | undefined {
  const lines = text
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) =>
      line
        .replace(/^[-*]\s+/u, "")
        .replace(/^\d+\.\s+/u, "")
        .trim(),
    )
    .filter(Boolean);
  if (lines.length === 0) {
    return undefined;
  }
  return lines.map((line) => `- ${line}`).join("\n");
}

function normalizePreferenceText(text: string): string | undefined {
  const stripped = stripExplicitMemoryPrefix(text);
  const collapsed = stripped.replace(/\s+/g, " ").trim();
  if (!collapsed) {
    return undefined;
  }
  if (/^(?:这个|这个规则|这个习惯|this|that|it)$/iu.test(collapsed)) {
    return undefined;
  }
  return normalizeFactBullets(stripped);
}

function normalizePromotableText(text: string): string | undefined {
  return normalizePreferenceText(text);
}

function buildTitle(prefix: string, text: string | undefined): string {
  const snippet =
    text
      ?.split(/\r?\n/u)
      .map((line) => line.trim())
      .find(Boolean)
      ?.replace(/^[-*]\s+/u, "")
      .slice(0, 72) ?? "";
  return snippet ? `${prefix}: ${snippet}` : prefix;
}

function resolveNarrativeMemoryType(text: string): "preference" | "constraint" | "persona" {
  if (USER_PROFILE_RE.test(text) && !DURABLE_PREFERENCE_RE.test(text)) {
    return "persona";
  }
  if (CONSTRAINT_RE.test(text)) {
    return "constraint";
  }
  return "preference";
}

function shouldSkipNarrativeScopeCapture(scope: MemoryLifecycleCandidateScope): boolean {
  return (
    scope.visibility === "shared" ||
    (scope.visibility === "private" && scope.channelId === WEIXIN_PROVIDER_ID)
  );
}

function renderCorrectionLearningText(params: {
  userText: string;
  replyToText?: string;
  assistantText?: string;
}): string {
  const sections = [
    "User correction captured from a completed turn.",
    "",
    "User message:",
    "",
    params.userText,
  ];
  const replyToText = truncateText(params.replyToText, 900);
  if (replyToText) {
    sections.push("", "Quoted context:", "", replyToText);
  }
  const assistantText = truncateText(params.assistantText, 1_200);
  if (assistantText) {
    sections.push("", "Assistant reply:", "", assistantText);
  }
  return sections.join("\n");
}

function analyzeTurnObservation(params: {
  scope: MemoryLifecycleCandidateScope;
  userText: string;
  replyToText?: string;
  assistantText?: string;
}): TurnObservation | null {
  const explicitMemory = EXPLICIT_MEMORY_RE.test(params.userText);
  const durablePreference = DURABLE_PREFERENCE_RE.test(params.userText);
  const userProfile = USER_PROFILE_RE.test(params.userText);
  const correction = CORRECTION_RE.test(params.userText);
  const assistantAcknowledged = ASSISTANT_ACK_RE.test(params.assistantText ?? "");
  const bulleted = BULLET_LIST_RE.test(params.userText);

  let preferenceScore = 0;
  if (explicitMemory && (durablePreference || userProfile || bulleted)) {
    preferenceScore += 2;
  } else if (explicitMemory) {
    preferenceScore += 1;
  }
  if (durablePreference) {
    preferenceScore += 2;
  }
  if (userProfile) {
    preferenceScore += 1;
  }
  if (bulleted) {
    preferenceScore += 1;
  }
  if (assistantAcknowledged) {
    preferenceScore += 1;
  }

  let correctionScore = 0;
  if (correction) {
    correctionScore += 2;
    if (durablePreference) {
      correctionScore += 1;
    }
    if (assistantAcknowledged) {
      correctionScore += 1;
    }
  }

  const tags = dedupeDefinedStrings([
    "turn-capture",
    params.scope.channelId ? `channel/${params.scope.channelId}` : undefined,
    params.scope.projectId ? `project/${params.scope.projectId}` : undefined,
    explicitMemory ? "explicit-memory-request" : undefined,
    durablePreference ? "durable-preference" : undefined,
    correction ? "user-correction" : undefined,
    userProfile ? "user-profile" : undefined,
    assistantAcknowledged ? "assistant-ack" : undefined,
  ]);
  const evidence = dedupeDefinedStrings([
    assistantAcknowledged
      ? "Assistant acknowledged the durable instruction in the same turn."
      : undefined,
    params.replyToText ? `Quoted context: ${truncateText(params.replyToText, 240)}` : undefined,
  ]);

  const preferenceText =
    preferenceScore >= 2 ? normalizePreferenceText(params.userText) : undefined;
  const promotableText =
    preferenceScore >= 2 || correctionScore >= 2
      ? normalizePromotableText(params.userText)
      : undefined;
  const narrativeMemoryType = preferenceText
    ? resolveNarrativeMemoryType(params.userText)
    : undefined;
  const learningText =
    correctionScore >= 2
      ? renderCorrectionLearningText({
          userText: truncateText(params.userText, 1_600) ?? params.userText,
          replyToText: params.replyToText,
          assistantText: params.assistantText,
        })
      : undefined;

  if (!preferenceText && !learningText && !promotableText) {
    return null;
  }

  const narrativeTitle =
    preferenceText && !shouldSkipNarrativeScopeCapture(params.scope)
      ? buildTitle(
          narrativeMemoryType === "constraint"
            ? "Turn Constraint Memory"
            : narrativeMemoryType === "persona"
              ? "Turn Persona Memory"
              : "Turn Preference Memory",
          params.userText,
        )
      : undefined;
  const learningTitle = learningText ? buildTitle("User Correction", params.userText) : undefined;
  const promotableTitle = promotableText
    ? buildTitle(
        correctionScore >= 2 ? "Promotable User Correction" : "Promotable Turn Guidance",
        params.userText,
      )
    : undefined;

  return {
    narrativeText:
      preferenceText && !shouldSkipNarrativeScopeCapture(params.scope) ? preferenceText : undefined,
    narrativeMemoryType,
    narrativeTitle,
    learningText,
    learningCategory: learningText ? "error" : undefined,
    learningTitle,
    promotableText,
    promotableTitle,
    projectEventText: learningText ?? promotableText ?? preferenceText,
    projectEventTitle:
      params.scope.visibility === "project" && params.scope.projectId
        ? buildTitle("Project Guidance Update", params.userText)
        : undefined,
    tags,
    evidence,
  };
}

function resolveTurnScope(params: {
  scope?: MemoryLifecycleCandidateScope;
  sessionKey?: string;
  sessionCtx?: Partial<TemplateContext>;
  activeProjectId?: string;
}): MemoryLifecycleCandidateScope {
  if (params.scope) {
    return params.scope;
  }
  return resolveMemoryLifecycleScope({
    sessionKey: params.sessionKey,
    sessionCtx: params.sessionCtx,
    projectId: params.activeProjectId,
  });
}

function buildFallbackTurnCandidates(params: {
  candidateId: string;
  createdAt: string;
  sourceRef?: string;
  sessionKey?: string;
  agentId?: string;
  workspaceDir: string;
  scope: MemoryLifecycleCandidateScope;
  observation: TurnObservation;
}): MemoryLifecycleCandidate[] {
  const candidates: MemoryLifecycleCandidate[] = [];

  if (params.observation.narrativeText && params.observation.narrativeMemoryType) {
    const narrativeCandidate = buildTurnNarrativeCaptureCandidate({
      id: params.candidateId,
      sourceRef: params.sourceRef,
      sessionKey: params.sessionKey,
      agentId: params.agentId,
      workspaceDir: params.workspaceDir,
      createdAt: params.createdAt,
      captureText: params.observation.narrativeText,
      scope: params.scope,
      memoryType: params.observation.narrativeMemoryType,
      title: params.observation.narrativeTitle,
      evidence: params.observation.evidence,
      tags: params.observation.tags,
      metadata: {
        captureType: "turn",
      },
    });
    if (narrativeCandidate) {
      candidates.push(narrativeCandidate);
    }
  }

  if (params.observation.learningText && params.observation.learningCategory) {
    const learningCandidate = buildLearningCaptureCandidate({
      id: `${params.candidateId}:learning`,
      source: TURN_CAPTURE_SOURCE,
      sourceRef: params.sourceRef,
      sessionKey: params.sessionKey,
      agentId: params.agentId,
      workspaceDir: params.workspaceDir,
      createdAt: params.createdAt,
      captureText: params.observation.learningText,
      scope: params.scope,
      memoryType: params.observation.learningCategory,
      title: params.observation.learningTitle,
      evidence: params.observation.evidence,
      tags: params.observation.tags,
      metadata: {
        captureType: "turn",
      },
    });
    if (learningCandidate) {
      candidates.push(learningCandidate);
    }
  }

  if (params.observation.promotableText) {
    const promotableCandidate = buildLearningPromotableCaptureCandidate({
      id: `${params.candidateId}:promotable`,
      source: TURN_CAPTURE_SOURCE,
      sourceRef: params.sourceRef,
      sessionKey: params.sessionKey,
      agentId: params.agentId,
      workspaceDir: params.workspaceDir,
      createdAt: params.createdAt,
      captureText: params.observation.promotableText,
      scope: params.scope,
      title: params.observation.promotableTitle,
      evidence: params.observation.evidence,
      tags: params.observation.tags,
      metadata: {
        captureType: "turn",
      },
    });
    if (promotableCandidate) {
      candidates.push(promotableCandidate);
    }
  }

  if (
    params.scope.visibility === "project" &&
    params.scope.projectId &&
    params.observation.projectEventText
  ) {
    const projectEventCandidate = buildProjectEventCaptureCandidate({
      id: `${params.candidateId}:project-event`,
      source: TURN_CAPTURE_SOURCE,
      sourceRef: params.sourceRef,
      sessionKey: params.sessionKey,
      agentId: params.agentId,
      workspaceDir: params.workspaceDir,
      createdAt: params.createdAt,
      captureText: params.observation.projectEventText,
      projectId: params.scope.projectId,
      title: params.observation.projectEventTitle,
      evidence: params.observation.evidence,
      tags: params.observation.tags,
      metadata: {
        captureType: "turn",
      },
    });
    if (projectEventCandidate) {
      candidates.push(projectEventCandidate);
    }
  }

  return candidates;
}

export async function captureTurnInteractionToMemory(params: {
  workspaceDir: string;
  cfg?: OpenClawConfig;
  agentId?: string;
  sessionKey?: string;
  sessionCtx?: Partial<TemplateContext>;
  activeProjectId?: string;
  sourceRef?: string;
  userText?: string;
  replyToText?: string;
  assistantText?: string;
  scope?: MemoryLifecycleCandidateScope;
  nowMs?: number;
}): Promise<TurnMemoryCaptureResult> {
  const userText = trimToUndefined(params.userText);
  if (!userText) {
    return {
      captured: false,
      skippedReason: "empty-turn-capture",
      candidateCount: 0,
      targetPaths: [],
      narrativeCandidateCount: 0,
      learningCandidateCount: 0,
      promotableCandidateCount: 0,
    };
  }

  const nowMs = Number.isFinite(params.nowMs) ? (params.nowMs as number) : Date.now();
  const createdAt = new Date(nowMs).toISOString();
  const scope = resolveTurnScope({
    scope: params.scope,
    sessionKey: params.sessionKey,
    sessionCtx: params.sessionCtx,
    activeProjectId: params.activeProjectId,
  });
  const observation = analyzeTurnObservation({
    scope,
    userText,
    replyToText: trimToUndefined(params.replyToText),
    assistantText: trimToUndefined(params.assistantText),
  });
  if (!observation) {
    return {
      captured: false,
      skippedReason: "no-durable-turn-observation",
      candidateCount: 0,
      targetPaths: [],
      narrativeCandidateCount: 0,
      learningCandidateCount: 0,
      promotableCandidateCount: 0,
    };
  }

  const candidateId = buildTurnCaptureId({
    createdAt,
    sourceRef: params.sourceRef,
    sessionKey: params.sessionKey,
    userText,
    assistantText: params.assistantText,
  });
  const fallbackCandidates = buildFallbackTurnCandidates({
    candidateId,
    createdAt,
    sourceRef: params.sourceRef,
    sessionKey: params.sessionKey,
    agentId: params.agentId,
    workspaceDir: params.workspaceDir,
    scope,
    observation,
  });

  const result = await captureAndStageMemoryLifecycleCandidates({
    cfg: params.cfg,
    agentId: params.agentId,
    workspaceDir: params.workspaceDir,
    sessionKey: params.sessionKey,
    source: TURN_CAPTURE_SOURCE,
    reason: "turn-capture",
    nowMs,
    metadata: {
      candidateId,
      createdAt,
      sourceRef: params.sourceRef,
      scope,
      tags: observation.tags,
      evidence: observation.evidence,
      ...(observation.narrativeText ? { captureText: observation.narrativeText } : {}),
      ...(observation.narrativeMemoryType ? { memoryType: observation.narrativeMemoryType } : {}),
      ...(observation.narrativeTitle ? { title: observation.narrativeTitle } : {}),
      ...(observation.learningCategory ? { category: observation.learningCategory } : {}),
      ...(observation.learningText ? { learningText: observation.learningText } : {}),
      ...(observation.learningTitle ? { learningTitle: observation.learningTitle } : {}),
      ...(observation.promotableText ? { promotableText: observation.promotableText } : {}),
      ...(observation.promotableTitle ? { promotableTitle: observation.promotableTitle } : {}),
      ...(observation.projectEventText ? { projectEventText: observation.projectEventText } : {}),
      ...(observation.projectEventTitle
        ? { projectEventTitle: observation.projectEventTitle }
        : {}),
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
    narrativeCandidateCount: result.candidates.filter(
      (candidate) =>
        candidate.memoryType === "preference" ||
        candidate.memoryType === "constraint" ||
        candidate.memoryType === "persona",
    ).length,
    learningCandidateCount: result.candidates.filter(
      (candidate) =>
        candidate.memoryType === "learning" ||
        candidate.memoryType === "error" ||
        candidate.memoryType === "feature_request",
    ).length,
    promotableCandidateCount: result.candidates.filter(
      (candidate) => candidate.durability === "promotable",
    ).length,
  };
}
