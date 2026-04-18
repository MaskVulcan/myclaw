import { resolveAgentWorkspaceDir } from "../../../src/agents/agent-scope.js";
import type { OpenClawConfig } from "../../../src/config/config.js";
import { loadConfig } from "../../../src/config/config.js";
import { captureSuccessfulToolResultToMemory } from "../../../src/memory-lifecycle/tool-capture.js";
import type {
  PluginHookAfterToolCallEvent,
  PluginHookToolContext,
} from "../../../src/plugins/types.js";

function trimToUndefined(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

export async function captureSuccessfulToolResultOnAfterToolCall(params: {
  event: PluginHookAfterToolCallEvent;
  ctx: PluginHookToolContext;
  cfg?: OpenClawConfig;
}) {
  if (trimToUndefined(params.event.error)) {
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

  return await captureSuccessfulToolResultToMemory({
    cfg,
    workspaceDir,
    agentId: params.ctx.agentId,
    sessionKey: params.ctx.sessionKey,
    activeProjectId: params.ctx.activeProjectId,
    sourceRef:
      trimToUndefined(params.event.toolCallId) ??
      trimToUndefined(params.event.runId) ??
      `${params.event.toolName}:${Date.now().toString()}`,
    toolName: params.event.toolName,
    toolParams: params.event.params,
    result: params.event.result,
    durationMs: params.event.durationMs,
    runId: params.event.runId,
    toolCallId: params.event.toolCallId,
  });
}
