import { captureSubagentCompletionReply } from "../../../src/agents/subagent-announce-output.js";
import {
  getLatestSubagentRunByChildSessionKey,
  getSubagentRunByRunId,
} from "../../../src/agents/subagent-registry-read.js";
import type { OpenClawConfig } from "../../../src/config/config.js";
import { loadConfig } from "../../../src/config/config.js";
import { createSubsystemLogger } from "../../../src/logging/subsystem.js";
import {
  buildDelegationNarrativeCaptureCandidate,
  buildDelegationPromotableCaptureCandidate,
  buildProjectEventCaptureCandidate,
  DELEGATION_CAPTURE_SOURCE,
} from "../../../src/memory-lifecycle/capture-candidates.js";
import { captureAndStageMemoryLifecycleCandidates } from "../../../src/memory-lifecycle/capture.js";
import { resolveMemoryLifecycleScope } from "../../../src/memory-lifecycle/scope.js";
import type { MemoryLifecycleCandidate } from "../../../src/plugins/memory-state.js";
import type {
  PluginHookSubagentContext,
  PluginHookSubagentEndedEvent,
} from "../../../src/plugins/types.js";
import { resolveAgentIdFromSessionKey } from "../../../src/routing/session-key.js";

const log = createSubsystemLogger("memory-core/delegation-capture");
const MAX_NARRATIVE_RESULT_CHARS = 4_000;
const MAX_PROMOTABLE_RESULT_CHARS = 2_400;
const MIN_PROMOTABLE_RESULT_CHARS = 80;

function trimToUndefined(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed || undefined;
}

function truncateText(text: string, maxChars: number): string {
  const normalized = text.trim();
  if (normalized.length <= maxChars) {
    return normalized;
  }
  const reserved = Math.min(96, Math.max(32, Math.floor(maxChars / 8)));
  const head = normalized.slice(0, Math.max(1, maxChars - reserved)).trimEnd();
  return `${head}\n\n[truncated: delegation result exceeded ${String(maxChars)} chars]`;
}

function resolveOutcome(
  event: PluginHookSubagentEndedEvent,
  fallback?: { status?: string },
): "ok" | "error" | "timeout" | "killed" | "reset" | "deleted" | "unknown" {
  const raw = trimToUndefined(event.outcome) ?? trimToUndefined(fallback?.status);
  switch (raw) {
    case "ok":
    case "error":
    case "timeout":
    case "killed":
    case "reset":
    case "deleted":
      return raw;
    default:
      return "unknown";
  }
}

function formatOutcomeLabel(outcome: ReturnType<typeof resolveOutcome>): string {
  switch (outcome) {
    case "ok":
      return "completed";
    case "error":
      return "failed";
    case "timeout":
      return "timed out";
    case "killed":
      return "was killed";
    case "reset":
      return "was reset";
    case "deleted":
      return "was deleted";
    default:
      return "finished";
  }
}

function buildDelegationTitle(taskLabel: string): string {
  return `Delegation Result: ${taskLabel}`;
}

function buildPromotableTitle(taskLabel: string): string {
  return `Delegation Learning: ${taskLabel}`;
}

function buildProjectEventTitle(taskLabel: string): string {
  return `Delegation Update: ${taskLabel}`;
}

function buildTaskLabel(params: {
  label?: string;
  task?: string;
  childSessionKey: string;
}): string {
  return (
    trimToUndefined(params.label) ??
    trimToUndefined(params.task) ??
    trimToUndefined(params.childSessionKey) ??
    "delegated-task"
  );
}

function renderNarrativeCaptureText(params: {
  label?: string;
  task?: string;
  outcome: ReturnType<typeof resolveOutcome>;
  resultText: string;
  childSessionKey: string;
  requesterSessionKey?: string;
  model?: string;
}): string {
  const lines = [
    `Delegated task ${formatOutcomeLabel(params.outcome)}.`,
    trimToUndefined(params.label) ? `Label: ${params.label}` : undefined,
    trimToUndefined(params.task) ? `Task: ${params.task}` : undefined,
    `Outcome: ${params.outcome}`,
    `Child Session: ${params.childSessionKey}`,
    params.requesterSessionKey ? `Requester Session: ${params.requesterSessionKey}` : undefined,
    trimToUndefined(params.model) ? `Model: ${params.model}` : undefined,
    "",
    "Result:",
    "",
    params.resultText,
  ];
  return lines.filter((line): line is string => line !== undefined).join("\n");
}

function renderPromotableCaptureText(params: {
  taskLabel: string;
  task?: string;
  resultText: string;
}): string {
  return [
    `Delegation for "${params.taskLabel}" produced a reusable result.`,
    trimToUndefined(params.task) && trimToUndefined(params.task) !== params.taskLabel
      ? `Original task: ${params.task}`
      : undefined,
    "",
    "Reusable result:",
    "",
    params.resultText,
  ]
    .filter((line): line is string => line !== undefined)
    .join("\n");
}

function renderProjectEventText(params: {
  taskLabel: string;
  task?: string;
  outcome: ReturnType<typeof resolveOutcome>;
  resultText: string;
}): string {
  return [
    `Delegated task "${params.taskLabel}" ${formatOutcomeLabel(params.outcome)}.`,
    trimToUndefined(params.task) && trimToUndefined(params.task) !== params.taskLabel
      ? `Original task: ${params.task}`
      : undefined,
    `Outcome: ${params.outcome}`,
    "",
    params.resultText,
  ]
    .filter((line): line is string => line !== undefined)
    .join("\n");
}

async function resolveDelegationResultText(params: {
  event: PluginHookSubagentEndedEvent;
  childSessionKey: string;
  frozenResultText?: string | null;
}): Promise<string | undefined> {
  const frozen = trimToUndefined(params.frozenResultText ?? undefined);
  if (frozen) {
    return frozen;
  }

  const eventError = trimToUndefined(params.event.error);
  if (eventError) {
    return `Subagent error: ${eventError}`;
  }

  if (params.event.outcome === "timeout") {
    return "Subagent timed out before producing a final reply.";
  }
  if (params.event.outcome === "killed") {
    return "Subagent run was killed before a final reply was captured.";
  }
  if (params.event.outcome === "reset") {
    return "Subagent session was reset before a final reply was captured.";
  }
  if (params.event.outcome === "deleted") {
    return "Subagent session was deleted before a final reply was captured.";
  }

  try {
    return trimToUndefined(await captureSubagentCompletionReply(params.childSessionKey));
  } catch {
    return undefined;
  }
}

function buildFallbackCandidates(params: {
  candidateId: string;
  createdAt: string;
  sourceRef?: string;
  sessionKey?: string;
  agentId?: string;
  workspaceDir: string;
  scope: ReturnType<typeof resolveMemoryLifecycleScope>;
  narrativeText: string;
  promotableText?: string;
  projectEventText?: string;
  taskLabel: string;
  task?: string;
  outcome: ReturnType<typeof resolveOutcome>;
  childSessionKey: string;
  requesterSessionKey?: string;
  model?: string;
  activeProjectId?: string;
}): MemoryLifecycleCandidate[] {
  const evidence = [
    trimToUndefined(params.task) ? `Delegated task: ${params.task}` : undefined,
    `Child session: ${params.childSessionKey}`,
    params.requesterSessionKey ? `Requester session: ${params.requesterSessionKey}` : undefined,
    trimToUndefined(params.model) ? `Model: ${params.model}` : undefined,
    `Outcome: ${params.outcome}`,
  ].filter((value): value is string => Boolean(value));
  const tags = [
    "delegation",
    "subagent",
    `subagent-outcome/${params.outcome}`,
    params.activeProjectId ? `project/${params.activeProjectId}` : undefined,
  ].filter((value): value is string => Boolean(value));
  const metadata = {
    runId: params.sourceRef,
    childSessionKey: params.childSessionKey,
    requesterSessionKey: params.requesterSessionKey,
    task: params.task,
    label: params.taskLabel,
    outcome: params.outcome,
    model: params.model,
    activeProjectId: params.activeProjectId,
  };

  const candidates: MemoryLifecycleCandidate[] = [];
  const narrativeCandidate = buildDelegationNarrativeCaptureCandidate({
    id: params.candidateId,
    sourceRef: params.sourceRef,
    sessionKey: params.sessionKey,
    agentId: params.agentId,
    workspaceDir: params.workspaceDir,
    createdAt: params.createdAt,
    captureText: params.narrativeText,
    scope: params.scope,
    title: buildDelegationTitle(params.taskLabel),
    evidence,
    tags,
    metadata,
    confidence: params.outcome === "ok" ? 0.84 : 0.74,
  });
  if (narrativeCandidate) {
    candidates.push(narrativeCandidate);
  }

  if (params.promotableText) {
    const promotableCandidate = buildDelegationPromotableCaptureCandidate({
      id: `${params.candidateId}:promotable`,
      sourceRef: params.sourceRef,
      sessionKey: params.sessionKey,
      agentId: params.agentId,
      workspaceDir: params.workspaceDir,
      createdAt: params.createdAt,
      captureText: params.promotableText,
      scope: params.scope,
      title: buildPromotableTitle(params.taskLabel),
      evidence,
      tags,
      metadata,
    });
    if (promotableCandidate) {
      candidates.push(promotableCandidate);
    }
  }

  if (params.scope.visibility === "project" && params.scope.projectId && params.projectEventText) {
    const projectEventCandidate = buildProjectEventCaptureCandidate({
      id: `${params.candidateId}:project-event`,
      source: DELEGATION_CAPTURE_SOURCE,
      sourceRef: params.sourceRef,
      sessionKey: params.sessionKey,
      agentId: params.agentId,
      workspaceDir: params.workspaceDir,
      createdAt: params.createdAt,
      captureText: params.projectEventText,
      projectId: params.scope.projectId,
      title: buildProjectEventTitle(params.taskLabel),
      evidence,
      tags,
      metadata,
    });
    if (projectEventCandidate) {
      candidates.push(projectEventCandidate);
    }
  }

  return candidates;
}

export async function captureDelegationMemoryOnSubagentEnded(params: {
  event: PluginHookSubagentEndedEvent;
  ctx: PluginHookSubagentContext;
  cfg?: OpenClawConfig;
}) {
  if (params.event.targetKind !== "subagent") {
    return null;
  }

  const runId = trimToUndefined(params.event.runId) ?? trimToUndefined(params.ctx.runId);
  const childSessionKey =
    trimToUndefined(params.ctx.childSessionKey) ?? trimToUndefined(params.event.targetSessionKey);
  if (!childSessionKey) {
    return null;
  }

  const run =
    (runId ? getSubagentRunByRunId(runId) : null) ??
    getLatestSubagentRunByChildSessionKey(childSessionKey);
  if (!run || run.childSessionKey !== childSessionKey) {
    log.debug("delegation capture skipped: run record unavailable", {
      runId,
      childSessionKey,
    });
    return null;
  }

  const workspaceDir = trimToUndefined(run.workspaceDir);
  if (!workspaceDir) {
    log.debug("delegation capture skipped: workspace missing on run record", {
      runId: run.runId,
      childSessionKey,
    });
    return null;
  }

  const requesterSessionKey =
    trimToUndefined(run.requesterSessionKey) ?? trimToUndefined(params.ctx.requesterSessionKey);
  const activeProjectId = trimToUndefined(run.activeProjectId);
  const scope = resolveMemoryLifecycleScope({
    sessionKey: requesterSessionKey,
    projectId: activeProjectId,
  });
  const resultTextRaw = await resolveDelegationResultText({
    event: params.event,
    childSessionKey,
    frozenResultText: run.frozenResultText,
  });
  if (!resultTextRaw && !trimToUndefined(run.task) && !trimToUndefined(run.label)) {
    log.debug("delegation capture skipped: no usable result or task metadata", {
      runId: run.runId,
      childSessionKey,
    });
    return null;
  }

  const resultText = truncateText(
    resultTextRaw ?? "Subagent completed without a captured final reply.",
    MAX_NARRATIVE_RESULT_CHARS,
  );
  const outcome = resolveOutcome(params.event, run.outcome);
  const taskLabel = buildTaskLabel({
    label: run.label,
    task: run.task,
    childSessionKey,
  });
  const task = trimToUndefined(run.task);
  const createdAt = new Date(
    typeof params.event.endedAt === "number"
      ? params.event.endedAt
      : typeof run.endedAt === "number"
        ? run.endedAt
        : Date.now(),
  ).toISOString();
  const candidateId = `delegation:${run.runId}:${createdAt}`;
  const narrativeText = renderNarrativeCaptureText({
    label: run.label,
    task,
    outcome,
    resultText,
    childSessionKey,
    requesterSessionKey,
    model: run.model,
  });
  const trimmedRawResult = trimToUndefined(resultTextRaw);
  const promotableText =
    outcome === "ok" &&
    trimmedRawResult &&
    trimmedRawResult.length >= MIN_PROMOTABLE_RESULT_CHARS &&
    task
      ? renderPromotableCaptureText({
          taskLabel,
          task,
          resultText: truncateText(trimmedRawResult, MAX_PROMOTABLE_RESULT_CHARS),
        })
      : undefined;
  const projectEventText =
    scope.visibility === "project" && scope.projectId
      ? renderProjectEventText({
          taskLabel,
          task,
          outcome,
          resultText: truncateText(resultText, MAX_PROMOTABLE_RESULT_CHARS),
        })
      : undefined;

  let cfg = params.cfg;
  if (!cfg) {
    try {
      cfg = loadConfig();
    } catch {
      cfg = undefined;
    }
  }

  return await captureAndStageMemoryLifecycleCandidates({
    cfg,
    workspaceDir,
    agentId: requesterSessionKey
      ? resolveAgentIdFromSessionKey(requesterSessionKey)
      : resolveAgentIdFromSessionKey(childSessionKey),
    sessionKey: requesterSessionKey ?? childSessionKey,
    source: DELEGATION_CAPTURE_SOURCE,
    reason: "delegation-result",
    nowMs: Date.parse(createdAt),
    metadata: {
      candidateId,
      createdAt,
      sourceRef: run.runId,
      title: buildDelegationTitle(taskLabel),
      promotableTitle: buildPromotableTitle(taskLabel),
      projectEventTitle: buildProjectEventTitle(taskLabel),
      captureText: narrativeText,
      ...(promotableText ? { promotableText } : {}),
      ...(projectEventText ? { projectEventText } : {}),
      scope,
      runId: run.runId,
      childSessionKey,
      requesterSessionKey,
      task,
      label: run.label,
      outcome,
      model: run.model,
      ...(activeProjectId ? { activeProjectId } : {}),
    },
    fallbackCandidates: buildFallbackCandidates({
      candidateId,
      createdAt,
      sourceRef: run.runId,
      sessionKey: requesterSessionKey ?? childSessionKey,
      agentId: requesterSessionKey
        ? resolveAgentIdFromSessionKey(requesterSessionKey)
        : resolveAgentIdFromSessionKey(childSessionKey),
      workspaceDir,
      scope,
      narrativeText,
      promotableText,
      projectEventText,
      taskLabel,
      task,
      outcome,
      childSessionKey,
      requesterSessionKey,
      model: run.model,
      activeProjectId,
    }),
    stageMetadata: {
      reason: "delegation-result",
      hook: "subagent_ended",
      runId: run.runId,
      childSessionKey,
      requesterSessionKey,
      outcome,
      activeProjectId,
    },
  });
}
