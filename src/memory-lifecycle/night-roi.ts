import fs from "node:fs";
import path from "node:path";
import { appendFileWithinRoot, writeFileWithinRoot } from "../infra/fs-safe.js";

const SAFE_OPS_LEDGER_PATH = "memory/ledgers/safe-ops.jsonl";
const WRITE_FEEDBACK_LEDGER_ROOT = "memory/ledgers/write-feedback";
const NIGHT_ROI_LEDGER_PATH = "memory/ledgers/night-roi.jsonl";
const NIGHT_ROI_ARTIFACT_ROOT = "memory/artifacts/night-roi";
const DEFAULT_LOOKBACK_DAYS = 14;

export type MemoryNightWorkRoiJobStats = {
  type: string;
  label: string;
  runCount: number;
  productiveRuns: number;
  neutralRuns: number;
  lastCreatedAt: string | null;
  productivityRatio: number;
};

export type MemoryNightWorkRoiResult = {
  generatedAt: string;
  workspaceDir: string;
  lookbackDays: number;
  lookbackStartAt: string;
  artifactPaths: string[];
  ledgerPaths: string[];
  totals: {
    runCount: number;
    productiveRuns: number;
    neutralRuns: number;
    productivityRatio: number;
  };
  jobStats: MemoryNightWorkRoiJobStats[];
  recommendations: string[];
};

type SafeOpsRecord = {
  type: string;
  createdAt: string | null;
  value: Record<string, unknown>;
};

const JOB_LABELS: Record<string, string> = {
  "memory-daily-digest": "Daily digest",
  "memory-morning-brief": "Morning brief",
  "memory-archive-rollup": "Archive rollup",
  "memory-graph-rebuild": "Graph rebuild",
  "memory-freshness-heartbeat": "Freshness heartbeat",
  "memory-evaluation-run": "Memory evaluation",
  "memory-policy-applied": "Policy application",
  "memory-curated-promotion": "Curated promotion",
  "memory-curated-consolidation": "Curated consolidation",
  "memory-write-feedback": "Memory writes",
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function normalizeCreatedAt(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) {
    return null;
  }
  const normalized = value.trim();
  return Number.isNaN(Date.parse(normalized)) ? null : normalized;
}

function readSafeOpsRecords(workspaceDir: string, cutoffMs: number): SafeOpsRecord[] {
  const safeOpsPath = path.join(workspaceDir, SAFE_OPS_LEDGER_PATH);
  if (!fs.existsSync(safeOpsPath)) {
    return [];
  }
  const out: SafeOpsRecord[] = [];
  const raw = fs.readFileSync(safeOpsPath, "utf-8");
  for (const line of raw.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (!trimmed) {
      continue;
    }
    try {
      const value = JSON.parse(trimmed) as unknown;
      if (!isRecord(value) || typeof value.type !== "string") {
        continue;
      }
      const createdAt = normalizeCreatedAt(value.createdAt);
      if (createdAt === null || Date.parse(createdAt) < cutoffMs) {
        continue;
      }
      out.push({
        type: value.type,
        createdAt,
        value,
      });
    } catch {}
  }
  return out;
}

function listJsonlFilesRecursive(rootDir: string): string[] {
  if (!fs.existsSync(rootDir)) {
    return [];
  }
  const out: string[] = [];
  for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
    const absolutePath = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listJsonlFilesRecursive(absolutePath));
      continue;
    }
    if (entry.isFile() && entry.name.toLowerCase().endsWith(".jsonl")) {
      out.push(absolutePath);
    }
  }
  return out.toSorted((left, right) => left.localeCompare(right));
}

function readWriteFeedbackRecords(workspaceDir: string, cutoffMs: number): SafeOpsRecord[] {
  const rootDir = path.join(workspaceDir, WRITE_FEEDBACK_LEDGER_ROOT);
  const out: SafeOpsRecord[] = [];
  for (const file of listJsonlFilesRecursive(rootDir)) {
    const raw = fs.readFileSync(file, "utf-8");
    for (const line of raw.split(/\r?\n/u)) {
      const trimmed = line.trim();
      if (!trimmed) {
        continue;
      }
      try {
        const value = JSON.parse(trimmed) as unknown;
        if (!isRecord(value) || value.type !== "memory-write-feedback") {
          continue;
        }
        const createdAt =
          normalizeCreatedAt(value.observedAt) ?? normalizeCreatedAt(value.createdAt);
        if (createdAt === null || Date.parse(createdAt) < cutoffMs) {
          continue;
        }
        out.push({
          type: "memory-write-feedback",
          createdAt,
          value,
        });
      } catch {}
    }
  }
  return out;
}

function asPositiveNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

function isProductiveRecord(record: SafeOpsRecord): boolean {
  switch (record.type) {
    case "memory-daily-digest":
      return asPositiveNumber(record.value.highlightCount) > 0;
    case "memory-morning-brief":
      return (
        asPositiveNumber(record.value.priorityCount) > 0 ||
        asPositiveNumber(record.value.attentionCount) > 0 ||
        asPositiveNumber(record.value.recommendationCount) > 0
      );
    case "memory-archive-rollup":
      return (
        asPositiveNumber(record.value.archivedDailyNotes) > 0 ||
        (Array.isArray(record.value.archivePaths) && record.value.archivePaths.length > 0)
      );
    case "memory-graph-rebuild": {
      const totals = isRecord(record.value.totals) ? record.value.totals : {};
      return asPositiveNumber(totals.entityCount) > 0 || asPositiveNumber(totals.relationCount) > 0;
    }
    case "memory-freshness-heartbeat":
      return (
        asPositiveNumber(record.value.stalePlanes) > 0 ||
        asPositiveNumber(record.value.missingPlanes) > 0 ||
        asPositiveNumber(record.value.staleJobs) > 0 ||
        asPositiveNumber(record.value.missingJobs) > 0 ||
        asPositiveNumber(record.value.staleProjects) > 0
      );
    case "memory-evaluation-run":
      return asPositiveNumber(record.value.recommendationCount) > 0;
    case "memory-policy-applied":
      return record.value.changed === true || asPositiveNumber(record.value.actionCount) > 0;
    case "memory-curated-promotion":
      return record.value.status === "promoted" || record.value.status === "pending_approval";
    case "memory-curated-consolidation":
      return (
        asPositiveNumber(record.value.entryCount) > 0 ||
        asPositiveNumber(record.value.stableFactCount) > 0
      );
    case "memory-write-feedback":
      return (
        typeof record.value.persistedPath === "string" ||
        typeof record.value.target === "string" ||
        typeof record.value.candidateId === "string"
      );
    default:
      return false;
  }
}

function buildRecommendations(jobStats: MemoryNightWorkRoiJobStats[]): string[] {
  const recommendations: string[] = [];
  for (const stats of jobStats) {
    if (stats.runCount < 2) {
      continue;
    }
    if (stats.productiveRuns === 0) {
      recommendations.push(
        `${stats.label} has produced no actionable output in the current window.`,
      );
      continue;
    }
    if (stats.productivityRatio < 0.4) {
      recommendations.push(
        `${stats.label} is low-yield (${Math.round(stats.productivityRatio * 100)}% productive); tighten its trigger or thresholds.`,
      );
    }
  }
  return recommendations;
}

function renderNightRoiMarkdown(result: MemoryNightWorkRoiResult): string {
  const lines = [
    `# Night Work ROI ${result.generatedAt.slice(0, 10)}`,
    "",
    `Generated at: ${result.generatedAt}`,
    `Lookback: ${result.lookbackDays} day(s) since ${result.lookbackStartAt}`,
    "",
    "## Totals",
    `- Runs: ${result.totals.runCount}`,
    `- Productive runs: ${result.totals.productiveRuns}`,
    `- Neutral runs: ${result.totals.neutralRuns}`,
    `- Productivity ratio: ${Math.round(result.totals.productivityRatio * 100)}%`,
    "",
    "## Job ROI",
    ...(result.jobStats.length > 0
      ? result.jobStats.map(
          (stats) =>
            `- ${stats.label}: ${stats.productiveRuns}/${stats.runCount} productive (${Math.round(stats.productivityRatio * 100)}%), last ${stats.lastCreatedAt ?? "n/a"}`,
        )
      : ["- No safe-ops records found in the current lookback window."]),
    "",
    "## Recommendations",
    ...(result.recommendations.length > 0
      ? result.recommendations.map((recommendation) => `- ${recommendation}`)
      : ["- No immediate governance adjustments suggested."]),
    "",
  ];
  return lines.join("\n");
}

export async function evaluateNightWorkRoi(params: {
  workspaceDir: string;
  lookbackDays?: number;
}): Promise<MemoryNightWorkRoiResult> {
  const generatedAt = new Date().toISOString();
  const lookbackDays =
    typeof params.lookbackDays === "number" &&
    Number.isFinite(params.lookbackDays) &&
    params.lookbackDays > 0
      ? Math.trunc(params.lookbackDays)
      : DEFAULT_LOOKBACK_DAYS;
  const cutoffMs = Date.now() - lookbackDays * 86_400_000;
  const lookbackStartAt = new Date(cutoffMs).toISOString();
  const records = [
    ...readSafeOpsRecords(params.workspaceDir, cutoffMs),
    ...readWriteFeedbackRecords(params.workspaceDir, cutoffMs),
  ];

  const statsByType = new Map<string, MemoryNightWorkRoiJobStats>();
  for (const record of records) {
    const existing = statsByType.get(record.type) ?? {
      type: record.type,
      label: JOB_LABELS[record.type] ?? record.type,
      runCount: 0,
      productiveRuns: 0,
      neutralRuns: 0,
      lastCreatedAt: null,
      productivityRatio: 0,
    };
    existing.runCount += 1;
    if (isProductiveRecord(record)) {
      existing.productiveRuns += 1;
    } else {
      existing.neutralRuns += 1;
    }
    if (
      !existing.lastCreatedAt ||
      (record.createdAt && record.createdAt > existing.lastCreatedAt)
    ) {
      existing.lastCreatedAt = record.createdAt;
    }
    statsByType.set(record.type, existing);
  }

  const jobStats = [...statsByType.values()]
    .map((stats) => ({
      ...stats,
      productivityRatio:
        stats.runCount > 0 ? Number((stats.productiveRuns / stats.runCount).toFixed(4)) : 0,
    }))
    .toSorted(
      (left, right) => right.runCount - left.runCount || left.type.localeCompare(right.type),
    );

  const totals = {
    runCount: jobStats.reduce((sum, stats) => sum + stats.runCount, 0),
    productiveRuns: jobStats.reduce((sum, stats) => sum + stats.productiveRuns, 0),
    neutralRuns: jobStats.reduce((sum, stats) => sum + stats.neutralRuns, 0),
    productivityRatio: 0,
  };
  totals.productivityRatio =
    totals.runCount > 0 ? Number((totals.productiveRuns / totals.runCount).toFixed(4)) : 0;

  const result: MemoryNightWorkRoiResult = {
    generatedAt,
    workspaceDir: params.workspaceDir,
    lookbackDays,
    lookbackStartAt,
    artifactPaths: [
      `${NIGHT_ROI_ARTIFACT_ROOT}/${generatedAt.slice(0, 10)}.json`,
      `${NIGHT_ROI_ARTIFACT_ROOT}/${generatedAt.slice(0, 10)}.md`,
    ],
    ledgerPaths: [NIGHT_ROI_LEDGER_PATH],
    totals,
    jobStats,
    recommendations: buildRecommendations(jobStats),
  };

  await writeFileWithinRoot({
    rootDir: params.workspaceDir,
    relativePath: result.artifactPaths[0],
    data: `${JSON.stringify(result, null, 2)}\n`,
    encoding: "utf-8",
  });
  await writeFileWithinRoot({
    rootDir: params.workspaceDir,
    relativePath: result.artifactPaths[1],
    data: renderNightRoiMarkdown(result),
    encoding: "utf-8",
  });

  const line = `${JSON.stringify({
    type: "memory-night-work-roi",
    createdAt: generatedAt,
    lookbackDays,
    lookbackStartAt,
    totals,
    recommendations: result.recommendations,
    jobStats: result.jobStats.map((stats) => ({
      type: stats.type,
      runCount: stats.runCount,
      productiveRuns: stats.productiveRuns,
      neutralRuns: stats.neutralRuns,
      productivityRatio: stats.productivityRatio,
    })),
    artifactPaths: result.artifactPaths,
  })}\n`;

  await appendFileWithinRoot({
    rootDir: params.workspaceDir,
    relativePath: NIGHT_ROI_LEDGER_PATH,
    data: line,
    encoding: "utf-8",
  });
  await appendFileWithinRoot({
    rootDir: params.workspaceDir,
    relativePath: SAFE_OPS_LEDGER_PATH,
    data: line,
    encoding: "utf-8",
  });

  return result;
}
