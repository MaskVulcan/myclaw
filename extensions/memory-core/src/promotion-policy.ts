import type { OpenClawConfig } from "openclaw/plugin-sdk/memory-core-host-runtime-core";
import { resolveAgentWorkspaceDir } from "../../../src/agents/agent-scope.js";
import {
  loadUnifiedMemoryPolicyState,
  resolvePromotionMinimumConfidence,
} from "../../../src/memory-lifecycle/policy-state.js";
import type {
  MemoryLifecycleCandidate,
  MemoryPromotionDecision,
  MemoryPromotionPolicy,
} from "../../../src/plugins/memory-state.js";

function resolvePromotionWorkspaceDir(params: {
  candidate: MemoryLifecycleCandidate;
  cfg?: OpenClawConfig;
}): string | null {
  if (typeof params.candidate.workspaceDir === "string" && params.candidate.workspaceDir.trim()) {
    return params.candidate.workspaceDir;
  }
  if (!params.cfg || !params.candidate.agentId) {
    return null;
  }
  return resolveAgentWorkspaceDir(params.cfg, params.candidate.agentId);
}

function resolvePromotionTarget(candidate: MemoryLifecycleCandidate): {
  target: string;
  reason: string;
} {
  const tags = new Set((candidate.tags ?? []).map((tag) => tag.toLowerCase()));
  if (tags.has("tooling") || tags.has("tool") || tags.has("command") || tags.has("cli")) {
    return {
      target: "TOOLS.md",
      reason: "tooling-related promotable memory",
    };
  }
  if (tags.has("workflow") || tags.has("agent") || tags.has("process") || tags.has("delegation")) {
    return {
      target: "AGENTS.md",
      reason: "workflow-related promotable memory",
    };
  }
  if (candidate.memoryType === "preference" || candidate.memoryType === "persona") {
    return {
      target: "SOUL.md",
      reason: "behavior-related promotable memory",
    };
  }
  return {
    target: "MEMORY.md",
    reason: "general long-term promotable memory",
  };
}

function evaluateMemoryCorePromotion(params: {
  candidate: MemoryLifecycleCandidate;
  cfg?: OpenClawConfig;
}): MemoryPromotionDecision {
  const { candidate } = params;
  if (candidate.sensitivity === "secret_ref_only") {
    return {
      allow: false,
      reason: "secret_ref_only memory requires manual review",
    };
  }
  if (candidate.durability !== "promotable") {
    return {
      allow: false,
      reason: "candidate is not marked promotable",
    };
  }

  const { target, reason } = resolvePromotionTarget(candidate);
  const workspaceDir = resolvePromotionWorkspaceDir(params);
  if (!workspaceDir) {
    return {
      allow: true,
      target,
      reason,
    };
  }

  const policy = loadUnifiedMemoryPolicyState({
    workspaceDir,
  });
  const minimumConfidence = resolvePromotionMinimumConfidence({
    policy,
    target,
    visibility: candidate.scope.visibility,
  });
  if (candidate.confidence < minimumConfidence) {
    return {
      allow: false,
      reason: `candidate confidence below promotion threshold (${minimumConfidence.toFixed(2)})`,
      metadata: {
        requiredConfidence: minimumConfidence,
        target,
      },
    };
  }
  return {
    allow: true,
    target,
    reason,
    metadata: {
      requiredConfidence: minimumConfidence,
    },
  };
}

export const memoryCorePromotionPolicy: MemoryPromotionPolicy = {
  evaluate(params) {
    return evaluateMemoryCorePromotion(params);
  },
};

export { evaluateMemoryCorePromotion };
