import type { OpenClawConfig } from "openclaw/plugin-sdk/memory-core-host-runtime-core";
import { resolveAgentWorkspaceDir } from "../../../src/agents/agent-scope.js";
import { adjustUnifiedMemoryPolicy } from "../../../src/memory-lifecycle/adjust-policy.js";
import { generateUnifiedArchiveRollups } from "../../../src/memory-lifecycle/archive.js";
import { generateUnifiedDailyDigest } from "../../../src/memory-lifecycle/digest.js";
import { evaluateUnifiedMemoryEvolution } from "../../../src/memory-lifecycle/evaluate.js";
import { evaluateUnifiedMemoryFreshness } from "../../../src/memory-lifecycle/freshness.js";
import { rebuildStructuredMemoryGraph } from "../../../src/memory-lifecycle/graph-rebuild.js";
import {
  MEMORY_MAINTENANCE_JOB_ADJUST_MEMORY_POLICY,
  MEMORY_MAINTENANCE_JOB_ARCHIVE_ROLLUP,
  MEMORY_MAINTENANCE_JOB_DAILY_DIGEST,
  MEMORY_MAINTENANCE_JOB_EVALUATE_MEMORY,
  MEMORY_MAINTENANCE_JOB_FRESHNESS_HEARTBEAT,
  MEMORY_MAINTENANCE_JOB_GRAPH_REBUILD,
  MEMORY_MAINTENANCE_JOB_MORNING_BRIEF,
  MEMORY_MAINTENANCE_JOB_NIGHT_WORK_ROI,
} from "../../../src/memory-lifecycle/maintenance-job-ids.js";
import { generateUnifiedMorningBrief } from "../../../src/memory-lifecycle/morning-brief.js";
import { evaluateNightWorkRoi } from "../../../src/memory-lifecycle/night-roi.js";
import type { MemoryMaintenanceJob } from "../../../src/plugins/memory-state.js";

function resolveMaintenanceWorkspaceDir(params: {
  cfg?: OpenClawConfig;
  agentId?: string;
  workspaceDir?: string;
}): string | null {
  if (typeof params.workspaceDir === "string" && params.workspaceDir.trim()) {
    return params.workspaceDir;
  }
  if (!params.cfg || !params.agentId) {
    return null;
  }
  return resolveAgentWorkspaceDir(params.cfg, params.agentId);
}

function resolvePositiveIntMetadata(
  metadata: Record<string, unknown> | undefined,
  key: string,
): number | undefined {
  const raw = metadata?.[key];
  return typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? Math.trunc(raw) : undefined;
}

export const evaluateMemoryMaintenanceJob: MemoryMaintenanceJob = {
  id: MEMORY_MAINTENANCE_JOB_EVALUATE_MEMORY,
  async run(params) {
    const workspaceDir = resolveMaintenanceWorkspaceDir(params);
    if (!workspaceDir) {
      return {
        changed: false,
        summary: "skipped evaluate-memory: workspace unavailable",
      };
    }
    const result = await evaluateUnifiedMemoryEvolution({
      workspaceDir,
      lookbackDays: resolvePositiveIntMetadata(params.metadata, "lookbackDays"),
    });
    return {
      jobId: MEMORY_MAINTENANCE_JOB_EVALUATE_MEMORY,
      changed: true,
      summary: `evaluated memory evolution across ${result.totals.searches} searches and ${result.totals.gets} gets`,
      metadata: {
        result,
      },
    };
  },
};

export const dailyDigestMaintenanceJob: MemoryMaintenanceJob = {
  id: MEMORY_MAINTENANCE_JOB_DAILY_DIGEST,
  async run(params) {
    const workspaceDir = resolveMaintenanceWorkspaceDir(params);
    if (!workspaceDir) {
      return {
        changed: false,
        summary: "skipped daily-digest: workspace unavailable",
      };
    }
    const result = await generateUnifiedDailyDigest({
      workspaceDir,
    });
    return {
      jobId: MEMORY_MAINTENANCE_JOB_DAILY_DIGEST,
      changed: true,
      summary: `generated daily digest with ${result.highlights.length} highlights`,
      metadata: {
        result,
      },
    };
  },
};

export const archiveRollupMaintenanceJob: MemoryMaintenanceJob = {
  id: MEMORY_MAINTENANCE_JOB_ARCHIVE_ROLLUP,
  async run(params) {
    const workspaceDir = resolveMaintenanceWorkspaceDir(params);
    if (!workspaceDir) {
      return {
        changed: false,
        summary: "skipped archive-rollup: workspace unavailable",
      };
    }
    const result = await generateUnifiedArchiveRollups({
      workspaceDir,
    });
    return {
      jobId: MEMORY_MAINTENANCE_JOB_ARCHIVE_ROLLUP,
      changed: result.archivePaths.length > 0,
      summary: `generated ${result.monthlyRollups.length} monthly and ${result.yearlyRollups.length} yearly archive rollups`,
      metadata: {
        result,
      },
    };
  },
};

export const morningBriefMaintenanceJob: MemoryMaintenanceJob = {
  id: MEMORY_MAINTENANCE_JOB_MORNING_BRIEF,
  async run(params) {
    const workspaceDir = resolveMaintenanceWorkspaceDir(params);
    if (!workspaceDir) {
      return {
        changed: false,
        summary: "skipped morning-brief: workspace unavailable",
      };
    }
    const result = await generateUnifiedMorningBrief({
      workspaceDir,
    });
    return {
      jobId: MEMORY_MAINTENANCE_JOB_MORNING_BRIEF,
      changed: true,
      summary: `generated morning brief with ${result.summary.topPriorities} priorities and ${result.summary.attentionItems} attention items`,
      metadata: {
        result,
      },
    };
  },
};

export const graphRebuildMaintenanceJob: MemoryMaintenanceJob = {
  id: MEMORY_MAINTENANCE_JOB_GRAPH_REBUILD,
  async run(params) {
    const workspaceDir = resolveMaintenanceWorkspaceDir(params);
    if (!workspaceDir) {
      return {
        changed: false,
        summary: "skipped graph-rebuild: workspace unavailable",
      };
    }
    const result = await rebuildStructuredMemoryGraph({
      workspaceDir,
    });
    return {
      jobId: MEMORY_MAINTENANCE_JOB_GRAPH_REBUILD,
      changed: result.totals.recordCount > 0,
      summary: `rebuilt graph with ${result.totals.entityCount} entities and ${result.totals.relationCount} relations`,
      metadata: {
        result,
      },
    };
  },
};

export const adjustMemoryPolicyMaintenanceJob: MemoryMaintenanceJob = {
  id: MEMORY_MAINTENANCE_JOB_ADJUST_MEMORY_POLICY,
  async run(params) {
    const workspaceDir = resolveMaintenanceWorkspaceDir(params);
    if (!workspaceDir) {
      return {
        changed: false,
        summary: "skipped adjust-memory-policy: workspace unavailable",
      };
    }
    const result = await adjustUnifiedMemoryPolicy({
      workspaceDir,
    });
    return {
      jobId: MEMORY_MAINTENANCE_JOB_ADJUST_MEMORY_POLICY,
      changed: result.changed,
      summary: `applied ${result.appliedActions.length} memory policy adjustments`,
      metadata: {
        result,
      },
    };
  },
};

export const freshnessHeartbeatMaintenanceJob: MemoryMaintenanceJob = {
  id: MEMORY_MAINTENANCE_JOB_FRESHNESS_HEARTBEAT,
  async run(params) {
    const workspaceDir = resolveMaintenanceWorkspaceDir(params);
    if (!workspaceDir) {
      return {
        changed: false,
        summary: "skipped freshness-heartbeat: workspace unavailable",
      };
    }
    const result = await evaluateUnifiedMemoryFreshness({
      workspaceDir,
    });
    return {
      jobId: MEMORY_MAINTENANCE_JOB_FRESHNESS_HEARTBEAT,
      changed: true,
      summary: `freshness heartbeat found ${result.summary.planes.stale} stale planes and ${result.summary.jobs.stale} stale jobs`,
      metadata: {
        result,
      },
    };
  },
};

export const nightWorkRoiMaintenanceJob: MemoryMaintenanceJob = {
  id: MEMORY_MAINTENANCE_JOB_NIGHT_WORK_ROI,
  async run(params) {
    const workspaceDir = resolveMaintenanceWorkspaceDir(params);
    if (!workspaceDir) {
      return {
        changed: false,
        summary: "skipped night-work-roi: workspace unavailable",
      };
    }
    const result = await evaluateNightWorkRoi({
      workspaceDir,
      lookbackDays: resolvePositiveIntMetadata(params.metadata, "lookbackDays"),
    });
    return {
      jobId: MEMORY_MAINTENANCE_JOB_NIGHT_WORK_ROI,
      changed: result.totals.productiveRuns > 0,
      summary: `night work ROI observed ${result.totals.productiveRuns} productive runs across ${result.totals.runCount} total runs`,
      metadata: {
        result,
      },
    };
  },
};
