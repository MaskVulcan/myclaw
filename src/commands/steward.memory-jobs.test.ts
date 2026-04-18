import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearConfigCache, clearRuntimeConfigSnapshot } from "../config/config.js";
import {
  MEMORY_MAINTENANCE_JOB_ADJUST_MEMORY_POLICY,
  MEMORY_MAINTENANCE_JOB_ARCHIVE_ROLLUP,
  MEMORY_MAINTENANCE_JOB_DAILY_DIGEST,
  MEMORY_MAINTENANCE_JOB_EVALUATE_MEMORY,
  MEMORY_MAINTENANCE_JOB_FRESHNESS_HEARTBEAT,
  MEMORY_MAINTENANCE_JOB_GRAPH_REBUILD,
  MEMORY_MAINTENANCE_JOB_MORNING_BRIEF,
  MEMORY_MAINTENANCE_JOB_NIGHT_WORK_ROI,
} from "../memory-lifecycle/maintenance-job-ids.js";
import { clearMemoryPluginState, registerMemoryMaintenanceJob } from "../plugins/memory-state.js";
import { makeRuntime } from "./sessions.test-helpers.js";
import {
  stewardAdjustMemoryPolicyCommand,
  stewardArchiveMemoryCommand,
  stewardDigestCommand,
  stewardEvaluateMemoryCommand,
  stewardFreshnessCommand,
  stewardMorningBriefCommand,
  stewardRebuildGraphCommand,
  stewardNightRoiCommand,
} from "./steward.js";

describe("steward memory maintenance jobs", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-04-16T12:00:00Z"));
    clearRuntimeConfigSnapshot();
    clearConfigCache();
    clearMemoryPluginState();
  });

  afterEach(() => {
    vi.useRealTimers();
    clearRuntimeConfigSnapshot();
    clearConfigCache();
    clearMemoryPluginState();
  });

  it("prefers registered evaluate-memory maintenance jobs when available", async () => {
    const root = fs.mkdtempSync(
      path.join(fs.realpathSync("/tmp"), "openclaw-steward-evaluate-job-"),
    );
    const workspaceDir = path.join(root, "workspace");
    fs.mkdirSync(workspaceDir, { recursive: true });
    registerMemoryMaintenanceJob("test-plugin", {
      id: MEMORY_MAINTENANCE_JOB_EVALUATE_MEMORY,
      async run() {
        return {
          changed: true,
          metadata: {
            result: {
              generatedAt: "2026-04-16T12:00:00.000Z",
              workspaceDir,
              lookbackDays: 21,
              lookbackStartAt: "2026-03-26T12:00:00.000Z",
              snapshotPath: "memory/steward/evaluations/2026-04-16.json",
              ledgerPaths: [`${workspaceDir}/memory/ledgers/policy-adjustments/2026-04-16.jsonl`],
              totals: {
                searches: 3,
                gets: 2,
                disabledSearches: 0,
                unavailableSearches: 0,
                disabledGets: 0,
                emptyGets: 0,
                promotedCandidates: 1,
                pendingApprovalCandidates: 0,
                consolidationWrites: 1,
              },
              scopeStats: [],
              curatedTargets: [],
              recommendations: [],
            },
          },
        };
      },
    });

    const { runtime, logs } = makeRuntime();
    try {
      await stewardEvaluateMemoryCommand(
        {
          workspace: workspaceDir,
          lookbackDays: "21",
          apply: true,
          json: true,
        },
        runtime,
      );

      const payload = JSON.parse(logs[0] ?? "{}") as {
        snapshotPath?: string;
        lookbackDays?: number;
        totals?: { searches?: number };
      };
      expect(payload.snapshotPath).toBe("memory/steward/evaluations/2026-04-16.json");
      expect(payload.lookbackDays).toBe(21);
      expect(payload.totals?.searches).toBe(3);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("prefers registered adjust-memory-policy maintenance jobs when available", async () => {
    const root = fs.mkdtempSync(path.join(fs.realpathSync("/tmp"), "openclaw-steward-adjust-job-"));
    const workspaceDir = path.join(root, "workspace");
    fs.mkdirSync(workspaceDir, { recursive: true });
    registerMemoryMaintenanceJob("test-plugin", {
      id: MEMORY_MAINTENANCE_JOB_ADJUST_MEMORY_POLICY,
      async run() {
        return {
          changed: true,
          metadata: {
            result: {
              generatedAt: "2026-04-16T12:00:00.000Z",
              workspaceDir,
              policyPath: "memory/policies/current.json",
              sourceCreatedAt: "2026-04-16T11:00:00.000Z",
              recommendationCount: 2,
              changed: true,
              alreadyApplied: false,
              appliedActions: [
                {
                  recommendationId: "recall-empty-get-rate-high",
                  path: "recall.preferCitationBoundGets",
                  previousValue: false,
                  nextValue: true,
                  rationale: "prefer citation-bound gets",
                },
              ],
              skippedRecommendationIds: [],
              ledgerPaths: [`${workspaceDir}/memory/ledgers/policy-applied/2026-04-16.jsonl`],
              policy: {
                version: 1,
                updatedAt: "2026-04-16T12:00:00.000Z",
                promotion: {
                  defaultMinimumConfidence: 0.7,
                  nonSharedScopeMinimumConfidence: 0.82,
                  targetMinimumConfidence: {},
                  autoApplyCuratedTargets: {
                    "MEMORY.md": true,
                    "SOUL.md": true,
                    "AGENTS.md": true,
                    "TOOLS.md": true,
                  },
                },
                recall: {
                  preferCitationBoundGets: true,
                  preferProjectScopedSearch: false,
                },
                evolution: {
                  appliedRecommendationIds: ["recall-empty-get-rate-high"],
                  lastAdjustmentAppliedAt: "2026-04-16T12:00:00.000Z",
                  lastAdjustmentSource: "2026-04-16T11:00:00.000Z",
                },
              },
            },
          },
        };
      },
    });

    const { runtime, logs } = makeRuntime();
    try {
      await stewardAdjustMemoryPolicyCommand(
        {
          workspace: workspaceDir,
          apply: true,
          json: true,
        },
        runtime,
      );

      const payload = JSON.parse(logs[0] ?? "{}") as {
        policyPath?: string;
        changed?: boolean;
        appliedActions?: Array<{ recommendationId?: string }>;
      };
      expect(payload.policyPath).toBe("memory/policies/current.json");
      expect(payload.changed).toBe(true);
      expect(payload.appliedActions?.[0]?.recommendationId).toBe("recall-empty-get-rate-high");
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("prefers registered daily-digest maintenance jobs when available", async () => {
    const root = fs.mkdtempSync(path.join(fs.realpathSync("/tmp"), "openclaw-steward-digest-job-"));
    const workspaceDir = path.join(root, "workspace");
    fs.mkdirSync(workspaceDir, { recursive: true });
    registerMemoryMaintenanceJob("test-plugin", {
      id: MEMORY_MAINTENANCE_JOB_DAILY_DIGEST,
      async run() {
        return {
          changed: true,
          metadata: {
            result: {
              generatedAt: "2026-04-16T12:00:00.000Z",
              workspaceDir,
              digestPath: "memory/digests/2026-04-16.md",
              artifactPaths: ["memory/artifacts/digests/2026-04-16.json"],
              ledgerPaths: [`${workspaceDir}/memory/ledgers/digests/2026-04-16.jsonl`],
              sectionCounts: {
                narrativeHighlights: 2,
                learningHighlights: 1,
                meetingActionItems: 1,
                projectHighlights: 1,
                corpusHighlights: 0,
              },
              highlights: ["digest highlight"],
            },
          },
        };
      },
    });

    const { runtime, logs } = makeRuntime();
    try {
      await stewardDigestCommand(
        {
          workspace: workspaceDir,
          apply: true,
          json: true,
        },
        runtime,
      );

      const payload = JSON.parse(logs[0] ?? "{}") as {
        digestPath?: string;
        highlights?: string[];
      };
      expect(payload.digestPath).toBe("memory/digests/2026-04-16.md");
      expect(payload.highlights?.[0]).toBe("digest highlight");
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("prefers registered morning-brief maintenance jobs when available", async () => {
    const root = fs.mkdtempSync(
      path.join(fs.realpathSync("/tmp"), "openclaw-steward-morning-brief-job-"),
    );
    const workspaceDir = path.join(root, "workspace");
    fs.mkdirSync(workspaceDir, { recursive: true });
    registerMemoryMaintenanceJob("test-plugin", {
      id: MEMORY_MAINTENANCE_JOB_MORNING_BRIEF,
      async run() {
        return {
          changed: true,
          metadata: {
            result: {
              generatedAt: "2026-04-16T12:00:00.000Z",
              workspaceDir,
              briefPath: "memory/briefs/2026-04-16.md",
              artifactPaths: ["memory/artifacts/morning-brief/2026-04-16.json"],
              ledgerPaths: [`${workspaceDir}/memory/ledgers/morning-brief/2026-04-16.jsonl`],
              summary: {
                digestHighlights: 3,
                topPriorities: 2,
                attentionItems: 1,
                overdueActionItems: 1,
                dueTodayActionItems: 0,
                blockedProjects: 1,
                staleProjects: 0,
                activeProjects: 1,
              },
              digestHighlights: ["overnight highlight"],
              topPriorities: [{ kind: "blocked-project", title: "Apollo" }],
              attentionItems: [{ kind: "blocked-project", title: "Apollo" }],
              todayReminders: [],
              projectWatchlist: [],
              recommendations: ["Unblock Apollo today."],
            },
          },
        };
      },
    });

    const { runtime, logs } = makeRuntime();
    try {
      await stewardMorningBriefCommand(
        {
          workspace: workspaceDir,
          apply: true,
          json: true,
        },
        runtime,
      );

      const payload = JSON.parse(logs[0] ?? "{}") as {
        briefPath?: string;
        summary?: { topPriorities?: number };
        recommendations?: string[];
      };
      expect(payload.briefPath).toBe("memory/briefs/2026-04-16.md");
      expect(payload.summary?.topPriorities).toBe(2);
      expect(payload.recommendations?.[0]).toBe("Unblock Apollo today.");
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("prefers registered archive-rollup maintenance jobs when available", async () => {
    const root = fs.mkdtempSync(
      path.join(fs.realpathSync("/tmp"), "openclaw-steward-archive-job-"),
    );
    const workspaceDir = path.join(root, "workspace");
    fs.mkdirSync(workspaceDir, { recursive: true });
    registerMemoryMaintenanceJob("test-plugin", {
      id: MEMORY_MAINTENANCE_JOB_ARCHIVE_ROLLUP,
      async run() {
        return {
          changed: true,
          metadata: {
            result: {
              generatedAt: "2026-04-16T12:00:00.000Z",
              workspaceDir,
              retainDailyDays: 30,
              archivedDailyNotes: 6,
              archivePaths: [
                "memory/archive/2026/02-summary.md",
                "memory/archive/2026/2026-summary.md",
              ],
              artifactPaths: ["memory/artifacts/archive-rollups/2026-04-16.json"],
              ledgerPaths: [`${workspaceDir}/memory/ledgers/archive-rollups/2026-04-16.jsonl`],
              monthlyRollups: [],
              yearlyRollups: [],
            },
          },
        };
      },
    });

    const { runtime, logs } = makeRuntime();
    try {
      await stewardArchiveMemoryCommand(
        {
          workspace: workspaceDir,
          apply: true,
          json: true,
        },
        runtime,
      );

      const payload = JSON.parse(logs[0] ?? "{}") as {
        archivedDailyNotes?: number;
        archivePaths?: string[];
        artifactPaths?: string[];
      };
      expect(payload.archivedDailyNotes).toBe(6);
      expect(payload.archivePaths?.[0]).toBe("memory/archive/2026/02-summary.md");
      expect(payload.artifactPaths?.[0]).toBe("memory/artifacts/archive-rollups/2026-04-16.json");
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("prefers registered graph-rebuild maintenance jobs when available", async () => {
    const root = fs.mkdtempSync(path.join(fs.realpathSync("/tmp"), "openclaw-steward-graph-job-"));
    const workspaceDir = path.join(root, "workspace");
    fs.mkdirSync(workspaceDir, { recursive: true });
    registerMemoryMaintenanceJob("test-plugin", {
      id: MEMORY_MAINTENANCE_JOB_GRAPH_REBUILD,
      async run() {
        return {
          changed: true,
          metadata: {
            result: {
              generatedAt: "2026-04-16T12:00:00.000Z",
              workspaceDir,
              schemaPath: "memory/ontology/schema.yaml",
              materializedPath: "memory/ontology/materialized.jsonl",
              snapshotPath: "memory/ontology/snapshots/2026-04-16.json",
              artifactPaths: [
                "memory/artifacts/graph-rebuild/2026-04-16.json",
                "memory/artifacts/graph-rebuild/2026-04-16.md",
              ],
              ledgerPaths: [`${workspaceDir}/memory/ledgers/graph-rebuild/2026-04-16.jsonl`],
              totals: {
                entityCount: 5,
                relationCount: 3,
                recordCount: 8,
              },
              entityKinds: [],
              relationKinds: [],
              sourceTypes: [],
            },
          },
        };
      },
    });

    const { runtime, logs } = makeRuntime();
    try {
      await stewardRebuildGraphCommand(
        {
          workspace: workspaceDir,
          apply: true,
          json: true,
        },
        runtime,
      );

      const payload = JSON.parse(logs[0] ?? "{}") as {
        materializedPath?: string;
        totals?: { entityCount?: number; relationCount?: number };
      };
      expect(payload.materializedPath).toBe("memory/ontology/materialized.jsonl");
      expect(payload.totals?.entityCount).toBe(5);
      expect(payload.totals?.relationCount).toBe(3);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("prefers registered freshness-heartbeat maintenance jobs when available", async () => {
    const root = fs.mkdtempSync(
      path.join(fs.realpathSync("/tmp"), "openclaw-steward-freshness-job-"),
    );
    const workspaceDir = path.join(root, "workspace");
    fs.mkdirSync(workspaceDir, { recursive: true });
    registerMemoryMaintenanceJob("test-plugin", {
      id: MEMORY_MAINTENANCE_JOB_FRESHNESS_HEARTBEAT,
      async run() {
        return {
          changed: true,
          metadata: {
            result: {
              generatedAt: "2026-04-16T12:00:00.000Z",
              workspaceDir,
              artifactPaths: [
                "memory/artifacts/freshness-report.json",
                "memory/artifacts/freshness-report.md",
              ],
              ledgerPaths: [`${workspaceDir}/memory/ledgers/freshness/2026-04-16.jsonl`],
              summary: {
                planes: { fresh: 2, stale: 1, missing: 0 },
                jobs: { fresh: 1, stale: 2, missing: 0 },
                projects: { fresh: 1, stale: 1, missing: 0 },
              },
              planes: [],
              jobs: [],
              projects: [],
            },
          },
        };
      },
    });

    const { runtime, logs } = makeRuntime();
    try {
      await stewardFreshnessCommand(
        {
          workspace: workspaceDir,
          apply: true,
          json: true,
        },
        runtime,
      );

      const payload = JSON.parse(logs[0] ?? "{}") as {
        artifactPaths?: string[];
        summary?: { planes?: { stale?: number }; jobs?: { stale?: number } };
      };
      expect(payload.artifactPaths).toContain("memory/artifacts/freshness-report.json");
      expect(payload.summary?.planes?.stale).toBe(1);
      expect(payload.summary?.jobs?.stale).toBe(2);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("prefers registered night-work-roi maintenance jobs when available", async () => {
    const root = fs.mkdtempSync(path.join(fs.realpathSync("/tmp"), "openclaw-steward-night-roi-"));
    const workspaceDir = path.join(root, "workspace");
    fs.mkdirSync(workspaceDir, { recursive: true });
    registerMemoryMaintenanceJob("test-plugin", {
      id: MEMORY_MAINTENANCE_JOB_NIGHT_WORK_ROI,
      async run() {
        return {
          changed: true,
          metadata: {
            result: {
              generatedAt: "2026-04-16T12:00:00.000Z",
              workspaceDir,
              lookbackDays: 14,
              lookbackStartAt: "2026-04-02T12:00:00.000Z",
              artifactPaths: [
                "memory/artifacts/night-roi/2026-04-16.json",
                "memory/artifacts/night-roi/2026-04-16.md",
              ],
              ledgerPaths: [`${workspaceDir}/memory/ledgers/night-roi.jsonl`],
              totals: {
                runCount: 6,
                productiveRuns: 4,
                neutralRuns: 2,
                productivityRatio: 0.6667,
              },
              jobStats: [],
              recommendations: [],
            },
          },
        };
      },
    });

    const { runtime, logs } = makeRuntime();
    try {
      await stewardNightRoiCommand(
        {
          workspace: workspaceDir,
          lookbackDays: "14",
          apply: true,
          json: true,
        },
        runtime,
      );

      const payload = JSON.parse(logs[0] ?? "{}") as {
        totals?: { productiveRuns?: number };
        artifactPaths?: string[];
      };
      expect(payload.totals?.productiveRuns).toBe(4);
      expect(payload.artifactPaths?.[0]).toBe("memory/artifacts/night-roi/2026-04-16.json");
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
