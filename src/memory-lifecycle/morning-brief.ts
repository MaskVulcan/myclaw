import fs from "node:fs";
import path from "node:path";
import { appendFileWithinRoot, writeFileWithinRoot } from "../infra/fs-safe.js";
import {
  collectUnifiedBriefingSources,
  type UnifiedBriefingActionItem,
  type UnifiedBriefingProject,
} from "./briefing-sources.js";

const SAFE_OPS_LEDGER_PATH = "memory/ledgers/safe-ops.jsonl";
const MORNING_BRIEF_LEDGER_ROOT = "memory/ledgers/morning-brief";
const MAX_BRIEF_ITEMS = 6;

export type MemoryMorningBriefEntryKind =
  | "digest-highlight"
  | "overdue-action-item"
  | "due-today-action-item"
  | "open-action-item"
  | "blocked-project"
  | "stale-project"
  | "active-project";

export type MemoryMorningBriefEntry = {
  kind: MemoryMorningBriefEntryKind;
  title: string;
  summary: string;
  sourcePath: string;
  owner: string | null;
  projectId: string | null;
  dueAt: string | null;
  status: string | null;
};

export type MemoryMorningBriefResult = {
  generatedAt: string;
  workspaceDir: string;
  briefPath: string;
  artifactPaths: string[];
  ledgerPaths: string[];
  summary: {
    digestHighlights: number;
    topPriorities: number;
    attentionItems: number;
    overdueActionItems: number;
    dueTodayActionItems: number;
    blockedProjects: number;
    staleProjects: number;
    activeProjects: number;
    memoryWriteHighlights: number;
  };
  digestHighlights: string[];
  memoryWriteHighlights: string[];
  topPriorities: MemoryMorningBriefEntry[];
  attentionItems: MemoryMorningBriefEntry[];
  todayReminders: MemoryMorningBriefEntry[];
  projectWatchlist: UnifiedBriefingProject[];
  recommendations: string[];
};

function dedupeEntries(entries: MemoryMorningBriefEntry[]): MemoryMorningBriefEntry[] {
  const seen = new Set<string>();
  const out: MemoryMorningBriefEntry[] = [];
  for (const entry of entries) {
    const key = `${entry.kind}:${entry.projectId ?? ""}:${entry.title}:${entry.sourcePath}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    out.push(entry);
  }
  return out;
}

function buildActionItemEntry(
  item: UnifiedBriefingActionItem,
  kind: MemoryMorningBriefEntryKind,
): MemoryMorningBriefEntry {
  return {
    kind,
    title: item.title,
    summary: item.summary,
    sourcePath: item.sourcePath,
    owner: item.owner,
    projectId: null,
    dueAt: item.dueAt,
    status: item.status,
  };
}

function buildProjectEntry(
  project: UnifiedBriefingProject,
  kind: MemoryMorningBriefEntryKind,
): MemoryMorningBriefEntry {
  return {
    kind,
    title: project.title,
    summary: project.summary ?? project.highlight,
    sourcePath: project.sourcePath,
    owner: null,
    projectId: project.projectId,
    dueAt: null,
    status: project.status,
  };
}

function renderSection(title: string, lines: string[]): string[] {
  if (lines.length === 0) {
    return [`## ${title}`, "", "- None", ""];
  }
  return [`## ${title}`, "", ...lines.map((line) => `- ${line}`), ""];
}

function renderEntry(entry: MemoryMorningBriefEntry): string {
  const labelByKind: Record<MemoryMorningBriefEntryKind, string> = {
    "digest-highlight": "Carryover",
    "overdue-action-item": "Overdue action",
    "due-today-action-item": "Due today",
    "open-action-item": "Open action",
    "blocked-project": "Blocked project",
    "stale-project": "Stale project",
    "active-project": "Active project",
  };
  const segments = [labelByKind[entry.kind], entry.title];
  if (entry.projectId) {
    segments.push(`project ${entry.projectId}`);
  }
  if (entry.owner) {
    segments.push(`owner ${entry.owner}`);
  }
  if (entry.status) {
    segments.push(entry.status);
  }
  if (entry.dueAt) {
    segments.push(`due ${entry.dueAt}`);
  }
  if (entry.summary && entry.summary !== entry.title) {
    segments.push(entry.summary);
  }
  return segments.join(" | ");
}

function buildDigestHighlightEntry(highlight: string, briefDate: string): MemoryMorningBriefEntry {
  return {
    kind: "digest-highlight",
    title: highlight,
    summary: highlight,
    sourcePath: `memory/digests/${briefDate}.md`,
    owner: null,
    projectId: null,
    dueAt: null,
    status: null,
  };
}

function renderProjectWatch(project: UnifiedBriefingProject): string {
  const segments = [project.title];
  if (project.status) {
    segments.push(project.status);
  }
  if (project.phase) {
    segments.push(project.phase);
  }
  if (project.summary) {
    segments.push(project.summary);
  }
  if (project.nextSteps[0]) {
    segments.push(`next ${project.nextSteps[0]}`);
  }
  if (project.blockers[0]) {
    segments.push(`blocker ${project.blockers[0]}`);
  }
  if (project.isStale) {
    segments.push("stale");
  }
  return segments.join(" | ");
}

function buildRecommendations(params: {
  overdueActionItems: UnifiedBriefingActionItem[];
  dueTodayActionItems: UnifiedBriefingActionItem[];
  blockedProjects: UnifiedBriefingProject[];
  staleProjects: UnifiedBriefingProject[];
  activeProjects: UnifiedBriefingProject[];
}): string[] {
  const recommendations: string[] = [];
  if (params.overdueActionItems.length > 0) {
    recommendations.push(
      `Clear ${String(params.overdueActionItems.length)} overdue action item(s) before starting new follow-up work.`,
    );
  }
  if (params.blockedProjects.length > 0) {
    recommendations.push(
      `Review blockers on ${params.blockedProjects
        .slice(0, 3)
        .map((project) => project.title)
        .join(", ")} and decide whether to unblock or re-scope today.`,
    );
  }
  if (params.dueTodayActionItems.length > 0) {
    recommendations.push(
      `Schedule time for ${String(params.dueTodayActionItems.length)} action item(s) due today so they do not roll into tomorrow.`,
    );
  }
  if (params.staleProjects.length > 0) {
    recommendations.push(
      `Refresh stale project state for ${params.staleProjects
        .slice(0, 3)
        .map((project) => project.title)
        .join(", ")} if those efforts are still active.`,
    );
  }
  if (recommendations.length === 0 && params.activeProjects.length > 0) {
    recommendations.push(
      `Use the first active project next step as today's focus: ${params.activeProjects[0]?.nextSteps[0] ?? params.activeProjects[0]?.title ?? "continue current work"}.`,
    );
  }
  if (recommendations.length === 0) {
    recommendations.push(
      "No urgent carryover found in memory; use the brief as a light status check.",
    );
  }
  return recommendations.slice(0, 4);
}

function readDigestArtifactHighlights(workspaceDir: string, briefDate: string): string[] {
  const artifactPath = path.join(
    workspaceDir,
    "memory",
    "artifacts",
    "digests",
    `${briefDate}.json`,
  );
  try {
    const value = JSON.parse(fs.readFileSync(artifactPath, "utf-8")) as unknown;
    if (
      !value ||
      typeof value !== "object" ||
      !Array.isArray((value as { highlights?: unknown[] }).highlights)
    ) {
      return [];
    }
    return (value as { highlights: unknown[] }).highlights
      .filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0)
      .map((entry) => entry.trim())
      .slice(0, MAX_BRIEF_ITEMS);
  } catch {
    return [];
  }
}

function renderMorningBriefMarkdown(params: {
  generatedAt: string;
  briefDate: string;
  result: MemoryMorningBriefResult;
}): string {
  const lines = [
    `# Morning Brief ${params.briefDate}`,
    "",
    `Generated at: ${params.generatedAt}`,
    "",
    "## Summary",
    `- Overnight carryover: ${String(params.result.summary.digestHighlights)}`,
    `- Top priorities: ${String(params.result.summary.topPriorities)}`,
    `- Needs attention: ${String(params.result.summary.attentionItems)}`,
    `- Due today: ${String(params.result.summary.dueTodayActionItems)}`,
    `- Blocked projects: ${String(params.result.summary.blockedProjects)}`,
    `- Active projects: ${String(params.result.summary.activeProjects)}`,
    `- Recent memory writes: ${String(params.result.summary.memoryWriteHighlights)}`,
    "",
    ...renderSection("Top Priorities", params.result.topPriorities.map(renderEntry)),
    ...renderSection("Overnight Carryover", params.result.digestHighlights),
    ...renderSection("Memory Evolution", params.result.memoryWriteHighlights),
    ...renderSection("Needs Attention", params.result.attentionItems.map(renderEntry)),
    ...renderSection("Today Reminders", params.result.todayReminders.map(renderEntry)),
    ...renderSection("Project Watchlist", params.result.projectWatchlist.map(renderProjectWatch)),
    ...renderSection("Recommendations", params.result.recommendations),
  ];
  return `${lines.join("\n")}\n`;
}

export async function generateUnifiedMorningBrief(params: {
  workspaceDir: string;
  nowMs?: number;
}): Promise<MemoryMorningBriefResult> {
  const nowMs = params.nowMs ?? Date.now();
  const generatedAt = new Date(nowMs).toISOString();
  const briefingSources = collectUnifiedBriefingSources({
    workspaceDir: params.workspaceDir,
    nowMs,
  });
  const briefDate = briefingSources.digestDate;
  const digestHighlights = readDigestArtifactHighlights(params.workspaceDir, briefDate);
  const resolvedDigestHighlights =
    digestHighlights.length > 0 ? digestHighlights : briefingSources.highlights;
  const overdueActionItems = briefingSources.actionItems.filter((item) => item.isOverdue);
  const dueTodayActionItems = briefingSources.actionItems.filter((item) => item.isDueToday);
  const openActionItems = briefingSources.actionItems.filter(
    (item) => item.isOpen && !item.isOverdue && !item.isDueToday,
  );
  const blockedProjects = briefingSources.projects.filter((project) => project.isBlocked);
  const staleProjects = briefingSources.projects.filter(
    (project) => project.isStale && !project.isBlocked,
  );
  const activeProjects = briefingSources.projects.filter((project) => project.isActive);
  const attentionItems = dedupeEntries([
    ...overdueActionItems.map((item) => buildActionItemEntry(item, "overdue-action-item")),
    ...blockedProjects.map((project) => buildProjectEntry(project, "blocked-project")),
    ...staleProjects.map((project) => buildProjectEntry(project, "stale-project")),
  ]).slice(0, MAX_BRIEF_ITEMS);
  const todayReminders = dedupeEntries([
    ...dueTodayActionItems.map((item) => buildActionItemEntry(item, "due-today-action-item")),
    ...openActionItems.map((item) => buildActionItemEntry(item, "open-action-item")),
    ...activeProjects.map((project) => buildProjectEntry(project, "active-project")),
  ]).slice(0, MAX_BRIEF_ITEMS);
  const topPriorities = dedupeEntries([
    ...overdueActionItems.map((item) => buildActionItemEntry(item, "overdue-action-item")),
    ...dueTodayActionItems.map((item) => buildActionItemEntry(item, "due-today-action-item")),
    ...blockedProjects.map((project) => buildProjectEntry(project, "blocked-project")),
    ...staleProjects.map((project) => buildProjectEntry(project, "stale-project")),
    ...activeProjects.map((project) => buildProjectEntry(project, "active-project")),
    ...resolvedDigestHighlights.map((highlight) => buildDigestHighlightEntry(highlight, briefDate)),
  ]).slice(0, MAX_BRIEF_ITEMS);
  const projectWatchlist = briefingSources.projects
    .filter((project) => project.isBlocked || project.isActive || project.isStale)
    .slice(0, MAX_BRIEF_ITEMS);

  const briefPath = `memory/briefs/${briefDate}.md`;
  const artifactPath = `memory/artifacts/morning-brief/${briefDate}.json`;
  const ledgerPath = `${MORNING_BRIEF_LEDGER_ROOT}/${briefDate}.jsonl`;
  const result: MemoryMorningBriefResult = {
    generatedAt,
    workspaceDir: params.workspaceDir,
    briefPath,
    artifactPaths: [artifactPath],
    ledgerPaths: [ledgerPath],
    summary: {
      digestHighlights: resolvedDigestHighlights.length,
      topPriorities: topPriorities.length,
      attentionItems: attentionItems.length,
      overdueActionItems: overdueActionItems.length,
      dueTodayActionItems: dueTodayActionItems.length,
      blockedProjects: blockedProjects.length,
      staleProjects: staleProjects.length,
      activeProjects: activeProjects.length,
      memoryWriteHighlights: briefingSources.memoryWriteHighlights.length,
    },
    digestHighlights: resolvedDigestHighlights,
    memoryWriteHighlights: briefingSources.memoryWriteHighlights,
    topPriorities,
    attentionItems,
    todayReminders,
    projectWatchlist,
    recommendations: buildRecommendations({
      overdueActionItems,
      dueTodayActionItems,
      blockedProjects,
      staleProjects,
      activeProjects,
    }),
  };

  await writeFileWithinRoot({
    rootDir: params.workspaceDir,
    relativePath: briefPath,
    data: renderMorningBriefMarkdown({
      generatedAt,
      briefDate,
      result,
    }),
    encoding: "utf-8",
  });
  await writeFileWithinRoot({
    rootDir: params.workspaceDir,
    relativePath: artifactPath,
    data: `${JSON.stringify(result, null, 2)}\n`,
    encoding: "utf-8",
  });
  await appendFileWithinRoot({
    rootDir: params.workspaceDir,
    relativePath: ledgerPath,
    data: `${JSON.stringify({
      type: "memory-morning-brief",
      createdAt: generatedAt,
      briefPath,
      artifactPath,
      summary: result.summary,
      priorityCount: result.topPriorities.length,
      attentionCount: result.attentionItems.length,
      recommendationCount: result.recommendations.length,
    })}\n`,
    encoding: "utf-8",
  });
  await appendFileWithinRoot({
    rootDir: params.workspaceDir,
    relativePath: SAFE_OPS_LEDGER_PATH,
    data: `${JSON.stringify({
      type: "memory-morning-brief",
      createdAt: generatedAt,
      briefPath,
      artifactPath,
      summary: result.summary,
      priorityCount: result.topPriorities.length,
      attentionCount: result.attentionItems.length,
      recommendationCount: result.recommendations.length,
    })}\n`,
    encoding: "utf-8",
  });

  return result;
}
