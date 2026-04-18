import fs from "node:fs";
import path from "node:path";
import { appendFileWithinRoot, writeFileWithinRoot } from "../infra/fs-safe.js";
import { CURATED_TARGETS } from "./policy-state.js";

const MS_PER_DAY = 86_400_000;
const SAFE_OPS_LEDGER_PATH = "memory/ledgers/safe-ops.jsonl";
const FRESHNESS_LEDGER_ROOT = "memory/ledgers/freshness";
const FRESHNESS_ARTIFACT_JSON_PATH = "memory/artifacts/freshness-report.json";
const FRESHNESS_ARTIFACT_MD_PATH = "memory/artifacts/freshness-report.md";

export type MemoryFreshnessState = "fresh" | "stale" | "missing";

export type MemoryFreshnessPlaneStatus = {
  id: string;
  label: string;
  state: MemoryFreshnessState;
  thresholdDays: number;
  sourceCount: number;
  latestModifiedAt: string | null;
  latestSourcePath: string | null;
  ageDays: number | null;
};

export type MemoryFreshnessJobStatus = {
  id: string;
  label: string;
  state: MemoryFreshnessState;
  thresholdDays: number;
  sourceCount: number;
  latestModifiedAt: string | null;
  latestSourcePath: string | null;
  ageDays: number | null;
};

export type MemoryFreshnessProjectStatus = {
  projectId: string;
  state: MemoryFreshnessState;
  thresholdDays: number;
  sourceCount: number;
  latestModifiedAt: string | null;
  latestSourcePath: string | null;
  ageDays: number | null;
};

export type MemoryFreshnessCounts = {
  fresh: number;
  stale: number;
  missing: number;
};

export type MemoryFreshnessReport = {
  generatedAt: string;
  workspaceDir: string;
  artifactPaths: string[];
  ledgerPaths: string[];
  summary: {
    planes: MemoryFreshnessCounts;
    jobs: MemoryFreshnessCounts;
    projects: MemoryFreshnessCounts;
  };
  planes: MemoryFreshnessPlaneStatus[];
  jobs: MemoryFreshnessJobStatus[];
  projects: MemoryFreshnessProjectStatus[];
};

type LatestSourceInfo = {
  count: number;
  latestMs: number | null;
  latestRelativePath: string | null;
};

function normalizeRelativePath(value: string): string {
  return value.replace(/\\/g, "/");
}

function isRegularFile(absolutePath: string): boolean {
  try {
    return fs.statSync(absolutePath).isFile();
  } catch {
    return false;
  }
}

function collectExactFiles(workspaceDir: string, relativePaths: string[]): LatestSourceInfo {
  const matches: Array<{ relativePath: string; mtimeMs: number }> = [];
  for (const relativePath of relativePaths) {
    const absolutePath = path.join(workspaceDir, relativePath);
    if (!isRegularFile(absolutePath)) {
      continue;
    }
    const stat = fs.statSync(absolutePath);
    matches.push({
      relativePath: normalizeRelativePath(relativePath),
      mtimeMs: stat.mtimeMs,
    });
  }
  return summarizeMatches(matches);
}

function listFilesRecursive(
  rootDir: string,
  relativeRoot: string,
  predicate?: (relativePath: string) => boolean,
): Array<{ relativePath: string; mtimeMs: number }> {
  if (!fs.existsSync(rootDir)) {
    return [];
  }
  const out: Array<{ relativePath: string; mtimeMs: number }> = [];
  for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
    const absolutePath = path.join(rootDir, entry.name);
    const relativePath = normalizeRelativePath(path.join(relativeRoot, entry.name));
    if (entry.isDirectory()) {
      out.push(...listFilesRecursive(absolutePath, relativePath, predicate));
      continue;
    }
    if (!entry.isFile()) {
      continue;
    }
    if (predicate && !predicate(relativePath)) {
      continue;
    }
    out.push({
      relativePath,
      mtimeMs: fs.statSync(absolutePath).mtimeMs,
    });
  }
  return out;
}

function summarizeMatches(
  matches: Array<{ relativePath: string; mtimeMs: number }>,
): LatestSourceInfo {
  if (matches.length === 0) {
    return {
      count: 0,
      latestMs: null,
      latestRelativePath: null,
    };
  }
  const latest = matches.reduce((best, candidate) =>
    candidate.mtimeMs > best.mtimeMs ? candidate : best,
  );
  return {
    count: matches.length,
    latestMs: latest.mtimeMs,
    latestRelativePath: latest.relativePath,
  };
}

function collectRecursiveFiles(
  workspaceDir: string,
  relativeRoot: string,
  predicate?: (relativePath: string) => boolean,
): LatestSourceInfo {
  return summarizeMatches(
    listFilesRecursive(path.join(workspaceDir, relativeRoot), relativeRoot, predicate),
  );
}

function toIso(value: number | null): string | null {
  return value === null ? null : new Date(value).toISOString();
}

function toAgeDays(nowMs: number, value: number | null): number | null {
  if (value === null) {
    return null;
  }
  return Number(((nowMs - value) / MS_PER_DAY).toFixed(2));
}

function resolveState(
  nowMs: number,
  latestMs: number | null,
  thresholdDays: number,
): MemoryFreshnessState {
  if (latestMs === null) {
    return "missing";
  }
  return nowMs - latestMs > thresholdDays * MS_PER_DAY ? "stale" : "fresh";
}

function buildStatus<T extends { id: string; label: string; thresholdDays: number }>(
  definition: T,
  latest: LatestSourceInfo,
  nowMs: number,
): {
  id: string;
  label: string;
  state: MemoryFreshnessState;
  thresholdDays: number;
  sourceCount: number;
  latestModifiedAt: string | null;
  latestSourcePath: string | null;
  ageDays: number | null;
} {
  return {
    id: definition.id,
    label: definition.label,
    state: resolveState(nowMs, latest.latestMs, definition.thresholdDays),
    thresholdDays: definition.thresholdDays,
    sourceCount: latest.count,
    latestModifiedAt: toIso(latest.latestMs),
    latestSourcePath: latest.latestRelativePath,
    ageDays: toAgeDays(nowMs, latest.latestMs),
  };
}

function countStates<T extends { state: MemoryFreshnessState }>(items: T[]): MemoryFreshnessCounts {
  return items.reduce<MemoryFreshnessCounts>(
    (counts, item) => {
      counts[item.state] += 1;
      return counts;
    },
    { fresh: 0, stale: 0, missing: 0 },
  );
}

function decodeProjectId(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

function listProjectIds(workspaceDir: string): string[] {
  const ids = new Set<string>();
  const projectsDir = path.join(workspaceDir, "memory", "projects");
  if (fs.existsSync(projectsDir)) {
    for (const entry of fs.readdirSync(projectsDir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        ids.add(decodeProjectId(entry.name));
      }
    }
  }
  const scopedProjectsDir = path.join(workspaceDir, "memory", "scopes", "projects");
  if (fs.existsSync(scopedProjectsDir)) {
    for (const entry of fs.readdirSync(scopedProjectsDir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith(".md")) {
        continue;
      }
      ids.add(decodeProjectId(entry.name.replace(/\.md$/iu, "")));
    }
  }
  return [...ids].toSorted((left, right) => left.localeCompare(right));
}

function collectProjectSources(workspaceDir: string, projectId: string): LatestSourceInfo {
  const segmentCandidates = new Set<string>([projectId]);
  const encoded = encodeURIComponent(projectId);
  if (encoded && encoded !== projectId) {
    segmentCandidates.add(encoded);
  }
  const matches: Array<{ relativePath: string; mtimeMs: number }> = [];
  for (const segment of segmentCandidates) {
    const scopedPath = path.join("memory", "scopes", "projects", `${segment}.md`);
    const scopedAbsolute = path.join(workspaceDir, scopedPath);
    if (isRegularFile(scopedAbsolute)) {
      matches.push({
        relativePath: normalizeRelativePath(scopedPath),
        mtimeMs: fs.statSync(scopedAbsolute).mtimeMs,
      });
    }
    const structuredRoot = path.join(workspaceDir, "memory", "projects", segment);
    matches.push(...listFilesRecursive(structuredRoot, path.join("memory", "projects", segment)));
  }
  return summarizeMatches(matches);
}

function renderAge(ageDays: number | null): string {
  return ageDays === null ? "n/a" : `${String(ageDays)}d`;
}

function renderFreshnessMarkdown(result: MemoryFreshnessReport): string {
  const lines = [
    "# Memory Freshness Report",
    "",
    `Generated at: ${result.generatedAt}`,
    `Workspace: ${result.workspaceDir}`,
    "",
    "## Summary",
    `- Planes: ${result.summary.planes.fresh} fresh, ${result.summary.planes.stale} stale, ${result.summary.planes.missing} missing`,
    `- Jobs: ${result.summary.jobs.fresh} fresh, ${result.summary.jobs.stale} stale, ${result.summary.jobs.missing} missing`,
    `- Projects: ${result.summary.projects.fresh} fresh, ${result.summary.projects.stale} stale, ${result.summary.projects.missing} missing`,
    "",
    "## Planes",
  ];

  for (const plane of result.planes) {
    lines.push(
      `- ${plane.state.toUpperCase()} ${plane.label} | last ${plane.latestModifiedAt ?? "n/a"} | age ${renderAge(plane.ageDays)} | threshold ${String(plane.thresholdDays)}d | files ${String(plane.sourceCount)}${plane.latestSourcePath ? ` | source ${plane.latestSourcePath}` : ""}`,
    );
  }

  lines.push("", "## Jobs");
  for (const job of result.jobs) {
    lines.push(
      `- ${job.state.toUpperCase()} ${job.label} | last ${job.latestModifiedAt ?? "n/a"} | age ${renderAge(job.ageDays)} | threshold ${String(job.thresholdDays)}d | files ${String(job.sourceCount)}${job.latestSourcePath ? ` | source ${job.latestSourcePath}` : ""}`,
    );
  }

  lines.push("", "## Projects");
  if (result.projects.length === 0) {
    lines.push("- No project memory planes were found.");
  } else {
    for (const project of result.projects) {
      lines.push(
        `- ${project.state.toUpperCase()} ${project.projectId} | last ${project.latestModifiedAt ?? "n/a"} | age ${renderAge(project.ageDays)} | threshold ${String(project.thresholdDays)}d | files ${String(project.sourceCount)}${project.latestSourcePath ? ` | source ${project.latestSourcePath}` : ""}`,
      );
    }
  }

  return `${lines.join("\n")}\n`;
}

export async function evaluateUnifiedMemoryFreshness(params: {
  workspaceDir: string;
  nowMs?: number;
}): Promise<MemoryFreshnessReport> {
  const nowMs = params.nowMs ?? Date.now();
  const generatedAt = new Date(nowMs).toISOString();
  const planeDefinitions = [
    {
      id: "curated-memory",
      label: "Curated memory planes",
      thresholdDays: 30,
      collect: () => collectExactFiles(params.workspaceDir, [...CURATED_TARGETS]),
    },
    {
      id: "shared-daily",
      label: "Daily narrative memory",
      thresholdDays: 2,
      collect: () =>
        collectRecursiveFiles(params.workspaceDir, "memory", (relativePath) =>
          /^memory\/\d{4}-\d{2}-\d{2}\.md$/u.test(relativePath),
        ),
    },
    {
      id: "scoped-memory",
      label: "Scoped working memory",
      thresholdDays: 14,
      collect: () => collectRecursiveFiles(params.workspaceDir, "memory/scopes"),
    },
    {
      id: "projects-structured",
      label: "Structured project memory",
      thresholdDays: 14,
      collect: () => collectRecursiveFiles(params.workspaceDir, "memory/projects"),
    },
    {
      id: "meetings",
      label: "Meeting memory",
      thresholdDays: 14,
      collect: () => collectRecursiveFiles(params.workspaceDir, "memory/meetings"),
    },
    {
      id: "ontology",
      label: "Ontology memory",
      thresholdDays: 14,
      collect: () => collectRecursiveFiles(params.workspaceDir, "memory/ontology"),
    },
    {
      id: "corpus",
      label: "Corpus memory",
      thresholdDays: 30,
      collect: () => collectRecursiveFiles(params.workspaceDir, "memory/corpus"),
    },
  ] as const;

  const jobDefinitions = [
    {
      id: "promotion-review",
      label: "Promotion review",
      thresholdDays: 7,
      collect: () => collectRecursiveFiles(params.workspaceDir, "memory/promotions"),
    },
    {
      id: "daily-digest",
      label: "Daily digest generation",
      thresholdDays: 2,
      collect: () => collectRecursiveFiles(params.workspaceDir, "memory/digests"),
    },
    {
      id: "morning-brief",
      label: "Morning brief generation",
      thresholdDays: 2,
      collect: () => collectRecursiveFiles(params.workspaceDir, "memory/briefs"),
    },
    {
      id: "archive-rollup",
      label: "Archive rollups",
      thresholdDays: 45,
      collect: () => collectRecursiveFiles(params.workspaceDir, "memory/archive"),
    },
    {
      id: "graph-rebuild",
      label: "Graph rebuild",
      thresholdDays: 7,
      collect: () => collectRecursiveFiles(params.workspaceDir, "memory/ledgers/graph-rebuild"),
    },
    {
      id: "policy-evaluation",
      label: "Policy evaluation",
      thresholdDays: 7,
      collect: () => collectRecursiveFiles(params.workspaceDir, "memory/steward/evaluations"),
    },
    {
      id: "policy-application",
      label: "Policy application",
      thresholdDays: 7,
      collect: () => collectRecursiveFiles(params.workspaceDir, "memory/ledgers/policy-applied"),
    },
    {
      id: "night-work-roi",
      label: "Night work ROI",
      thresholdDays: 2,
      collect: () => collectExactFiles(params.workspaceDir, ["memory/ledgers/night-roi.jsonl"]),
    },
  ] as const;

  const planes: MemoryFreshnessPlaneStatus[] = planeDefinitions.map((definition) =>
    buildStatus(definition, definition.collect(), nowMs),
  );
  const jobs: MemoryFreshnessJobStatus[] = jobDefinitions.map((definition) =>
    buildStatus(definition, definition.collect(), nowMs),
  );
  const projects: MemoryFreshnessProjectStatus[] = listProjectIds(params.workspaceDir).map(
    (projectId) => ({
      projectId,
      ...buildStatus(
        {
          id: projectId,
          label: projectId,
          thresholdDays: 14,
        },
        collectProjectSources(params.workspaceDir, projectId),
        nowMs,
      ),
    }),
  );

  const freshnessLedgerPath = `${FRESHNESS_LEDGER_ROOT}/${generatedAt.slice(0, 10)}.jsonl`;
  const result: MemoryFreshnessReport = {
    generatedAt,
    workspaceDir: params.workspaceDir,
    artifactPaths: [FRESHNESS_ARTIFACT_JSON_PATH, FRESHNESS_ARTIFACT_MD_PATH],
    ledgerPaths: [freshnessLedgerPath],
    summary: {
      planes: countStates(planes),
      jobs: countStates(jobs),
      projects: countStates(projects),
    },
    planes,
    jobs,
    projects,
  };

  await writeFileWithinRoot({
    rootDir: params.workspaceDir,
    relativePath: FRESHNESS_ARTIFACT_JSON_PATH,
    data: `${JSON.stringify(result, null, 2)}\n`,
    encoding: "utf-8",
  });
  await writeFileWithinRoot({
    rootDir: params.workspaceDir,
    relativePath: FRESHNESS_ARTIFACT_MD_PATH,
    data: renderFreshnessMarkdown(result),
    encoding: "utf-8",
  });
  await appendFileWithinRoot({
    rootDir: params.workspaceDir,
    relativePath: freshnessLedgerPath,
    data: `${JSON.stringify({
      type: "memory-freshness-heartbeat",
      createdAt: generatedAt,
      summary: result.summary,
      stalePlaneIds: planes.filter((plane) => plane.state === "stale").map((plane) => plane.id),
      staleJobIds: jobs.filter((job) => job.state === "stale").map((job) => job.id),
      staleProjects: projects
        .filter((project) => project.state === "stale")
        .map((project) => project.projectId),
      artifactPaths: result.artifactPaths,
    })}\n`,
    encoding: "utf-8",
  });
  await appendFileWithinRoot({
    rootDir: params.workspaceDir,
    relativePath: SAFE_OPS_LEDGER_PATH,
    data: `${JSON.stringify({
      type: "memory-freshness-heartbeat",
      createdAt: generatedAt,
      stalePlanes: result.summary.planes.stale,
      missingPlanes: result.summary.planes.missing,
      staleJobs: result.summary.jobs.stale,
      missingJobs: result.summary.jobs.missing,
      staleProjects: result.summary.projects.stale,
      artifactPaths: result.artifactPaths,
      freshnessLedgerPath,
    })}\n`,
    encoding: "utf-8",
  });

  return result;
}
