import { resolveAgentWorkspaceDir } from "../../../agents/agent-scope.js";
import {
  stewardAdjustMemoryPolicyCommand,
  stewardArchiveMemoryCommand,
  stewardCurateCommand,
  stewardDigestCommand,
  stewardEvaluateMemoryCommand,
  stewardFreshnessCommand,
  stewardIngestExplicitSession,
  stewardIncubateSkillsCommand,
  stewardMaintainCommand,
  stewardMorningBriefCommand,
  stewardNightRoiCommand,
  stewardPromoteSkillsCommand,
  stewardRebuildGraphCommand,
} from "../../../commands/steward.js";
import type { OpenClawConfig } from "../../../config/config.js";
import type { SessionEntry } from "../../../config/sessions.js";
import { createSubsystemLogger } from "../../../logging/subsystem.js";
import { promoteEligibleCuratedMemoryCandidates } from "../../../memory-lifecycle/curated-promotion.js";
import { resolveAgentIdFromSessionKey } from "../../../routing/session-key.js";
import type { RuntimeEnv } from "../../../runtime.js";
import { resolveHookConfig } from "../../config.js";
import type { HookHandler } from "../../hooks.js";

const HOOK_KEY = "knowledge-steward";
const DEFAULT_CURATE_LIMIT = 20;
const DEFAULT_INCUBATE_LIMIT = 50;
const DEFAULT_PROMOTE_LIMIT = 50;
const DEFAULT_MIN_CANDIDATES = 2;
const DEFAULT_MEMORY_PROMOTE_LIMIT = 50;
const DEFAULT_EVALUATE_LOOKBACK_DAYS = 14;

const log = createSubsystemLogger("hooks/knowledge-steward");

function resolveHookPositiveInt(raw: unknown, fallback: number): string {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    return String(Math.trunc(raw));
  }
  if (typeof raw === "string") {
    const parsed = Number.parseInt(raw, 10);
    if (Number.isFinite(parsed) && parsed > 0) {
      return String(parsed);
    }
  }
  return String(fallback);
}

function createSilentRuntime(): RuntimeEnv {
  return {
    log: () => {},
    error: (value: unknown) => {
      throw new Error(String(value));
    },
    exit: (code: number) => {
      throw new Error(`exit ${code}`);
    },
  };
}

async function captureRuntimeJsonResult<T>(
  run: (runtime: RuntimeEnv) => Promise<void>,
): Promise<T> {
  const logs: string[] = [];
  const runtime: RuntimeEnv = {
    log: (value: unknown) => logs.push(String(value)),
    error: (value: unknown) => {
      throw new Error(String(value));
    },
    exit: (code: number) => {
      throw new Error(`exit ${code}`);
    },
  };
  await run(runtime);
  const payload = logs.find(
    (entry) => entry.trim().startsWith("{") || entry.trim().startsWith("["),
  );
  if (!payload) {
    throw new Error("knowledge-steward subcommand did not emit JSON");
  }
  return JSON.parse(payload) as T;
}

const runKnowledgeSteward: HookHandler = async (event) => {
  if (event.type !== "command" || (event.action !== "new" && event.action !== "reset")) {
    return;
  }

  try {
    const cfg = event.context.cfg as OpenClawConfig | undefined;
    const previousSessionEntry = event.context.previousSessionEntry as SessionEntry | undefined;
    const agentId = resolveAgentIdFromSessionKey(event.sessionKey);
    const workspaceDir =
      typeof event.context.workspaceDir === "string" && event.context.workspaceDir.trim()
        ? event.context.workspaceDir.trim()
        : cfg
          ? resolveAgentWorkspaceDir(cfg, agentId)
          : "";

    if (!cfg || !workspaceDir || !previousSessionEntry?.sessionId) {
      log.debug("knowledge-steward skipped: missing config/workspace/previous session", {
        hasConfig: Boolean(cfg),
        workspaceDir,
        hasPreviousSession: Boolean(previousSessionEntry?.sessionId),
      });
      return;
    }

    const hookConfig = resolveHookConfig(cfg, HOOK_KEY);
    const runtime = createSilentRuntime();
    const ingest = await stewardIngestExplicitSession({
      sessionKey: event.sessionKey,
      agentId,
      workspaceDir,
      entry: previousSessionEntry,
      apply: true,
    });

    if (ingest.keptSessions === 0) {
      log.debug("knowledge-steward skipped follow-up passes: no durable candidates found", {
        sessionKey: event.sessionKey,
        sessionId: previousSessionEntry.sessionId,
      });
      return;
    }

    await stewardCurateCommand(
      {
        workspace: workspaceDir,
        agent: agentId,
        limit: resolveHookPositiveInt(hookConfig?.curateLimit, DEFAULT_CURATE_LIMIT),
        apply: true,
      },
      runtime,
    );
    await stewardMaintainCommand(
      {
        workspace: workspaceDir,
        agent: agentId,
        apply: true,
      },
      runtime,
    );
    const memoryPromotions = await promoteEligibleCuratedMemoryCandidates({
      workspaceDir,
      limit: Number.parseInt(
        resolveHookPositiveInt(hookConfig?.memoryPromoteLimit, DEFAULT_MEMORY_PROMOTE_LIMIT),
        10,
      ),
    });
    const memoryEvaluation = await captureRuntimeJsonResult<{ recommendations?: unknown[] }>(
      (captureRuntime) =>
        stewardEvaluateMemoryCommand(
          {
            workspace: workspaceDir,
            agent: agentId,
            lookbackDays: resolveHookPositiveInt(
              hookConfig?.evaluateLookbackDays,
              DEFAULT_EVALUATE_LOOKBACK_DAYS,
            ),
            apply: true,
            json: true,
          },
          captureRuntime,
        ),
    );
    const policyAdjustment = await captureRuntimeJsonResult<{ appliedActions?: unknown[] }>(
      (captureRuntime) =>
        stewardAdjustMemoryPolicyCommand(
          {
            workspace: workspaceDir,
            agent: agentId,
            apply: true,
            json: true,
          },
          captureRuntime,
        ),
    );
    const archive = await captureRuntimeJsonResult<{
      archivedDailyNotes?: number;
      monthlyRollups?: unknown[];
      yearlyRollups?: unknown[];
      archivePaths?: string[];
    }>((captureRuntime) =>
      stewardArchiveMemoryCommand(
        {
          workspace: workspaceDir,
          agent: agentId,
          apply: true,
          json: true,
        },
        captureRuntime,
      ),
    );
    const graphRebuild = await captureRuntimeJsonResult<{
      totals?: { entityCount?: number; relationCount?: number };
      snapshotPath?: string;
      materializedPath?: string;
      artifactPaths?: string[];
    }>((captureRuntime) =>
      stewardRebuildGraphCommand(
        {
          workspace: workspaceDir,
          agent: agentId,
          apply: true,
          json: true,
        },
        captureRuntime,
      ),
    );
    const digest = await captureRuntimeJsonResult<{
      digestPath?: string;
      highlights?: unknown[];
    }>((captureRuntime) =>
      stewardDigestCommand(
        {
          workspace: workspaceDir,
          agent: agentId,
          apply: true,
          json: true,
        },
        captureRuntime,
      ),
    );
    const morningBrief = await captureRuntimeJsonResult<{
      briefPath?: string;
      topPriorities?: unknown[];
      attentionItems?: unknown[];
    }>((captureRuntime) =>
      stewardMorningBriefCommand(
        {
          workspace: workspaceDir,
          agent: agentId,
          apply: true,
          json: true,
        },
        captureRuntime,
      ),
    );
    const freshness = await captureRuntimeJsonResult<{
      summary?: {
        planes?: { stale?: number };
        jobs?: { stale?: number };
      };
      artifactPaths?: string[];
    }>((captureRuntime) =>
      stewardFreshnessCommand(
        {
          workspace: workspaceDir,
          agent: agentId,
          apply: true,
          json: true,
        },
        captureRuntime,
      ),
    );
    const nightRoi = await captureRuntimeJsonResult<{
      totals?: { productiveRuns?: number; runCount?: number; productivityRatio?: number };
      artifactPaths?: string[];
    }>((captureRuntime) =>
      stewardNightRoiCommand(
        {
          workspace: workspaceDir,
          agent: agentId,
          lookbackDays: resolveHookPositiveInt(
            hookConfig?.evaluateLookbackDays,
            DEFAULT_EVALUATE_LOOKBACK_DAYS,
          ),
          apply: true,
          json: true,
        },
        captureRuntime,
      ),
    );
    await stewardIncubateSkillsCommand(
      {
        workspace: workspaceDir,
        agent: agentId,
        limit: resolveHookPositiveInt(hookConfig?.incubateLimit, DEFAULT_INCUBATE_LIMIT),
        apply: true,
      },
      runtime,
    );
    await stewardPromoteSkillsCommand(
      {
        workspace: workspaceDir,
        agent: agentId,
        limit: resolveHookPositiveInt(hookConfig?.promoteLimit, DEFAULT_PROMOTE_LIMIT),
        minCandidates: resolveHookPositiveInt(hookConfig?.minCandidates, DEFAULT_MIN_CANDIDATES),
        apply: true,
      },
      runtime,
    );

    log.info("knowledge-steward completed", {
      sessionKey: event.sessionKey,
      sessionId: previousSessionEntry.sessionId,
      workspaceDir,
      memoryCandidates: ingest.memoryCandidates,
      promotedMemory: memoryPromotions.promotedCount,
      pendingMemoryApproval: memoryPromotions.pendingApprovalCount,
      memoryRecommendations: memoryEvaluation.recommendations?.length ?? 0,
      policyActions: policyAdjustment.appliedActions?.length ?? 0,
      archivedDailyNotes: archive.archivedDailyNotes ?? 0,
      monthlyArchiveRollups: archive.monthlyRollups?.length ?? 0,
      yearlyArchiveRollups: archive.yearlyRollups?.length ?? 0,
      graphEntities: graphRebuild.totals?.entityCount ?? 0,
      graphRelations: graphRebuild.totals?.relationCount ?? 0,
      graphSnapshotPath: graphRebuild.snapshotPath,
      digestPath: digest.digestPath,
      digestHighlights: digest.highlights?.length ?? 0,
      morningBriefPath: morningBrief.briefPath,
      morningBriefPriorities: morningBrief.topPriorities?.length ?? 0,
      morningBriefAttention: morningBrief.attentionItems?.length ?? 0,
      staleMemoryPlanes: freshness.summary?.planes?.stale ?? 0,
      staleMemoryJobs: freshness.summary?.jobs?.stale ?? 0,
      nightRoiRuns: nightRoi.totals?.runCount ?? 0,
      nightRoiProductiveRuns: nightRoi.totals?.productiveRuns ?? 0,
      nightRoiRatio: nightRoi.totals?.productivityRatio ?? 0,
      skillCandidates: ingest.skillCandidates,
    });
  } catch (err) {
    log.error("knowledge-steward failed", {
      error: err instanceof Error ? err.message : String(err),
    });
  }
};

export default runKnowledgeSteward;
