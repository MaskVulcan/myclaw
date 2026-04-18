import type { OpenClawConfig } from "openclaw/plugin-sdk/memory-core-host-runtime-core";
import { resolveAgentWorkspaceDir } from "../../../src/agents/agent-scope.js";
import { loadUnifiedMemoryPolicyState } from "../../../src/memory-lifecycle/policy-state.js";

export type MemoryRecallPolicy = {
  preferCitationBoundGets: boolean;
  preferProjectScopedSearch: boolean;
};

const DEFAULT_MEMORY_RECALL_POLICY: MemoryRecallPolicy = {
  preferCitationBoundGets: false,
  preferProjectScopedSearch: false,
};

export function loadMemoryRecallPolicy(params: {
  cfg?: OpenClawConfig;
  agentId?: string;
  workspaceDir?: string;
}): MemoryRecallPolicy {
  const workspaceDir =
    params.workspaceDir?.trim() ||
    (params.cfg && params.agentId
      ? resolveAgentWorkspaceDir(params.cfg, params.agentId)
      : undefined);
  if (!workspaceDir) {
    return DEFAULT_MEMORY_RECALL_POLICY;
  }
  try {
    const policy = loadUnifiedMemoryPolicyState({ workspaceDir });
    return {
      preferCitationBoundGets: policy.recall.preferCitationBoundGets === true,
      preferProjectScopedSearch: policy.recall.preferProjectScopedSearch === true,
    };
  } catch {
    return DEFAULT_MEMORY_RECALL_POLICY;
  }
}
