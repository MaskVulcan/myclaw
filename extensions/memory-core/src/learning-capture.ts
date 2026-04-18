import { resolveAgentWorkspaceDir } from "../../../src/agents/agent-scope.js";
import type { OpenClawConfig } from "../../../src/config/config.js";
import { loadConfig } from "../../../src/config/config.js";
import { captureLearningObservationToMemory } from "../../../src/memory-lifecycle/learning-capture.js";
import { resolveMemoryLifecycleScope } from "../../../src/memory-lifecycle/scope.js";
import type {
  PluginHookAfterToolCallEvent,
  PluginHookToolContext,
} from "../../../src/plugins/types.js";

function trimToUndefined(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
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

function truncateText(value: string, maxChars: number): string {
  return value.length <= maxChars
    ? value
    : `${value.slice(0, Math.max(1, maxChars - 3)).trimEnd()}...`;
}

function renderToolFailureLearningText(params: {
  toolName: string;
  error: string;
  paramsJson?: string;
  durationMs?: number;
  runId?: string;
  toolCallId?: string;
}): string {
  return [
    `Tool ${params.toolName} failed.`,
    `Error: ${params.error}`,
    typeof params.durationMs === "number" ? `Duration: ${String(params.durationMs)}ms` : undefined,
    params.runId ? `Run ID: ${params.runId}` : undefined,
    params.toolCallId ? `Tool Call ID: ${params.toolCallId}` : undefined,
    params.paramsJson ? "" : undefined,
    params.paramsJson ? "Invocation Params:" : undefined,
    params.paramsJson ? params.paramsJson : undefined,
  ]
    .filter((line): line is string => Boolean(line))
    .join("\n");
}

export async function captureToolFailureLearningOnAfterToolCall(params: {
  event: PluginHookAfterToolCallEvent;
  ctx: PluginHookToolContext;
  cfg?: OpenClawConfig;
}) {
  const error = trimToUndefined(params.event.error);
  if (!error) {
    return null;
  }

  let cfg = params.cfg;
  if (!cfg) {
    try {
      cfg = loadConfig();
    } catch {
      cfg = undefined;
    }
  }
  if (!cfg || !params.ctx.agentId) {
    return null;
  }
  const workspaceDir = resolveAgentWorkspaceDir(cfg, params.ctx.agentId);
  if (!workspaceDir) {
    return null;
  }

  const scope = resolveMemoryLifecycleScope({
    sessionKey: params.ctx.sessionKey,
  });
  const paramsJson = trimToUndefined(stringifyJson(params.event.params));
  const text = renderToolFailureLearningText({
    toolName: params.event.toolName,
    error,
    paramsJson: paramsJson ? truncateText(paramsJson, 1_200) : undefined,
    durationMs: params.event.durationMs,
    runId: params.event.runId,
    toolCallId: params.event.toolCallId,
  });

  return await captureLearningObservationToMemory({
    cfg,
    workspaceDir,
    agentId: params.ctx.agentId,
    sessionKey: params.ctx.sessionKey,
    category: "error",
    title: `Tool Failure: ${params.event.toolName}`,
    text,
    sourceRef:
      trimToUndefined(params.event.toolCallId) ??
      trimToUndefined(params.event.runId) ??
      `${params.event.toolName}:${Date.now().toString()}`,
    scope,
    tags: ["tool-failure", `tool/${params.event.toolName}`],
    evidence: [
      params.event.runId ? `Run ID: ${params.event.runId}` : undefined,
      params.event.toolCallId ? `Tool Call ID: ${params.event.toolCallId}` : undefined,
    ],
    metadata: {
      toolName: params.event.toolName,
      toolParams: params.event.params,
      durationMs: params.event.durationMs,
      runId: params.event.runId,
      toolCallId: params.event.toolCallId,
    },
  });
}
