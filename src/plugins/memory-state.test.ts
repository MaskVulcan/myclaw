import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  _resetMemoryPluginState,
  archiveMemoryLifecycle,
  buildMemoryPromptSection,
  captureMemoryLifecycleCandidates,
  clearMemoryPluginState,
  getMemoryCapabilityRegistration,
  getMemoryLifecycleOrchestrator,
  getMemoryPrefetchProvider,
  getMemoryRuntime,
  initializeMemoryLifecycle,
  listMemoryCaptureProviders,
  maintainMemoryLifecycle,
  persistMemoryLifecycleCandidates,
  promoteMemoryLifecycle,
  listMemoryCorpusSupplements,
  listMemoryGovernancePolicies,
  listMemoryMaintenanceJobs,
  listMemoryPersistObservers,
  listMemoryPromotionPolicies,
  listMemoryPromptSupplements,
  registerMemoryCapability,
  registerMemoryCaptureProvider,
  registerMemoryCorpusSupplement,
  registerMemoryFlushPlanResolver,
  registerMemoryGovernancePolicy,
  registerMemoryMaintenanceJob,
  registerMemoryPersistObserver,
  registerMemoryPromotionPolicy,
  registerMemoryPromptSection,
  registerMemoryPromptSupplement,
  registerMemoryRuntime,
  queueMemoryPrefetch,
  resolveMemoryPrefetchContextFiles,
  resolveMemoryFlushPlan,
  restoreMemoryPluginState,
  snapshotMemoryPluginState,
} from "./memory-state.js";

function createMemoryRuntime() {
  return {
    async getMemorySearchManager() {
      return { manager: null, error: "missing" };
    },
    resolveMemoryBackendConfig() {
      return { backend: "builtin" as const };
    },
  };
}

function createMemoryFlushPlan(relativePath: string) {
  return {
    softThresholdTokens: 1,
    forceFlushTranscriptBytes: 2,
    reserveTokensFloor: 3,
    prompt: relativePath,
    systemPrompt: relativePath,
    relativePath,
  };
}

function expectClearedMemoryState() {
  expect(resolveMemoryFlushPlan({})).toBeNull();
  expect(buildMemoryPromptSection({ availableTools: new Set(["memory_search"]) })).toEqual([]);
  expect(getMemoryRuntime()).toBeUndefined();
  expect(getMemoryCapabilityRegistration()).toBeUndefined();
  expect(listMemoryCorpusSupplements()).toEqual([]);
  expect(listMemoryPromptSupplements()).toEqual([]);
  expect(listMemoryCaptureProviders()).toEqual([]);
  expect(listMemoryPersistObservers()).toEqual([]);
  expect(listMemoryMaintenanceJobs()).toEqual([]);
  expect(listMemoryPromotionPolicies()).toEqual([]);
  expect(listMemoryGovernancePolicies()).toEqual([]);
  expect(getMemoryPrefetchProvider()).toBeUndefined();
  expect(getMemoryLifecycleOrchestrator()).toBeUndefined();
}

function createMemoryStateSnapshot() {
  return snapshotMemoryPluginState();
}

function registerMemoryState(params: {
  promptSection?: string[];
  relativePath?: string;
  runtime?: ReturnType<typeof createMemoryRuntime>;
}) {
  if (params.promptSection) {
    registerMemoryPromptSection(() => params.promptSection ?? []);
  }
  if (params.relativePath) {
    const relativePath = params.relativePath;
    registerMemoryFlushPlanResolver(() => createMemoryFlushPlan(relativePath));
  }
  if (params.runtime) {
    registerMemoryRuntime(params.runtime);
  }
}

describe("memory plugin state", () => {
  afterEach(() => {
    clearMemoryPluginState();
  });

  it("returns empty defaults when no memory plugin state is registered", () => {
    expectClearedMemoryState();
  });

  it("supports a primary capability with supplements", async () => {
    const runtime = createMemoryRuntime();

    registerMemoryCapability("memory-core", {
      promptBuilder: () => ["primary"],
      flushPlanResolver: () => createMemoryFlushPlan("memory/capability.md"),
      runtime,
      prefetchProvider: {
        async prefetch() {
          return [{ path: "memory/prefetch/current.md", content: "prefetched" }];
        },
      },
    });
    registerMemoryPromptSupplement("memory-supplement", () => ["supplement"]);
    registerMemoryCorpusSupplement("memory-corpus", {
      async search() {
        return [
          {
            corpus: "notes",
            path: "memory/notes.md",
            score: 0.9,
            snippet: "remembered",
          },
        ];
      },
      async get() {
        return {
          corpus: "notes",
          path: "memory/notes.md",
          content: "remembered",
          fromLine: 1,
          lineCount: 1,
        };
      },
    });

    expect(getMemoryCapabilityRegistration()).toEqual({
      pluginId: "memory-core",
      capability: {
        promptBuilder: expect.any(Function),
        flushPlanResolver: expect.any(Function),
        runtime,
        prefetchProvider: expect.any(Object),
      },
    });
    expect(buildMemoryPromptSection({ availableTools: new Set() })).toEqual([
      "primary",
      "supplement",
    ]);
    expect(resolveMemoryFlushPlan({})?.relativePath).toBe("memory/capability.md");
    expect(getMemoryRuntime()).toBe(runtime);
    await expect(
      listMemoryCorpusSupplements()[0]?.supplement.get({
        lookup: "memory/notes.md",
      }),
    ).resolves.toEqual({
      corpus: "notes",
      path: "memory/notes.md",
      content: "remembered",
      fromLine: 1,
      lineCount: 1,
    });
    await expect(
      resolveMemoryPrefetchContextFiles({
        workspaceDir: "/tmp/workspace",
      }),
    ).resolves.toEqual([{ path: "memory/prefetch/current.md", content: "prefetched" }]);
  });

  it("routes prompt/init/prefetch calls through the registered lifecycle orchestrator", async () => {
    const initialize = vi.fn(async () => {});
    const queuePrefetch = vi.fn(async () => {});
    const prefetch = vi.fn(async () => [{ path: "memory/prefetch/current.md", content: "queued" }]);
    const capture = vi.fn(async () => []);
    const persist = vi.fn(async () => []);
    const promote = vi.fn(async () => ({
      generatedAt: "2026-04-19T00:00:00.000Z",
      workspaceDir: "/tmp/workspace",
      promotedCount: 1,
    }));
    const archive = vi.fn(async () => ({
      generatedAt: "2026-04-19T00:00:00.000Z",
      workspaceDir: "/tmp/workspace",
      archivePaths: ["memory/archive/2026/04-summary.md"],
    }));
    const maintain = vi.fn(async () => []);

    registerMemoryCapability("memory-core", {
      orchestrator: {
        initialize,
        buildSystemPrompt: ({ activeProjectId }) => [`project=${activeProjectId ?? "none"}`],
        prefetch,
        queuePrefetch,
        capture,
        persist,
        promote,
        archive,
        maintain,
      },
      promptBuilder: () => ["legacy"],
      prefetchProvider: {
        async prefetch() {
          return [{ path: "memory/prefetch/current.md", content: "legacy" }];
        },
      },
    });

    expect(
      buildMemoryPromptSection({
        availableTools: new Set(["memory_search"]),
        activeProjectId: "apollo",
      }),
    ).toEqual(["project=apollo"]);

    await initializeMemoryLifecycle({
      workspaceDir: "/tmp/workspace",
      sessionKey: "agent:main:telegram:direct:user-1",
      activeProjectId: "apollo",
      reason: "bootstrap",
    });
    await expect(
      resolveMemoryPrefetchContextFiles({
        workspaceDir: "/tmp/workspace",
        activeProjectId: "apollo",
      }),
    ).resolves.toEqual([{ path: "memory/prefetch/current.md", content: "queued" }]);
    await queueMemoryPrefetch({
      workspaceDir: "/tmp/workspace",
      activeProjectId: "apollo",
      reason: "session_start",
    });
    await captureMemoryLifecycleCandidates({
      workspaceDir: "/tmp/workspace",
      source: "turn",
      reason: "test",
    });
    await persistMemoryLifecycleCandidates({
      workspaceDir: "/tmp/workspace",
      candidates: [],
    });
    await promoteMemoryLifecycle({
      workspaceDir: "/tmp/workspace",
      limit: 5,
    });
    await archiveMemoryLifecycle({
      workspaceDir: "/tmp/workspace",
      retainDailyDays: 30,
    });
    await maintainMemoryLifecycle({
      workspaceDir: "/tmp/workspace",
      reason: "nightly",
      jobId: "archive",
    });

    expect(initialize).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceDir: "/tmp/workspace",
        activeProjectId: "apollo",
        reason: "bootstrap",
      }),
    );
    expect(prefetch).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceDir: "/tmp/workspace",
        activeProjectId: "apollo",
      }),
    );
    expect(queuePrefetch).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceDir: "/tmp/workspace",
        activeProjectId: "apollo",
        reason: "session_start",
      }),
    );
    expect(capture).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceDir: "/tmp/workspace",
        source: "turn",
      }),
    );
    expect(persist).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceDir: "/tmp/workspace",
        candidates: [],
      }),
    );
    expect(promote).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceDir: "/tmp/workspace",
        limit: 5,
      }),
    );
    expect(archive).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceDir: "/tmp/workspace",
        retainDailyDays: 30,
      }),
    );
    expect(maintain).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceDir: "/tmp/workspace",
        reason: "nightly",
        jobId: "archive",
      }),
    );
  });

  it("falls back to built-in lifecycle helpers when no orchestrator is registered", async () => {
    const workspaceDir = await fs.mkdtemp(path.join(os.tmpdir(), "memory-state-fallback-"));
    try {
      registerMemoryCaptureProvider("memory-core", {
        async capture() {
          return [
            {
              id: "capture-1",
              source: "turn",
              scope: { visibility: "shared" as const },
              memoryType: "daily_note" as const,
              durability: "durable" as const,
              sensitivity: "normal" as const,
              confidence: 0.9,
              text: "captured",
              createdAt: "2026-04-19T00:00:00.000Z",
              metadata: {
                relativePath: "memory/2026-04-19.md",
                title: "Captured",
              },
            },
          ];
        },
      });
      registerMemoryMaintenanceJob("memory-core", {
        id: "archive",
        async run() {
          return { changed: true, summary: "archived" };
        },
      });
      await fs.mkdir(path.join(workspaceDir, "memory"), { recursive: true });
      await fs.writeFile(
        path.join(workspaceDir, "memory", "2026-03-01.md"),
        "# Daily Memory\n\n- older note\n",
        "utf8",
      );

      await expect(
        captureMemoryLifecycleCandidates({ workspaceDir, source: "turn" }),
      ).resolves.toEqual([
        expect.objectContaining({
          id: "capture-1",
          text: "captured",
        }),
      ]);
      await expect(
        persistMemoryLifecycleCandidates({
          workspaceDir,
          candidates: [
            {
              id: "persist-1",
              source: "turn",
              scope: { visibility: "shared" as const },
              memoryType: "daily_note" as const,
              durability: "durable" as const,
              sensitivity: "normal" as const,
              confidence: 0.9,
              text: "persisted",
              createdAt: "2026-04-19T00:00:00.000Z",
              metadata: {
                relativePath: "memory/2026-04-19.md",
                title: "Persisted",
              },
            },
          ],
        }),
      ).resolves.toEqual([
        expect.objectContaining({
          persisted: expect.objectContaining({
            target: expect.objectContaining({
              relativePath: "memory/2026-04-19.md",
            }),
          }),
        }),
      ]);
      await expect(
        archiveMemoryLifecycle({
          workspaceDir,
          retainDailyDays: 7,
        }),
      ).resolves.toEqual(
        expect.objectContaining({
          workspaceDir,
        }),
      );
      await expect(
        maintainMemoryLifecycle({
          workspaceDir,
          reason: "nightly",
          jobId: "archive",
        }),
      ).resolves.toEqual([
        {
          pluginId: "memory-core",
          jobId: "archive",
          ok: true,
          result: { changed: true, summary: "archived" },
        },
      ]);
    } finally {
      await fs.rm(workspaceDir, { recursive: true, force: true });
    }
  });

  it("delegates prompt building to the registered memory plugin", () => {
    registerMemoryPromptSection(({ availableTools }) => {
      if (!availableTools.has("memory_search")) {
        return [];
      }
      return ["## Custom Memory", "Use custom memory tools.", ""];
    });

    expect(buildMemoryPromptSection({ availableTools: new Set(["memory_search"]) })).toEqual([
      "## Custom Memory",
      "Use custom memory tools.",
      "",
    ]);
  });

  it("passes citations mode through to the prompt builder", () => {
    registerMemoryPromptSection(({ citationsMode }) => [
      `citations: ${citationsMode ?? "default"}`,
    ]);

    expect(
      buildMemoryPromptSection({
        availableTools: new Set(),
        citationsMode: "off",
      }),
    ).toEqual(["citations: off"]);
  });

  it("uses the registered flush plan resolver", () => {
    registerMemoryFlushPlanResolver(() => ({
      softThresholdTokens: 1,
      forceFlushTranscriptBytes: 2,
      reserveTokensFloor: 3,
      prompt: "prompt",
      systemPrompt: "system",
      relativePath: "memory/test.md",
    }));

    expect(resolveMemoryFlushPlan({})?.relativePath).toBe("memory/test.md");
  });

  it("stores the registered memory runtime", async () => {
    const runtime = createMemoryRuntime();

    registerMemoryRuntime(runtime);

    expect(getMemoryRuntime()).toBe(runtime);
    await expect(
      getMemoryRuntime()?.getMemorySearchManager({
        cfg: {} as never,
        agentId: "main",
      }),
    ).resolves.toEqual({ manager: null, error: "missing" });
  });

  it("tracks lifecycle registries for future orchestrators", () => {
    const captureProvider = {
      async capture() {
        return [];
      },
    };
    const maintenanceJob = {
      id: "archive",
      async run() {
        return { changed: false };
      },
    };
    const persistObserver = {
      async observe() {},
    };
    const promotionPolicy = {
      evaluate() {
        return { allow: true, target: "memory" };
      },
    };
    const governancePolicy = {
      evaluate() {
        return { allow: true };
      },
    };

    registerMemoryCaptureProvider("memory-core", captureProvider);
    registerMemoryPersistObserver("memory-core", persistObserver);
    registerMemoryMaintenanceJob("memory-core", maintenanceJob);
    registerMemoryPromotionPolicy("memory-core", promotionPolicy);
    registerMemoryGovernancePolicy("memory-core", governancePolicy);

    expect(listMemoryCaptureProviders()).toEqual([
      { pluginId: "memory-core", provider: captureProvider },
    ]);
    expect(listMemoryPersistObservers()).toEqual([
      { pluginId: "memory-core", observer: persistObserver },
    ]);
    expect(listMemoryMaintenanceJobs()).toEqual([{ pluginId: "memory-core", job: maintenanceJob }]);
    expect(listMemoryPromotionPolicies()).toEqual([
      { pluginId: "memory-core", policy: promotionPolicy },
    ]);
    expect(listMemoryGovernancePolicies()).toEqual([
      { pluginId: "memory-core", policy: governancePolicy },
    ]);
  });

  it("restoreMemoryPluginState swaps both legacy and unified memory state", () => {
    const runtime = createMemoryRuntime();
    registerMemoryState({
      promptSection: ["first"],
      relativePath: "memory/first.md",
      runtime,
    });
    registerMemoryCapability("memory-core", {
      promptBuilder: () => ["primary"],
    });
    registerMemoryPromptSupplement("memory-supplement", () => ["supplement"]);
    const snapshot = createMemoryStateSnapshot();

    _resetMemoryPluginState();
    expectClearedMemoryState();

    restoreMemoryPluginState(snapshot);
    expect(buildMemoryPromptSection({ availableTools: new Set() })).toEqual([
      "primary",
      "supplement",
    ]);
    expect(resolveMemoryFlushPlan({})?.relativePath).toBe("memory/first.md");
    expect(getMemoryRuntime()).toBe(runtime);
    expect(getMemoryCapabilityRegistration()?.pluginId).toBe("memory-core");
  });

  it("clearMemoryPluginState resets both registries", () => {
    registerMemoryState({
      promptSection: ["stale section"],
      relativePath: "memory/stale.md",
      runtime: createMemoryRuntime(),
    });
    registerMemoryCapability("memory-core", {
      promptBuilder: () => ["primary"],
    });
    registerMemoryPromptSupplement("memory-supplement", () => ["supplement"]);

    clearMemoryPluginState();

    expectClearedMemoryState();
  });
});
