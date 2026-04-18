import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { appendFileWithinRoot, writeFileWithinRoot } from "../infra/fs-safe.js";
import type { MemoryPrefetchContextFile } from "../plugins/memory-state.js";
import { collectUnifiedBriefingSources, type UnifiedBriefingSources } from "./briefing-sources.js";
import { loadUnifiedMemoryPolicyState } from "./policy-state.js";
import {
  resolveMemoryLifecycleProjectScopeRelativePath,
  resolveMemoryLifecycleSessionScopeRelativePath,
} from "./staging.js";

export const DEFAULT_PREFETCH_PATH = "memory/prefetch/current.md";
const PREFETCH_ARTIFACT_PATH = "memory/artifacts/prefetch/current.json";
const PREFETCH_LEDGER_ROOT = "memory/ledgers/prefetch";
const SAFE_OPS_LEDGER_PATH = "memory/ledgers/safe-ops.jsonl";
const DEFAULT_PREFETCH_MAX_CHARS = 2_400;
const DEFAULT_PREFETCH_CACHE_MAX_AGE_MS = 10 * 60_000;
const MAX_SECTION_ITEMS = 4;
const MAX_LINE_LENGTH = 220;
const MS_PER_DAY = 86_400_000;
const PREFETCH_QUEUE = new Map<string, Promise<void>>();

type UnifiedMemoryPrefetchArtifact = {
  version: 1;
  generatedAt: string;
  sessionKey?: string;
  activeProjectId?: string;
  maxChars: number;
  files: MemoryPrefetchContextFile[];
};

function readTextIfExists(filePath: string): string | null {
  try {
    return fs.readFileSync(filePath, "utf-8");
  } catch {
    return null;
  }
}

function truncateText(value: string, maxLength = MAX_LINE_LENGTH): string {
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

function extractMarkdownHighlights(text: string | null, maxItems = MAX_SECTION_ITEMS): string[] {
  if (!text) {
    return [];
  }
  return dedupePreserveOrder(
    text
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .filter(Boolean)
      .filter((line) => !/^#{1,6}\s/u.test(line))
      .filter((line) => !line.startsWith("```"))
      .map((line) => line.replace(/^[-*+]\s+/u, "").replace(/^\d+\.\s+/u, ""))
      .filter((line) => line.length >= 8),
  ).slice(0, maxItems);
}

function renderSection(title: string, lines: string[]): string[] {
  if (lines.length === 0) {
    return [];
  }
  return [`## ${title}`, "", ...lines.map((line) => `- ${line}`), ""];
}

function resolveDateStamp(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

function resolvePreviousDateStamp(nowMs: number): string {
  return new Date(nowMs - MS_PER_DAY).toISOString().slice(0, 10);
}

function readDailyNoteHighlights(params: {
  workspaceDir: string;
  dateStamp: string;
  maxItems?: number;
}): string[] {
  const relativePath = `memory/${params.dateStamp}.md`;
  return extractMarkdownHighlights(
    readTextIfExists(path.join(params.workspaceDir, relativePath)),
    params.maxItems,
  ).map((line) => `${line} (@ ${relativePath})`);
}

function buildProjectSection(params: {
  workspaceDir: string;
  activeProjectId?: string;
  briefingSources: UnifiedBriefingSources;
}): string[] {
  const activeProjectId = params.activeProjectId?.trim();
  if (!activeProjectId) {
    return [];
  }
  const project = params.briefingSources.projects.find(
    (entry) => entry.projectId === activeProjectId,
  );
  const projectScopePath = resolveMemoryLifecycleProjectScopeRelativePath(activeProjectId);
  const projectNarrativeHighlights = extractMarkdownHighlights(
    readTextIfExists(path.join(params.workspaceDir, projectScopePath)),
    3,
  ).map((line) => `${line} (@ ${projectScopePath})`);
  const lines: string[] = [`Active project: ${activeProjectId}`];
  if (project) {
    lines.push(`${project.highlight} (@ ${project.sourcePath})`);
  }
  lines.push(...projectNarrativeHighlights);
  if (project?.blockers[0]) {
    lines.push(`Blocker: ${truncateText(project.blockers[0])}`);
  }
  if (project?.nextSteps[0]) {
    lines.push(`Next: ${truncateText(project.nextSteps[0])}`);
  }
  return dedupePreserveOrder(lines).slice(0, MAX_SECTION_ITEMS + 1);
}

function buildSessionSection(params: { workspaceDir: string; sessionKey?: string }): string[] {
  const sessionKey = params.sessionKey?.trim();
  if (!sessionKey) {
    return [];
  }
  const relativePath = resolveMemoryLifecycleSessionScopeRelativePath(sessionKey);
  return extractMarkdownHighlights(
    readTextIfExists(path.join(params.workspaceDir, relativePath)),
    3,
  ).map((line) => `${line} (@ ${relativePath})`);
}

function buildPolicySection(params: { workspaceDir: string; activeProjectId?: string }): string[] {
  const policy = loadUnifiedMemoryPolicyState({
    workspaceDir: params.workspaceDir,
  });
  const lines: string[] = [];
  if (params.activeProjectId?.trim()) {
    lines.push(`Bound project scope: ${params.activeProjectId.trim()}`);
  }
  if (policy.recall.preferProjectScopedSearch) {
    lines.push("Recall policy prefers project-scoped search when a project is bound.");
  }
  if (policy.recall.preferCitationBoundGets) {
    lines.push("Recall policy prefers citation-bound memory_get after memory_search.");
  }
  return lines.slice(0, MAX_SECTION_ITEMS);
}

function buildActionItemsSection(params: { briefingSources: UnifiedBriefingSources }): string[] {
  return params.briefingSources.actionItems
    .filter((item) => item.isOverdue || item.isDueToday || item.isOpen)
    .slice(0, MAX_SECTION_ITEMS)
    .map((item) => {
      const due = item.dueAt ? ` | due ${item.dueAt}` : "";
      return truncateText(`${item.title}${due} (@ ${item.sourcePath})`);
    });
}

function clampContent(value: string, maxChars: number): string {
  if (value.length <= maxChars) {
    return value;
  }
  const suffix = "\n\n[truncated to fit memory prefetch budget]\n";
  const budget = Math.max(1, maxChars - suffix.length);
  return `${value.slice(0, budget).trimEnd()}${suffix}`;
}

function normalizeScopeValue(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function readPrefetchArtifact(workspaceDir: string): UnifiedMemoryPrefetchArtifact | null {
  const raw = readTextIfExists(path.join(workspaceDir, PREFETCH_ARTIFACT_PATH));
  if (!raw) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    const record = parsed as Record<string, unknown>;
    const files = Array.isArray(record.files)
      ? record.files.flatMap((entry) => {
          if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
            return [];
          }
          const fileRecord = entry as Record<string, unknown>;
          const pathValue = typeof fileRecord.path === "string" ? fileRecord.path.trim() : "";
          const contentValue = typeof fileRecord.content === "string" ? fileRecord.content : "";
          if (!pathValue) {
            return [];
          }
          return [{ path: pathValue, content: contentValue }];
        })
      : [];
    if (typeof record.generatedAt !== "string" || !record.generatedAt.trim()) {
      return null;
    }
    return {
      version: 1,
      generatedAt: record.generatedAt,
      sessionKey: normalizeScopeValue(
        typeof record.sessionKey === "string" ? record.sessionKey : undefined,
      ),
      activeProjectId: normalizeScopeValue(
        typeof record.activeProjectId === "string" ? record.activeProjectId : undefined,
      ),
      maxChars:
        typeof record.maxChars === "number" && Number.isFinite(record.maxChars)
          ? Math.max(400, Math.floor(record.maxChars))
          : DEFAULT_PREFETCH_MAX_CHARS,
      files,
    };
  } catch {
    return null;
  }
}

function resolveQueuedUnifiedMemoryPrefetchContextFiles(params: {
  workspaceDir: string;
  sessionKey?: string;
  activeProjectId?: string;
  nowMs?: number;
  maxChars?: number;
}): MemoryPrefetchContextFile[] {
  const artifact = readPrefetchArtifact(params.workspaceDir);
  if (!artifact || artifact.files.length === 0) {
    return [];
  }
  const nowMs = params.nowMs ?? Date.now();
  const generatedAtMs = Date.parse(artifact.generatedAt);
  if (
    !Number.isFinite(generatedAtMs) ||
    nowMs - generatedAtMs > DEFAULT_PREFETCH_CACHE_MAX_AGE_MS
  ) {
    return [];
  }
  if (normalizeScopeValue(params.sessionKey) !== artifact.sessionKey) {
    return [];
  }
  if (normalizeScopeValue(params.activeProjectId) !== artifact.activeProjectId) {
    return [];
  }
  const maxChars = Math.max(400, params.maxChars ?? artifact.maxChars);
  return artifact.files.map((file) => ({
    path: file.path,
    content: clampContent(file.content, maxChars),
  }));
}

async function removePrefetchMarkdownIfExists(workspaceDir: string): Promise<void> {
  const absolutePath = path.join(workspaceDir, DEFAULT_PREFETCH_PATH);
  await fsp.rm(absolutePath, { force: true }).catch(() => undefined);
}

function buildPrefetchQueueKey(params: {
  workspaceDir: string;
  sessionKey?: string;
  activeProjectId?: string;
}): string {
  return [
    params.workspaceDir,
    normalizeScopeValue(params.sessionKey) ?? "",
    normalizeScopeValue(params.activeProjectId) ?? "",
  ].join("\u0000");
}

export function buildUnifiedMemoryPrefetchContextFiles(params: {
  workspaceDir: string;
  sessionKey?: string;
  activeProjectId?: string;
  nowMs?: number;
  maxChars?: number;
}): MemoryPrefetchContextFile[] {
  const workspaceDir = params.workspaceDir.trim();
  if (!workspaceDir) {
    return [];
  }
  const nowMs = params.nowMs ?? Date.now();
  const today = resolveDateStamp(nowMs);
  const yesterday = resolvePreviousDateStamp(nowMs);
  const briefingSources = collectUnifiedBriefingSources({
    workspaceDir,
    nowMs,
  });
  const policyLines = buildPolicySection({
    workspaceDir,
    activeProjectId: params.activeProjectId,
  });
  const projectLines = buildProjectSection({
    workspaceDir,
    activeProjectId: params.activeProjectId,
    briefingSources,
  });
  const sessionLines = buildSessionSection({
    workspaceDir,
    sessionKey: params.sessionKey,
  });
  const carryoverLines = dedupePreserveOrder([
    ...readDailyNoteHighlights({ workspaceDir, dateStamp: today, maxItems: 2 }),
    ...readDailyNoteHighlights({ workspaceDir, dateStamp: yesterday, maxItems: 2 }),
    ...briefingSources.narrativeHighlights.slice(0, 2),
  ]).slice(0, MAX_SECTION_ITEMS);
  const learningLines = briefingSources.learningHighlights
    .slice(0, 3)
    .map((line) => `${line} (@ .learnings/*)`);
  const actionLines = buildActionItemsSection({ briefingSources });

  const lines = [
    "# Memory Prefetch",
    "",
    `Generated at: ${new Date(nowMs).toISOString()}`,
    "Use this as a recall starter only. Re-open cited source files directly when exact wording or full context matters.",
    "",
    ...renderSection("Current Recall Priorities", policyLines),
    ...renderSection("Active Project", projectLines),
    ...renderSection("Session Scope", sessionLines),
    ...renderSection("Today And Carryover", carryoverLines),
    ...renderSection("Learnings", learningLines),
    ...renderSection("Open Action Items", actionLines),
  ];
  const content = clampContent(
    `${lines.join("\n").trimEnd()}\n`,
    Math.max(400, params.maxChars ?? DEFAULT_PREFETCH_MAX_CHARS),
  );
  const hasContent =
    policyLines.length > 0 ||
    projectLines.length > 0 ||
    sessionLines.length > 0 ||
    carryoverLines.length > 0 ||
    learningLines.length > 0 ||
    actionLines.length > 0;
  if (!hasContent) {
    return [];
  }
  return [
    {
      path: DEFAULT_PREFETCH_PATH,
      content,
    },
  ];
}

export function resolveUnifiedMemoryPrefetchContextFiles(params: {
  workspaceDir: string;
  sessionKey?: string;
  activeProjectId?: string;
  nowMs?: number;
  maxChars?: number;
}): MemoryPrefetchContextFile[] {
  const queued = resolveQueuedUnifiedMemoryPrefetchContextFiles(params);
  if (queued.length > 0) {
    return queued;
  }
  return buildUnifiedMemoryPrefetchContextFiles(params);
}

export async function queueUnifiedMemoryPrefetchContextFiles(params: {
  workspaceDir: string;
  sessionKey?: string;
  activeProjectId?: string;
  reason?: string;
  nowMs?: number;
  maxChars?: number;
}): Promise<void> {
  const workspaceDir = params.workspaceDir.trim();
  if (!workspaceDir) {
    return;
  }
  const queueKey = buildPrefetchQueueKey({
    workspaceDir,
    sessionKey: params.sessionKey,
    activeProjectId: params.activeProjectId,
  });
  const running = PREFETCH_QUEUE.get(queueKey);
  if (running) {
    await running;
    return;
  }

  const task = (async () => {
    const nowMs = params.nowMs ?? Date.now();
    const generatedAt = new Date(nowMs).toISOString();
    const maxChars = Math.max(
      DEFAULT_PREFETCH_MAX_CHARS,
      params.maxChars ?? DEFAULT_PREFETCH_MAX_CHARS,
    );
    const files = buildUnifiedMemoryPrefetchContextFiles({
      workspaceDir,
      sessionKey: params.sessionKey,
      activeProjectId: params.activeProjectId,
      nowMs,
      maxChars,
    });
    const artifact: UnifiedMemoryPrefetchArtifact = {
      version: 1,
      generatedAt,
      sessionKey: normalizeScopeValue(params.sessionKey),
      activeProjectId: normalizeScopeValue(params.activeProjectId),
      maxChars,
      files,
    };
    const previous = readPrefetchArtifact(workspaceDir);
    const changed =
      JSON.stringify({
        sessionKey: artifact.sessionKey,
        activeProjectId: artifact.activeProjectId,
        files: artifact.files,
      }) !==
      JSON.stringify({
        sessionKey: previous?.sessionKey,
        activeProjectId: previous?.activeProjectId,
        files: previous?.files ?? [],
      });
    const previousGeneratedAtMs = previous ? Date.parse(previous.generatedAt) : Number.NaN;
    const previousFresh =
      Number.isFinite(previousGeneratedAtMs) &&
      nowMs - previousGeneratedAtMs <= DEFAULT_PREFETCH_CACHE_MAX_AGE_MS;
    if (!changed && previousFresh) {
      return;
    }
    await writeFileWithinRoot({
      rootDir: workspaceDir,
      relativePath: PREFETCH_ARTIFACT_PATH,
      data: `${JSON.stringify(artifact, null, 2)}\n`,
      encoding: "utf-8",
    });
    if (files.length === 0) {
      await removePrefetchMarkdownIfExists(workspaceDir);
    } else {
      for (const file of files) {
        await writeFileWithinRoot({
          rootDir: workspaceDir,
          relativePath: file.path,
          data: file.content,
          encoding: "utf-8",
        });
      }
    }
    const ledgerRelativePath = `${PREFETCH_LEDGER_ROOT}/${generatedAt.slice(0, 10)}.jsonl`;
    const ledgerEntry = {
      type: "memory-prefetch",
      createdAt: generatedAt,
      reason: params.reason ?? "queue_prefetch",
      sessionKey: artifact.sessionKey,
      activeProjectId: artifact.activeProjectId,
      changed,
      fileCount: files.length,
      artifactPath: PREFETCH_ARTIFACT_PATH,
      prefetchPath: files[0]?.path ?? DEFAULT_PREFETCH_PATH,
    };
    await appendFileWithinRoot({
      rootDir: workspaceDir,
      relativePath: ledgerRelativePath,
      data: `${JSON.stringify(ledgerEntry)}\n`,
      encoding: "utf-8",
    });
    await appendFileWithinRoot({
      rootDir: workspaceDir,
      relativePath: SAFE_OPS_LEDGER_PATH,
      data: `${JSON.stringify(ledgerEntry)}\n`,
      encoding: "utf-8",
    });
  })().finally(() => {
    PREFETCH_QUEUE.delete(queueKey);
  });

  PREFETCH_QUEUE.set(queueKey, task);
  await task;
}
