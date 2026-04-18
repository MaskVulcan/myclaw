import { beforeEach, describe, expect, it, vi } from "vitest";
import type { OpenClawConfig } from "../config/config.js";

const captureCronRunToMemoryMock = vi.hoisted(() =>
  vi.fn(async () => ({
    captured: true,
    candidateCount: 1,
    targetPaths: ["memory/2026-04-18.md"],
    errorCandidateCount: 0,
  })),
);
const appendCronRunLogMock = vi.hoisted(() => vi.fn(async () => undefined));
const resolveCronRunLogPathMock = vi.hoisted(() => vi.fn(() => "/tmp/cron/runs/job-1.jsonl"));
const resolveCronRunLogPruneOptionsMock = vi.hoisted(() =>
  vi.fn(() => ({ maxBytes: 1000, keepLines: 100 })),
);
const getJobMock = vi.hoisted(() => vi.fn());
const loadConfigMock = vi.hoisted(() => vi.fn());
const cronServiceState = vi.hoisted(() => ({
  deps: undefined as Record<string, unknown> | undefined,
}));

vi.mock("../memory-lifecycle/cron-capture.js", () => ({
  captureCronRunToMemory: captureCronRunToMemoryMock,
}));

vi.mock("../cron/run-log.js", () => ({
  appendCronRunLog: appendCronRunLogMock,
  resolveCronRunLogPath: resolveCronRunLogPathMock,
  resolveCronRunLogPruneOptions: resolveCronRunLogPruneOptionsMock,
}));

vi.mock("../config/config.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../config/config.js")>();
  return {
    ...actual,
    loadConfig: loadConfigMock,
  };
});

vi.mock("../cron/service.js", () => ({
  CronService: class {
    constructor(deps: Record<string, unknown>) {
      cronServiceState.deps = deps;
    }

    getJob(id: string) {
      return getJobMock(id);
    }
  },
}));

describe("buildGatewayCronService memory capture", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    cronServiceState.deps = undefined;
  });

  it("captures finished cron runs into memory when a summary is present", async () => {
    const cfg = {
      agents: {
        defaults: {
          workspace: "/tmp/ws",
        },
      },
      cron: {},
    } satisfies OpenClawConfig;
    loadConfigMock.mockReturnValue(cfg);
    getJobMock.mockReturnValue({
      id: "job-1",
      name: "Nightly Digest",
      agentId: "main",
      payload: {
        kind: "systemEvent",
        text: "run digest",
      },
      delivery: {
        mode: "none",
      },
    });

    const { buildGatewayCronService } = await import("./server-cron.js");
    buildGatewayCronService({
      cfg,
      deps: {} as never,
      broadcast: () => undefined,
    });

    const onEvent = cronServiceState.deps?.onEvent as
      | ((evt: Record<string, unknown>) => void)
      | undefined;
    expect(typeof onEvent).toBe("function");

    onEvent?.({
      jobId: "job-1",
      action: "finished",
      status: "ok",
      summary: "Generated digest with 6 highlights.",
      sessionKey: "agent:main:main",
      runAtMs: Date.parse("2026-04-18T05:00:00.000Z"),
      nextRunAtMs: Date.parse("2026-04-19T05:00:00.000Z"),
      durationMs: 3200,
      deliveryStatus: "not-requested",
    });

    await Promise.resolve();

    expect(captureCronRunToMemoryMock).toHaveBeenCalledWith({
      cfg,
      workspaceDir: "/tmp/ws",
      agentId: "main",
      sessionKey: "agent:main:main",
      sourceRef: `job-1:${String(Date.parse("2026-04-18T05:00:00.000Z"))}`,
      jobId: "job-1",
      jobName: "Nightly Digest",
      status: "ok",
      summary: "Generated digest with 6 highlights.",
      error: undefined,
      deliveryStatus: "not-requested",
      durationMs: 3200,
      nextRunAtMs: Date.parse("2026-04-19T05:00:00.000Z"),
      model: undefined,
      provider: undefined,
      metadata: {
        runAtMs: Date.parse("2026-04-18T05:00:00.000Z"),
        sessionId: undefined,
        delivered: undefined,
        deliveryError: undefined,
      },
    });
  });
});
