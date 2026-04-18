import {
  queueUnifiedMemoryPrefetchContextFiles,
  resolveUnifiedMemoryPrefetchContextFiles,
} from "../../../src/memory-lifecycle/prefetch.js";
import type { MemoryPrefetchProvider } from "../../../src/plugins/memory-state.js";

export const memoryCorePrefetchProvider: MemoryPrefetchProvider = {
  async prefetch(params) {
    return resolveUnifiedMemoryPrefetchContextFiles({
      workspaceDir: params.workspaceDir,
      sessionKey: params.sessionKey,
      activeProjectId: params.activeProjectId,
      nowMs: params.nowMs,
      maxChars: params.maxChars,
    });
  },
  async queuePrefetch(params) {
    await queueUnifiedMemoryPrefetchContextFiles({
      workspaceDir: params.workspaceDir,
      sessionKey: params.sessionKey,
      activeProjectId: params.activeProjectId,
      reason: params.reason,
      nowMs: params.nowMs,
      maxChars: params.maxChars,
    });
  },
};
