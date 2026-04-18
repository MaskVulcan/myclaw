import fs from "node:fs";
import path from "node:path";
import { listMeetingActionLogRelativePathsSync } from "./meetings.js";

const MAX_HIGHLIGHTS_PER_SECTION = 6;
const MAX_HIGHLIGHT_LENGTH = 220;
const MS_PER_DAY = 86_400_000;
const PROJECT_STALE_THRESHOLD_DAYS = 14;
const CLOSED_ACTION_STATUSES = new Set([
  "done",
  "completed",
  "closed",
  "resolved",
  "cancelled",
  "canceled",
]);
const CLOSED_PROJECT_STATUSES = new Set(["done", "completed", "closed", "shipped", "cancelled"]);
const ACTIVE_PROJECT_STATUSES = new Set(["active", "in-progress", "in_progress", "ongoing"]);

export type UnifiedBriefingActionItem = {
  title: string;
  summary: string;
  owner: string | null;
  status: string | null;
  dueAt: string | null;
  dueDate: string | null;
  sourcePath: string;
  isOpen: boolean;
  isOverdue: boolean;
  isDueToday: boolean;
};

export type UnifiedBriefingProject = {
  projectId: string;
  title: string;
  summary: string | null;
  status: string | null;
  phase: string | null;
  blockers: string[];
  nextSteps: string[];
  updatedAt: string | null;
  sourcePath: string;
  isBlocked: boolean;
  isActive: boolean;
  isStale: boolean;
  highlight: string;
};

export type UnifiedBriefingSources = {
  digestDate: string;
  highlights: string[];
  narrativeHighlights: string[];
  learningHighlights: string[];
  meetingHighlights: string[];
  projectHighlights: string[];
  corpusHighlights: string[];
  memoryWriteHighlights: string[];
  actionItems: UnifiedBriefingActionItem[];
  projects: UnifiedBriefingProject[];
};

type JsonLineRecord = {
  lineNumber: number;
  value: unknown;
};

function truncateText(value: string, maxLength = MAX_HIGHLIGHT_LENGTH): string {
  const normalized = value.replace(/\s+/g, " ").trim();
  if (normalized.length <= maxLength) {
    return normalized;
  }
  return `${normalized.slice(0, Math.max(1, maxLength - 1)).trimEnd()}...`;
}

function dedupePreserveOrder(values: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    const normalized = truncateText(value);
    if (!normalized || seen.has(normalized)) {
      continue;
    }
    seen.add(normalized);
    out.push(normalized);
  }
  return out;
}

function readTextIfExists(filePath: string): string | null {
  try {
    return fs.readFileSync(filePath, "utf-8");
  } catch {
    return null;
  }
}

function readJsonIfExists(filePath: string): unknown | null {
  const raw = readTextIfExists(filePath);
  if (!raw) {
    return null;
  }
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

function readJsonLinesIfExists(filePath: string): JsonLineRecord[] {
  const raw = readTextIfExists(filePath);
  if (!raw) {
    return [];
  }
  const out: JsonLineRecord[] = [];
  for (const [index, line] of raw.split(/\r?\n/u).entries()) {
    const trimmed = line.trim();
    if (!trimmed) {
      continue;
    }
    try {
      out.push({
        lineNumber: index + 1,
        value: JSON.parse(trimmed) as unknown,
      });
    } catch {
      continue;
    }
  }
  return out;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function pickString(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function extractMarkdownHighlights(
  text: string | null,
  maxItems = MAX_HIGHLIGHTS_PER_SECTION,
): string[] {
  if (!text) {
    return [];
  }
  const highlights = text
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean)
    .filter((line) => !/^#{1,6}\s/u.test(line))
    .filter((line) => !line.startsWith("```"))
    .map((line) => line.replace(/^[-*+]\s+/u, "").replace(/^\d+\.\s+/u, ""))
    .filter((line) => line.length >= 8);
  return dedupePreserveOrder(highlights).slice(0, maxItems);
}

function flattenValue(value: unknown): string[] {
  if (typeof value === "string") {
    return [value];
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return [String(value)];
  }
  if (Array.isArray(value)) {
    return value.flatMap((entry) => flattenValue(entry)).slice(0, 8);
  }
  if (!isRecord(value)) {
    return [];
  }
  const preferredKeys = [
    "summary",
    "title",
    "task",
    "action",
    "description",
    "text",
    "decision",
    "decisions",
    "status",
    "phase",
    "blockers",
    "nextStep",
    "nextSteps",
    "name",
    "path",
  ];
  const orderedValues = [
    ...preferredKeys.flatMap((key) => flattenValue(value[key])),
    ...Object.values(value).flatMap((entry) => flattenValue(entry)),
  ];
  return dedupePreserveOrder(orderedValues).slice(0, 12);
}

function summarizeProjectState(projectId: string, value: unknown): string | null {
  if (!isRecord(value)) {
    return null;
  }
  const segments = [
    pickString(value.title) ?? pickString(value.name) ?? projectId,
    pickString(value.status),
    pickString(value.phase),
    flattenValue(value.blockers).slice(0, 1)[0] ?? null,
    flattenValue(value.nextStep ?? value.nextSteps).slice(0, 1)[0] ?? null,
    flattenValue(value.summary).slice(0, 1)[0] ?? null,
  ].filter((segment): segment is string => Boolean(segment));
  if (segments.length === 0) {
    return null;
  }
  return segments.join(" | ");
}

function summarizeProjectEvent(projectId: string, value: unknown): string | null {
  if (!isRecord(value)) {
    return null;
  }
  const title = pickString(value.title) ?? pickString(value.name) ?? projectId;
  const flattened = flattenValue(value);
  const detail = flattened.find((entry) => entry !== projectId && entry !== title) ?? null;
  const segments = [title, pickString(value.status), detail].filter((segment): segment is string =>
    Boolean(segment),
  );
  if (segments.length === 0) {
    return null;
  }
  return segments.join(" | ");
}

function extractCorpusHighlights(workspaceDir: string): string[] {
  const corpusDir = path.join(workspaceDir, "memory", "corpus");
  if (!fs.existsSync(corpusDir)) {
    return [];
  }
  const summaries: string[] = [];
  for (const entry of fs.readdirSync(corpusDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) {
      continue;
    }
    const manifestPath = path.join(corpusDir, entry.name, "manifest.jsonl");
    const manifestRecords = readJsonLinesIfExists(manifestPath);
    for (const record of manifestRecords.slice(0, MAX_HIGHLIGHTS_PER_SECTION)) {
      const parts = flattenValue(record.value).slice(0, 3);
      if (parts.length > 0) {
        summaries.push(`${entry.name}: ${parts.join(" | ")}`);
      }
    }
  }
  return dedupePreserveOrder(summaries).slice(0, MAX_HIGHLIGHTS_PER_SECTION);
}

function extractLearningHighlights(workspaceDir: string): string[] {
  const files = [
    ".learnings/LEARNINGS.md",
    ".learnings/ERRORS.md",
    ".learnings/FEATURE_REQUESTS.md",
  ];
  return dedupePreserveOrder(
    files.flatMap((relativePath) =>
      extractMarkdownHighlights(readTextIfExists(path.join(workspaceDir, relativePath)), 3),
    ),
  ).slice(0, MAX_HIGHLIGHTS_PER_SECTION);
}

function listFilesRecursive(
  rootDir: string,
  predicate: (absolutePath: string) => boolean,
): string[] {
  if (!fs.existsSync(rootDir)) {
    return [];
  }
  const out: string[] = [];
  for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
    const absolutePath = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listFilesRecursive(absolutePath, predicate));
      continue;
    }
    if (entry.isFile() && predicate(absolutePath)) {
      out.push(absolutePath);
    }
  }
  return out;
}

function extractCuratedTopicHighlights(workspaceDir: string): string[] {
  const topicsDir = path.join(workspaceDir, "memory", "topics");
  const files = listFilesRecursive(topicsDir, (absolutePath) =>
    absolutePath.toLowerCase().endsWith(".md"),
  )
    .map((absolutePath) => ({
      absolutePath,
      mtimeMs: fs.statSync(absolutePath).mtimeMs,
    }))
    .toSorted((left, right) => right.mtimeMs - left.mtimeMs)
    .slice(0, 3);
  return dedupePreserveOrder(
    files.flatMap((file) => extractMarkdownHighlights(readTextIfExists(file.absolutePath), 2)),
  ).slice(0, MAX_HIGHLIGHTS_PER_SECTION);
}

function normalizeDateStamp(value: string | null): string | null {
  if (!value) {
    return null;
  }
  const trimmed = value.trim();
  const match = trimmed.match(/^(\d{4}-\d{2}-\d{2})/u);
  if (match) {
    return match[1];
  }
  const parsed = Date.parse(trimmed);
  return Number.isNaN(parsed) ? null : new Date(parsed).toISOString().slice(0, 10);
}

function normalizeIsoDate(value: unknown): string | null {
  const raw = pickString(value);
  if (!raw) {
    return null;
  }
  const parsed = Date.parse(raw);
  return Number.isNaN(parsed) ? null : new Date(parsed).toISOString();
}

function describeScope(value: Record<string, unknown>): string | null {
  const projectId = pickString(value.projectId);
  if (projectId) {
    return `project ${projectId}`;
  }
  const sessionKey = pickString(value.sessionKey);
  if (sessionKey) {
    return `session ${sessionKey}`;
  }
  return pickString(value.visibility);
}

function describeWriteOperation(value: Record<string, unknown>): string | null {
  const action = pickString(value.action);
  const memoryType = pickString(value.memoryType);
  const segments = [action, memoryType].filter((segment): segment is string => Boolean(segment));
  return segments.length > 0 ? segments.join(" ") : null;
}

function extractMemoryWriteHighlights(params: {
  workspaceDir: string;
  digestDate: string;
}): string[] {
  const ledgerRoot = path.join(params.workspaceDir, "memory", "ledgers", "write-feedback");
  const rows: Array<{ observedAt: string; summary: string }> = [];
  for (const absolutePath of listFilesRecursive(ledgerRoot, (candidatePath) =>
    candidatePath.toLowerCase().endsWith(".jsonl"),
  )) {
    for (const record of readJsonLinesIfExists(absolutePath)) {
      if (!isRecord(record.value)) {
        continue;
      }
      const observedAt =
        normalizeIsoDate(record.value.observedAt) ?? normalizeIsoDate(record.value.createdAt);
      if (!observedAt || observedAt.slice(0, 10) !== params.digestDate) {
        continue;
      }
      const title =
        pickString(record.value.title) ??
        pickString(record.value.persistedPath) ??
        pickString(record.value.target);
      if (!title) {
        continue;
      }
      const scope = describeScope(record.value);
      const operation = describeWriteOperation(record.value);
      const source = pickString(record.value.source);
      const segments = [title, operation, scope, source ? `source ${source}` : null].filter(
        (segment): segment is string => Boolean(segment),
      );
      rows.push({
        observedAt,
        summary: truncateText(segments.join(" | ")),
      });
    }
  }
  return dedupePreserveOrder(
    rows
      .toSorted((left, right) => right.observedAt.localeCompare(left.observedAt))
      .map((row) => row.summary),
  ).slice(0, MAX_HIGHLIGHTS_PER_SECTION);
}

function extractActionItems(params: {
  workspaceDir: string;
  digestDate: string;
}): UnifiedBriefingActionItem[] {
  const items = listMeetingActionLogRelativePathsSync(params.workspaceDir).flatMap((relativePath) =>
    readJsonLinesIfExists(path.join(params.workspaceDir, relativePath))
      .map((record) => {
        if (!isRecord(record.value)) {
          return null;
        }
        const title =
          pickString(record.value.title) ??
          pickString(record.value.task) ??
          pickString(record.value.action) ??
          flattenValue(record.value)[0] ??
          null;
        if (!title) {
          return null;
        }
        const flattened = flattenValue(record.value);
        const summary = flattened.join(" | ") || title;
        const status = pickString(record.value.status);
        const dueAt = pickString(record.value.dueAt) ?? pickString(record.value.due);
        const dueDate = normalizeDateStamp(dueAt);
        const normalizedStatus = status?.toLowerCase() ?? "";
        const isOpen = !normalizedStatus || !CLOSED_ACTION_STATUSES.has(normalizedStatus);
        return {
          title,
          summary,
          owner: pickString(record.value.owner) ?? pickString(record.value.assignee),
          status,
          dueAt,
          dueDate,
          sourcePath: `${relativePath}#L${String(record.lineNumber)}`,
          isOpen,
          isOverdue: isOpen && dueDate !== null && dueDate < params.digestDate,
          isDueToday: isOpen && dueDate === params.digestDate,
        } satisfies UnifiedBriefingActionItem;
      })
      .filter((item): item is UnifiedBriefingActionItem => Boolean(item)),
  );
  return items.toSorted((left, right) => {
    const leftPriority =
      Number(left.isOverdue) * 4 +
      Number(left.isDueToday) * 3 +
      Number(left.isOpen) * 2 +
      Number(Boolean(left.dueDate));
    const rightPriority =
      Number(right.isOverdue) * 4 +
      Number(right.isDueToday) * 3 +
      Number(right.isOpen) * 2 +
      Number(Boolean(right.dueDate));
    if (leftPriority !== rightPriority) {
      return rightPriority - leftPriority;
    }
    if ((left.dueDate ?? "") !== (right.dueDate ?? "")) {
      return (left.dueDate ?? "9999-99-99").localeCompare(right.dueDate ?? "9999-99-99");
    }
    return left.title.localeCompare(right.title);
  });
}

function buildProjectRecord(params: {
  projectId: string;
  value: unknown;
  sourcePath: string;
  sourceMtimeMs: number;
  nowMs: number;
  fallbackSummary: string | null;
}): UnifiedBriefingProject | null {
  if (!isRecord(params.value)) {
    return null;
  }
  const title = pickString(params.value.title) ?? pickString(params.value.name) ?? params.projectId;
  const status = pickString(params.value.status);
  const phase = pickString(params.value.phase);
  const summary =
    pickString(params.value.summary) ??
    flattenValue(params.value.summary).slice(0, 1)[0] ??
    params.fallbackSummary;
  const blockers = dedupePreserveOrder(
    flattenValue(params.value.blocker ?? params.value.blockers),
  ).slice(0, 3);
  const nextSteps = dedupePreserveOrder(
    flattenValue(params.value.nextStep ?? params.value.nextSteps),
  ).slice(0, 3);
  const updatedAt =
    normalizeIsoDate(params.value.updatedAt ?? params.value.createdAt) ??
    new Date(params.sourceMtimeMs).toISOString();
  const updatedAtMs = Date.parse(updatedAt);
  const normalizedStatus = status?.toLowerCase() ?? "";
  const isBlocked = normalizedStatus.includes("block") || blockers.length > 0;
  const isActive =
    !isBlocked &&
    !CLOSED_PROJECT_STATUSES.has(normalizedStatus) &&
    (!normalizedStatus || ACTIVE_PROJECT_STATUSES.has(normalizedStatus));
  return {
    projectId: params.projectId,
    title,
    summary,
    status,
    phase,
    blockers,
    nextSteps,
    updatedAt,
    sourcePath: params.sourcePath,
    isBlocked,
    isActive,
    isStale: params.nowMs - updatedAtMs > PROJECT_STALE_THRESHOLD_DAYS * MS_PER_DAY,
    highlight: params.fallbackSummary ?? title,
  };
}

function extractProjects(params: {
  workspaceDir: string;
  nowMs: number;
}): UnifiedBriefingProject[] {
  const projectsDir = path.join(params.workspaceDir, "memory", "projects");
  if (!fs.existsSync(projectsDir)) {
    return [];
  }
  const out: UnifiedBriefingProject[] = [];
  for (const entry of fs.readdirSync(projectsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) {
      continue;
    }
    const stateAbsolutePath = path.join(projectsDir, entry.name, "state.json");
    const eventAbsolutePath = path.join(projectsDir, entry.name, "events.jsonl");
    const state = readJsonIfExists(stateAbsolutePath);
    if (state && fs.existsSync(stateAbsolutePath)) {
      const stat = fs.statSync(stateAbsolutePath);
      const highlight = summarizeProjectState(entry.name, state);
      const record = buildProjectRecord({
        projectId: entry.name,
        value: state,
        sourcePath: `memory/projects/${entry.name}/state.json`,
        sourceMtimeMs: stat.mtimeMs,
        nowMs: params.nowMs,
        fallbackSummary: highlight,
      });
      if (record) {
        out.push(record);
        continue;
      }
    }
    const events = readJsonLinesIfExists(eventAbsolutePath);
    const latestEvent = events.at(-1)?.value;
    if (!latestEvent || !fs.existsSync(eventAbsolutePath)) {
      continue;
    }
    const stat = fs.statSync(eventAbsolutePath);
    const highlight = summarizeProjectEvent(entry.name, latestEvent);
    const record = buildProjectRecord({
      projectId: entry.name,
      value: latestEvent,
      sourcePath: `memory/projects/${entry.name}/events.jsonl`,
      sourceMtimeMs: stat.mtimeMs,
      nowMs: params.nowMs,
      fallbackSummary: highlight,
    });
    if (record) {
      out.push(record);
    }
  }
  return out.toSorted((left, right) => {
    const leftPriority =
      Number(left.isBlocked) * 4 + Number(left.isStale) * 2 + Number(left.isActive);
    const rightPriority =
      Number(right.isBlocked) * 4 + Number(right.isStale) * 2 + Number(right.isActive);
    if (leftPriority !== rightPriority) {
      return rightPriority - leftPriority;
    }
    return left.projectId.localeCompare(right.projectId);
  });
}

export function collectUnifiedBriefingSources(params: {
  workspaceDir: string;
  nowMs?: number;
}): UnifiedBriefingSources {
  const nowMs = params.nowMs ?? Date.now();
  const digestDate = new Date(nowMs).toISOString().slice(0, 10);
  const dailyNotePath = path.join(params.workspaceDir, "memory", `${digestDate}.md`);
  const narrativeHighlights = dedupePreserveOrder([
    ...extractMarkdownHighlights(readTextIfExists(dailyNotePath)),
    ...extractCuratedTopicHighlights(params.workspaceDir),
  ]).slice(0, MAX_HIGHLIGHTS_PER_SECTION);
  const learningHighlights = extractLearningHighlights(params.workspaceDir);
  const actionItems = extractActionItems({
    workspaceDir: params.workspaceDir,
    digestDate,
  });
  const meetingHighlights = dedupePreserveOrder(actionItems.map((item) => item.summary)).slice(
    0,
    MAX_HIGHLIGHTS_PER_SECTION,
  );
  const projects = extractProjects({
    workspaceDir: params.workspaceDir,
    nowMs,
  });
  const projectHighlights = dedupePreserveOrder(projects.map((project) => project.highlight)).slice(
    0,
    MAX_HIGHLIGHTS_PER_SECTION,
  );
  const corpusHighlights = extractCorpusHighlights(params.workspaceDir);
  const memoryWriteHighlights = extractMemoryWriteHighlights({
    workspaceDir: params.workspaceDir,
    digestDate,
  });
  const highlights = dedupePreserveOrder([
    ...narrativeHighlights.slice(0, 3),
    ...learningHighlights.slice(0, 2),
    ...meetingHighlights.slice(0, 2),
    ...projectHighlights.slice(0, 2),
    ...memoryWriteHighlights.slice(0, 2),
  ]).slice(0, MAX_HIGHLIGHTS_PER_SECTION);

  return {
    digestDate,
    highlights,
    narrativeHighlights,
    learningHighlights,
    meetingHighlights,
    projectHighlights,
    corpusHighlights,
    memoryWriteHighlights,
    actionItems,
    projects,
  };
}
