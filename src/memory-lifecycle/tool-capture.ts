import crypto from "node:crypto";
import { isMessagingTool, isMessagingToolSendAction } from "../agents/pi-embedded-messaging.js";
import {
  extractMessagingToolSend,
  extractToolResultText,
} from "../agents/pi-embedded-subscribe.tools.js";
import { buildToolMutationState } from "../agents/tool-mutation.js";
import type { OpenClawConfig } from "../config/config.js";
import type {
  MemoryLifecycleCandidate,
  MemoryLifecycleCandidateScope,
} from "../plugins/memory-state.js";
import {
  buildProjectEventCaptureCandidate,
  buildToolOperationCaptureCandidate,
  TOOL_CAPTURE_SOURCE,
} from "./capture-candidates.js";
import { captureAndStageMemoryLifecycleCandidates } from "./capture.js";
import { resolveMemoryLifecycleScope } from "./scope.js";

export type ToolResultMemoryCaptureResult = {
  captured: boolean;
  skippedReason?: string;
  candidateCount: number;
  targetPaths: string[];
  narrativeCandidateCount: number;
  projectEventCandidateCount: number;
};

type ToolObservation = {
  narrativeText: string;
  title: string;
  projectEventText?: string;
  projectEventTitle?: string;
  tags: string[];
  evidence: string[];
  metadata: Record<string, unknown>;
  confidence?: number;
};

function trimToUndefined(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function normalizeToolName(value: string): string {
  return value.trim().toLowerCase();
}

function normalizeAction(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const normalized = value
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/gu, "_");
  return normalized || undefined;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function readRecord(value: unknown, key: string): Record<string, unknown> | undefined {
  return asRecord(asRecord(value)?.[key]);
}

function readString(record: Record<string, unknown> | undefined, key: string): string | undefined {
  return trimToUndefined(record?.[key]);
}

function readBoolean(
  record: Record<string, unknown> | undefined,
  key: string,
): boolean | undefined {
  const value = record?.[key];
  return typeof value === "boolean" ? value : undefined;
}

function readNumber(record: Record<string, unknown> | undefined, key: string): number | undefined {
  const value = record?.[key];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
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

function stringifyJson(value: unknown): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function extractToolResultDetails(result: unknown): Record<string, unknown> | undefined {
  const record = asRecord(result);
  if (!record) {
    return undefined;
  }
  return asRecord(record.details) ?? record;
}

function extractNestedResultDetails(result: unknown): Record<string, unknown> | undefined {
  const details = extractToolResultDetails(result);
  const nested = asRecord(details?.result);
  return nested ?? details;
}

function isFailureLikeResult(result: unknown): boolean {
  const details = extractToolResultDetails(result);
  const ok = readBoolean(details, "ok");
  if (ok === false) {
    return true;
  }
  const status = readString(details, "status")?.toLowerCase();
  if (!status) {
    return false;
  }
  return [
    "error",
    "failed",
    "failure",
    "timeout",
    "timed_out",
    "denied",
    "cancelled",
    "approval-pending",
    "approval-unavailable",
  ].includes(status);
}

function formatDurationMs(ms: number): string {
  if (ms < 1_000) {
    return `${String(Math.round(ms))}ms`;
  }
  const seconds = ms / 1_000;
  if (seconds < 60) {
    return `${seconds.toFixed(seconds >= 10 ? 0 : 1)}s`;
  }
  const minutes = Math.floor(seconds / 60);
  const restSeconds = Math.round(seconds % 60);
  return restSeconds > 0 ? `${String(minutes)}m ${String(restSeconds)}s` : `${String(minutes)}m`;
}

function formatSchedule(schedule: unknown): string | undefined {
  if (typeof schedule === "string") {
    return trimToUndefined(schedule);
  }
  const record = asRecord(schedule);
  if (!record) {
    return undefined;
  }
  const kind = readString(record, "kind");
  if (kind === "at") {
    return readString(record, "at") ? `at ${readString(record, "at")}` : "one-shot";
  }
  if (kind === "every") {
    const everyMs = readNumber(record, "everyMs");
    return everyMs != null ? `every ${formatDurationMs(everyMs)}` : "recurring interval";
  }
  if (kind === "cron") {
    const expr = readString(record, "expr") ?? readString(record, "expression");
    const tz = readString(record, "tz") ?? readString(record, "timezone");
    return expr ? `cron ${expr}${tz ? ` (${tz})` : ""}` : "cron schedule";
  }
  return truncateText(stringifyJson(schedule), 240);
}

function formatDelivery(delivery: unknown): string | undefined {
  const record = asRecord(delivery);
  if (!record) {
    return undefined;
  }
  const mode = readString(record, "mode");
  const channel = readString(record, "channel");
  const to = readString(record, "to") ?? readString(record, "target");
  if (!mode && !channel && !to) {
    return truncateText(stringifyJson(delivery), 240);
  }
  return dedupeDefinedStrings([
    mode,
    channel ? `channel=${channel}` : undefined,
    to ? `to=${to}` : undefined,
  ]).join(" ");
}

function readNestedString(
  record: Record<string, unknown> | undefined,
  key: string,
  nestedKey: string,
): string | undefined {
  return readString(readRecord(record, key), nestedKey);
}

function readPayloadText(record: Record<string, unknown> | undefined): string | undefined {
  return readNestedString(record, "payload", "text");
}

function renderCronToolText(params: {
  action: "add" | "update" | "remove";
  jobId?: string;
  jobName?: string;
  schedule?: string;
  payloadKind?: string;
  delivery?: string;
  sessionTarget?: string;
  preview?: string;
}): string {
  const actionLabel =
    params.action === "add" ? "created" : params.action === "update" ? "updated" : "removed";
  return [
    `Cron job ${actionLabel}.`,
    params.jobId ? `Job ID: ${params.jobId}` : undefined,
    params.jobName ? `Name: ${params.jobName}` : undefined,
    params.schedule ? `Schedule: ${params.schedule}` : undefined,
    params.payloadKind ? `Payload: ${params.payloadKind}` : undefined,
    params.delivery ? `Delivery: ${params.delivery}` : undefined,
    params.sessionTarget ? `Session target: ${params.sessionTarget}` : undefined,
    params.preview ? `Preview: ${params.preview}` : undefined,
  ]
    .filter((line): line is string => Boolean(line))
    .join("\n");
}

function analyzeCronToolCapture(params: {
  toolName: string;
  args: Record<string, unknown>;
  result: unknown;
  scope: MemoryLifecycleCandidateScope;
}): ToolObservation | null {
  if (params.toolName !== "cron") {
    return null;
  }
  const action = normalizeAction(params.args.action);
  if (action !== "add" && action !== "update" && action !== "remove") {
    return null;
  }

  const details = extractNestedResultDetails(params.result);
  const jobArg = readRecord(params.args, "job");
  const patchArg = readRecord(params.args, "patch");
  const jobId =
    readString(details, "id") ??
    readString(details, "jobId") ??
    readString(params.args, "jobId") ??
    readString(params.args, "id");
  const jobName =
    readString(details, "name") ??
    readString(jobArg, "name") ??
    readString(patchArg, "name") ??
    jobId;
  const schedule = formatSchedule(details?.schedule ?? jobArg?.schedule ?? patchArg?.schedule);
  const payloadKind =
    readNestedString(details, "payload", "kind") ??
    readNestedString(jobArg, "payload", "kind") ??
    readNestedString(patchArg, "payload", "kind");
  const delivery = formatDelivery(details?.delivery ?? jobArg?.delivery ?? patchArg?.delivery);
  const sessionTarget =
    readString(details, "sessionTarget") ??
    readString(jobArg, "sessionTarget") ??
    readString(patchArg, "sessionTarget");
  const preview = truncateText(
    readPayloadText(details) ?? readPayloadText(jobArg) ?? readPayloadText(patchArg),
    220,
  );
  const narrativeText = renderCronToolText({
    action,
    jobId,
    jobName,
    schedule,
    payloadKind,
    delivery,
    sessionTarget,
    preview,
  });
  const titleAction =
    action === "add" ? "Cron Created" : action === "update" ? "Cron Updated" : "Cron Removed";
  const title = jobName ? `${titleAction}: ${jobName}` : titleAction;
  return {
    narrativeText,
    title,
    projectEventText: params.scope.visibility === "project" ? narrativeText : undefined,
    projectEventTitle:
      params.scope.visibility === "project"
        ? jobName
          ? `Cron ${action}: ${jobName}`
          : `Cron ${action}`
        : undefined,
    tags: dedupeDefinedStrings([
      "cron",
      "automation",
      `cron-action/${action}`,
      params.scope.projectId ? `project/${params.scope.projectId}` : undefined,
    ]),
    evidence: dedupeDefinedStrings([
      "Tool result confirmed the cron mutation completed successfully.",
      jobId ? `Cron job ID: ${jobId}` : undefined,
    ]),
    metadata: {
      toolName: "cron",
      toolAction: action,
      jobId,
      jobName,
      schedule,
      payloadKind,
      delivery,
      sessionTarget,
    },
    confidence: action === "remove" ? 0.76 : 0.84,
  };
}

function buildSessionsSendTarget(args: Record<string, unknown>): string | undefined {
  return (
    readString(args, "sessionKey") ??
    readString(args, "targetSessionKey") ??
    readString(args, "target") ??
    readString(args, "to")
  );
}

function analyzeMessagingToolCapture(params: {
  toolName: string;
  args: Record<string, unknown>;
  result: unknown;
  scope: MemoryLifecycleCandidateScope;
}): ToolObservation | null {
  if (params.scope.visibility !== "project" || !params.scope.projectId) {
    return null;
  }
  if (
    !isMessagingTool(params.toolName) ||
    !isMessagingToolSendAction(params.toolName, params.args)
  ) {
    return null;
  }
  const send =
    extractMessagingToolSend(params.toolName, params.args) ??
    (params.toolName === "sessions_send"
      ? {
          tool: "sessions_send",
          provider: "openclaw-session",
          to: buildSessionsSendTarget(params.args),
        }
      : undefined);
  const preview = truncateText(
    readString(params.args, "content") ??
      readString(params.args, "message") ??
      readString(params.args, "text") ??
      extractToolResultText(params.result),
    220,
  );
  const target = send?.to ?? buildSessionsSendTarget(params.args);
  if (!target && !preview) {
    return null;
  }
  const provider = send?.provider ?? params.toolName;
  const action = normalizeAction(params.args.action) ?? "send";
  const narrativeText = [
    "Outbound message sent.",
    `Tool: ${params.toolName}`,
    provider ? `Provider: ${provider}` : undefined,
    target ? `Target: ${target}` : undefined,
    preview ? `Preview: ${preview}` : undefined,
  ]
    .filter((line): line is string => Boolean(line))
    .join("\n");
  return {
    narrativeText,
    title: target ? `Outbound Message: ${target}` : "Outbound Message",
    projectEventText: narrativeText,
    projectEventTitle: target ? `Outbound Message: ${target}` : "Outbound Message",
    tags: dedupeDefinedStrings([
      "communication",
      "outbound-message",
      `tool/${params.toolName}`,
      `message-action/${action}`,
      `project/${params.scope.projectId}`,
    ]),
    evidence: ["Tool result confirmed the outbound message completed successfully."],
    metadata: {
      toolName: params.toolName,
      toolAction: action,
      provider,
      target,
      preview,
    },
    confidence: 0.72,
  };
}

function analyzeGatewayToolCapture(params: {
  toolName: string;
  args: Record<string, unknown>;
  result: unknown;
  scope: MemoryLifecycleCandidateScope;
}): ToolObservation | null {
  if (params.toolName !== "gateway") {
    return null;
  }
  const action = trimToUndefined(params.args.action);
  if (
    action !== "restart" &&
    action !== "config.apply" &&
    action !== "config.patch" &&
    action !== "update.run"
  ) {
    return null;
  }
  const details = extractNestedResultDetails(params.result);
  const note =
    readString(params.args, "note") ??
    readString(params.args, "reason") ??
    readString(details, "message") ??
    readString(details, "status");
  const narrativeText = [
    `Gateway action completed: ${action}.`,
    note ? `Note: ${truncateText(note, 220)}` : undefined,
    readString(details, "status") ? `Status: ${readString(details, "status")}` : undefined,
  ]
    .filter((line): line is string => Boolean(line))
    .join("\n");
  return {
    narrativeText,
    title: `Gateway Action: ${action}`,
    projectEventText: params.scope.visibility === "project" ? narrativeText : undefined,
    projectEventTitle:
      params.scope.visibility === "project" ? `Gateway Action: ${action}` : undefined,
    tags: dedupeDefinedStrings([
      "gateway",
      "safe-ops",
      `gateway-action/${action}`,
      params.scope.projectId ? `project/${params.scope.projectId}` : undefined,
    ]),
    evidence: ["Tool result confirmed the gateway operation completed successfully."],
    metadata: {
      toolName: "gateway",
      toolAction: action,
      note,
      status: readString(details, "status"),
    },
    confidence: 0.76,
  };
}

function analyzeToolObservation(params: {
  toolName: string;
  toolParams: Record<string, unknown>;
  result?: unknown;
  scope: MemoryLifecycleCandidateScope;
  error?: string;
}): ToolObservation | null {
  if (trimToUndefined(params.error) || isFailureLikeResult(params.result)) {
    return null;
  }
  const toolName = normalizeToolName(params.toolName);
  const mutation = buildToolMutationState(toolName, params.toolParams);
  if (!mutation.mutatingAction) {
    return null;
  }

  const analyzerParams = {
    toolName,
    args: params.toolParams,
    result: params.result,
    scope: params.scope,
  };
  return (
    analyzeCronToolCapture(analyzerParams) ??
    analyzeMessagingToolCapture(analyzerParams) ??
    analyzeGatewayToolCapture(analyzerParams)
  );
}

function resolveToolCaptureScope(params: {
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

function resolveToolCaptureId(params: {
  createdAt: string;
  sourceRef?: string;
  sessionKey?: string;
  toolName: string;
  toolParams: Record<string, unknown>;
  result?: unknown;
}): string {
  if (params.sourceRef?.trim()) {
    return `tool-${crypto
      .createHash("sha1")
      .update([params.createdAt, params.sourceRef.trim(), params.sessionKey ?? ""].join("\n"))
      .digest("hex")
      .slice(0, 12)}`;
  }
  return `tool-${crypto
    .createHash("sha1")
    .update(
      [
        params.createdAt,
        params.sessionKey ?? "",
        params.toolName,
        stringifyJson(params.toolParams) ?? "",
        stringifyJson(params.result) ?? "",
      ].join("\n"),
    )
    .digest("hex")
    .slice(0, 12)}`;
}

function buildFallbackToolCandidates(params: {
  captureId: string;
  createdAt: string;
  sourceRef?: string;
  sessionKey?: string;
  agentId?: string;
  workspaceDir?: string;
  scope: MemoryLifecycleCandidateScope;
  observation: ToolObservation;
  runId?: string;
  toolCallId?: string;
  durationMs?: number;
  toolParams: Record<string, unknown>;
  result?: unknown;
}): MemoryLifecycleCandidate[] {
  const evidence = dedupeDefinedStrings([
    ...params.observation.evidence,
    params.runId ? `Run ID: ${params.runId}` : undefined,
    params.toolCallId ? `Tool Call ID: ${params.toolCallId}` : undefined,
    typeof params.durationMs === "number" ? `Duration: ${String(params.durationMs)}ms` : undefined,
  ]);
  const metadata = {
    ...params.observation.metadata,
    runId: params.runId,
    toolCallId: params.toolCallId,
    durationMs: params.durationMs,
    toolParamsPreview: truncateText(stringifyJson(params.toolParams), 1_200),
    toolResultPreview: truncateText(
      extractToolResultText(params.result) ??
        stringifyJson(extractToolResultDetails(params.result)),
      1_200,
    ),
  };
  const candidates: MemoryLifecycleCandidate[] = [];
  const narrativeCandidate = buildToolOperationCaptureCandidate({
    id: params.captureId,
    sourceRef: params.sourceRef,
    sessionKey: params.sessionKey,
    agentId: params.agentId,
    workspaceDir: params.workspaceDir,
    createdAt: params.createdAt,
    captureText: params.observation.narrativeText,
    scope: params.scope,
    title: params.observation.title,
    evidence,
    tags: params.observation.tags,
    metadata,
    confidence: params.observation.confidence,
  });
  if (narrativeCandidate) {
    candidates.push(narrativeCandidate);
  }

  if (
    params.scope.visibility === "project" &&
    params.scope.projectId &&
    params.observation.projectEventText
  ) {
    const projectEventCandidate = buildProjectEventCaptureCandidate({
      id: `${params.captureId}:project-event`,
      source: TOOL_CAPTURE_SOURCE,
      sourceRef: params.sourceRef,
      sessionKey: params.sessionKey,
      agentId: params.agentId,
      workspaceDir: params.workspaceDir,
      createdAt: params.createdAt,
      captureText: params.observation.projectEventText,
      projectId: params.scope.projectId,
      title: params.observation.projectEventTitle ?? params.observation.title,
      evidence,
      tags: params.observation.tags,
      metadata,
    });
    if (projectEventCandidate) {
      candidates.push(projectEventCandidate);
    }
  }

  return candidates;
}

export async function captureSuccessfulToolResultToMemory(params: {
  workspaceDir: string;
  cfg?: OpenClawConfig;
  agentId?: string;
  sessionKey?: string;
  activeProjectId?: string;
  nowMs?: number;
  sourceRef?: string;
  scope?: MemoryLifecycleCandidateScope;
  toolName: string;
  toolParams?: Record<string, unknown>;
  result?: unknown;
  error?: string;
  durationMs?: number;
  runId?: string;
  toolCallId?: string;
}): Promise<ToolResultMemoryCaptureResult> {
  const toolName = trimToUndefined(params.toolName);
  if (!toolName) {
    return {
      captured: false,
      skippedReason: "missing-tool-name",
      candidateCount: 0,
      targetPaths: [],
      narrativeCandidateCount: 0,
      projectEventCandidateCount: 0,
    };
  }
  const toolParams = params.toolParams ?? {};
  const scope = resolveToolCaptureScope({
    scope: params.scope,
    sessionKey: params.sessionKey,
    activeProjectId: params.activeProjectId,
  });
  const observation = analyzeToolObservation({
    toolName,
    toolParams,
    result: params.result,
    scope,
    error: params.error,
  });
  if (!observation) {
    return {
      captured: false,
      skippedReason: "tool-result-not-durable",
      candidateCount: 0,
      targetPaths: [],
      narrativeCandidateCount: 0,
      projectEventCandidateCount: 0,
    };
  }

  const createdAt = new Date(params.nowMs ?? Date.now()).toISOString();
  const sourceRef =
    trimToUndefined(params.sourceRef) ??
    trimToUndefined(params.toolCallId) ??
    trimToUndefined(params.runId);
  const captureId = resolveToolCaptureId({
    createdAt,
    sourceRef,
    sessionKey: params.sessionKey,
    toolName,
    toolParams,
    result: params.result,
  });
  const fallbackCandidates = buildFallbackToolCandidates({
    captureId,
    createdAt,
    sourceRef,
    sessionKey: params.sessionKey,
    agentId: params.agentId,
    workspaceDir: params.workspaceDir,
    scope,
    observation,
    runId: params.runId,
    toolCallId: params.toolCallId,
    durationMs: params.durationMs,
    toolParams,
    result: params.result,
  });
  const result = await captureAndStageMemoryLifecycleCandidates({
    cfg: params.cfg,
    workspaceDir: params.workspaceDir,
    agentId: params.agentId,
    sessionKey: params.sessionKey,
    source: TOOL_CAPTURE_SOURCE,
    reason: "tool-result-writeback",
    nowMs: params.nowMs,
    metadata: {
      candidateId: captureId,
      createdAt,
      sourceRef,
      captureText: observation.narrativeText,
      title: observation.title,
      scope,
      evidence: fallbackCandidates[0]?.evidence ?? observation.evidence,
      tags: observation.tags,
      projectEventText: observation.projectEventText,
      projectEventTitle: observation.projectEventTitle,
      confidence: observation.confidence,
      ...observation.metadata,
      toolName,
      runId: params.runId,
      toolCallId: params.toolCallId,
      durationMs: params.durationMs,
    },
    fallbackCandidates,
    stageMetadata: {
      source: TOOL_CAPTURE_SOURCE,
      toolName,
      runId: params.runId,
      toolCallId: params.toolCallId,
    },
  });
  const stagedCandidates = result.staged.map((entry) => entry.effectiveCandidate);
  const narrativeCandidateCount = stagedCandidates.filter(
    (candidate) =>
      candidate.source === TOOL_CAPTURE_SOURCE && candidate.memoryType === "safe_ops_event",
  ).length;
  const projectEventCandidateCount = stagedCandidates.filter(
    (candidate) =>
      candidate.source === TOOL_CAPTURE_SOURCE && candidate.memoryType === "project_event",
  ).length;
  return {
    captured: result.staged.length > 0,
    skippedReason: result.staged.length === 0 ? "no-candidates-staged" : undefined,
    candidateCount: result.candidates.length,
    targetPaths: result.staged.map(
      (entry) => entry.persisted?.target.relativePath ?? entry.target.relativePath,
    ),
    narrativeCandidateCount,
    projectEventCandidateCount,
  };
}
