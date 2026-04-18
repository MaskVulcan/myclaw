import { definePluginEntry } from "openclaw/plugin-sdk/plugin-entry";
import { resolveAgentWorkspaceDir } from "../../src/agents/agent-scope.js";
import { builtInLifecycleCaptureProvider } from "./src/capture-provider.js";
import { registerMemoryCli } from "./src/cli.js";
import { captureDelegationMemoryOnSubagentEnded } from "./src/delegation-capture.js";
import {
  buildMemoryFlushPlan,
  DEFAULT_MEMORY_FLUSH_FORCE_TRANSCRIPT_BYTES,
  DEFAULT_MEMORY_FLUSH_PROMPT,
  DEFAULT_MEMORY_FLUSH_SOFT_TOKENS,
} from "./src/flush-plan.js";
import { captureToolFailureLearningOnAfterToolCall } from "./src/learning-capture.js";
import {
  adjustMemoryPolicyMaintenanceJob,
  archiveRollupMaintenanceJob,
  dailyDigestMaintenanceJob,
  evaluateMemoryMaintenanceJob,
  freshnessHeartbeatMaintenanceJob,
  graphRebuildMaintenanceJob,
  morningBriefMaintenanceJob,
  nightWorkRoiMaintenanceJob,
} from "./src/maintenance-jobs.js";
import { memoryWriteFeedbackObserver } from "./src/memory-write-feedback.js";
import { registerBuiltInMemoryEmbeddingProviders } from "./src/memory/provider-adapters.js";
import { memoryCoreLifecycleOrchestrator } from "./src/orchestrator.js";
import { memoryCorePrefetchProvider } from "./src/prefetch.js";
import { memoryCorePromotionPolicy } from "./src/promotion-policy.js";
import { buildPromptSection } from "./src/prompt-section.js";
import { memoryCorePublicArtifactsProvider } from "./src/public-artifacts.js";
import { memoryRuntime } from "./src/runtime-provider.js";
import { structuredMemoryCorpusSupplement } from "./src/structured-corpus-supplement.js";
import { captureSuccessfulToolResultOnAfterToolCall } from "./src/tool-capture.js";
import { createMemoryGetTool, createMemorySearchTool } from "./src/tools.js";
export {
  buildMemoryFlushPlan,
  DEFAULT_MEMORY_FLUSH_FORCE_TRANSCRIPT_BYTES,
  DEFAULT_MEMORY_FLUSH_PROMPT,
  DEFAULT_MEMORY_FLUSH_SOFT_TOKENS,
} from "./src/flush-plan.js";
export { buildPromptSection } from "./src/prompt-section.js";

export default definePluginEntry({
  id: "memory-core",
  name: "Memory (Core)",
  description: "File-backed memory search tools and CLI",
  kind: "memory",
  register(api) {
    registerBuiltInMemoryEmbeddingProviders(api);
    api.registerMemoryCapability({
      orchestrator: memoryCoreLifecycleOrchestrator,
      promptBuilder: buildPromptSection,
      flushPlanResolver: buildMemoryFlushPlan,
      runtime: memoryRuntime,
      publicArtifacts: memoryCorePublicArtifactsProvider,
      prefetchProvider: memoryCorePrefetchProvider,
    });
    api.registerMemoryCaptureProvider(builtInLifecycleCaptureProvider);
    api.registerMemoryPersistObserver(memoryWriteFeedbackObserver);
    api.registerMemoryCorpusSupplement(structuredMemoryCorpusSupplement);
    api.registerMemoryMaintenanceJob(archiveRollupMaintenanceJob);
    api.registerMemoryMaintenanceJob(graphRebuildMaintenanceJob);
    api.registerMemoryMaintenanceJob(dailyDigestMaintenanceJob);
    api.registerMemoryMaintenanceJob(morningBriefMaintenanceJob);
    api.registerMemoryMaintenanceJob(evaluateMemoryMaintenanceJob);
    api.registerMemoryMaintenanceJob(adjustMemoryPolicyMaintenanceJob);
    api.registerMemoryMaintenanceJob(freshnessHeartbeatMaintenanceJob);
    api.registerMemoryMaintenanceJob(nightWorkRoiMaintenanceJob);
    api.registerMemoryPromotionPolicy(memoryCorePromotionPolicy);
    api.on("subagent_ended", async (event, ctx) => {
      await captureDelegationMemoryOnSubagentEnded({ event, ctx });
    });
    api.on("after_tool_call", async (event, ctx) => {
      await captureSuccessfulToolResultOnAfterToolCall({ event, ctx });
      await captureToolFailureLearningOnAfterToolCall({ event, ctx });
    });
    api.on("session_start", async (event, ctx) => {
      if (!ctx.agentId) {
        return;
      }
      await memoryCoreLifecycleOrchestrator.initialize?.({
        cfg: api.config,
        agentId: ctx.agentId,
        workspaceDir: resolveAgentWorkspaceDir(api.config, ctx.agentId),
        sessionId: event.sessionId,
        sessionKey: ctx.sessionKey,
        reason: "session_start",
      });
    });

    api.registerTool(
      (ctx) =>
        createMemorySearchTool({
          config: ctx.config,
          agentSessionKey: ctx.sessionKey,
          workspaceDir: ctx.workspaceDir,
          activeProjectId: ctx.activeProjectId,
        }),
      { names: ["memory_search"] },
    );

    api.registerTool(
      (ctx) =>
        createMemoryGetTool({
          config: ctx.config,
          agentSessionKey: ctx.sessionKey,
          workspaceDir: ctx.workspaceDir,
          activeProjectId: ctx.activeProjectId,
        }),
      { names: ["memory_get"] },
    );

    api.registerCli(
      ({ program }) => {
        registerMemoryCli(program);
      },
      {
        descriptors: [
          {
            name: "memory",
            description: "Search, inspect, and reindex memory files",
            hasSubcommands: true,
          },
        ],
      },
    );
  },
});
