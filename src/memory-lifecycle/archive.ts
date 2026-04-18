import fs from "node:fs";
import path from "node:path";
import { appendFileWithinRoot, writeFileWithinRoot } from "../infra/fs-safe.js";

const MS_PER_DAY = 86_400_000;
const DEFAULT_RETAIN_DAILY_DAYS = 30;
const SAFE_OPS_LEDGER_PATH = "memory/ledgers/safe-ops.jsonl";
const ARCHIVE_LEDGER_ROOT = "memory/ledgers/archive-rollups";
const ARCHIVE_ARTIFACT_ROOT = "memory/artifacts/archive-rollups";
const MAX_HIGHLIGHTS_PER_NOTE = 4;
const MAX_HIGHLIGHTS_PER_ROLLUP = 12;
const MAX_HIGHLIGHT_LENGTH = 220;

type DailyMemoryNote = {
  noteDate: string;
  relativePath: string;
  highlights: string[];
};

export type MemoryArchiveRollup = {
  kind: "monthly" | "yearly";
  periodId: string;
  targetPath: string;
  sourceCount: number;
  sourcePaths: string[];
  coverageStart: string | null;
  coverageEnd: string | null;
  highlights: string[];
};

export type MemoryArchiveRollupResult = {
  generatedAt: string;
  workspaceDir: string;
  retainDailyDays: number;
  archivedDailyNotes: number;
  archivePaths: string[];
  artifactPaths: string[];
  ledgerPaths: string[];
  monthlyRollups: MemoryArchiveRollup[];
  yearlyRollups: MemoryArchiveRollup[];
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

function currentDayIndex(now: Date): number {
  return Math.floor(Date.parse(`${now.toISOString().slice(0, 10)}T00:00:00.000Z`) / MS_PER_DAY);
}

function noteDayIndex(noteDate: string): number {
  return Math.floor(Date.parse(`${noteDate}T00:00:00.000Z`) / MS_PER_DAY);
}

function listDailyMemoryNotes(workspaceDir: string): DailyMemoryNote[] {
  const memoryDir = path.join(workspaceDir, "memory");
  if (!fs.existsSync(memoryDir)) {
    return [];
  }
  const notes: DailyMemoryNote[] = [];
  for (const entry of fs.readdirSync(memoryDir, { withFileTypes: true })) {
    if (!entry.isFile()) {
      continue;
    }
    const match = entry.name.match(/^(\d{4}-\d{2}-\d{2})\.md$/u);
    if (!match) {
      continue;
    }
    const noteDate = match[1] ?? "";
    const relativePath = `memory/${entry.name}`;
    const content = fs.readFileSync(path.join(memoryDir, entry.name), "utf-8");
    notes.push({
      noteDate,
      relativePath,
      highlights: extractMarkdownHighlights(content, MAX_HIGHLIGHTS_PER_NOTE),
    });
  }
  return notes.toSorted((left, right) => left.noteDate.localeCompare(right.noteDate));
}

function extractMarkdownHighlights(text: string, maxItems: number): string[] {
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

function groupNotesByMonth(notes: DailyMemoryNote[]): Map<string, DailyMemoryNote[]> {
  const groups = new Map<string, DailyMemoryNote[]>();
  for (const note of notes) {
    const monthId = note.noteDate.slice(0, 7);
    const current = groups.get(monthId) ?? [];
    current.push(note);
    groups.set(monthId, current);
  }
  return groups;
}

function groupRollupsByYear(rollups: MemoryArchiveRollup[]): Map<string, MemoryArchiveRollup[]> {
  const groups = new Map<string, MemoryArchiveRollup[]>();
  for (const rollup of rollups) {
    const yearId = rollup.periodId.slice(0, 4);
    const current = groups.get(yearId) ?? [];
    current.push(rollup);
    groups.set(yearId, current);
  }
  return groups;
}

function buildMonthlyRollup(notes: DailyMemoryNote[], monthId: string): MemoryArchiveRollup {
  const yearId = monthId.slice(0, 4);
  return {
    kind: "monthly",
    periodId: monthId,
    targetPath: `memory/archive/${yearId}/${monthId.slice(5, 7)}-summary.md`,
    sourceCount: notes.length,
    sourcePaths: notes.map((note) => note.relativePath),
    coverageStart: notes[0]?.noteDate ?? null,
    coverageEnd: notes.at(-1)?.noteDate ?? null,
    highlights: dedupePreserveOrder(notes.flatMap((note) => note.highlights)).slice(
      0,
      MAX_HIGHLIGHTS_PER_ROLLUP,
    ),
  };
}

function buildYearlyRollup(
  monthlyRollups: MemoryArchiveRollup[],
  yearId: string,
): MemoryArchiveRollup {
  const sourcePaths = monthlyRollups.flatMap((rollup) => rollup.sourcePaths);
  return {
    kind: "yearly",
    periodId: yearId,
    targetPath: `memory/archive/${yearId}/${yearId}-summary.md`,
    sourceCount: sourcePaths.length,
    sourcePaths,
    coverageStart: monthlyRollups[0]?.coverageStart ?? null,
    coverageEnd: monthlyRollups.at(-1)?.coverageEnd ?? null,
    highlights: dedupePreserveOrder(monthlyRollups.flatMap((rollup) => rollup.highlights)).slice(
      0,
      MAX_HIGHLIGHTS_PER_ROLLUP,
    ),
  };
}

function renderMonthlyArchiveMarkdown(params: {
  generatedAt: string;
  retainDailyDays: number;
  rollup: MemoryArchiveRollup;
}): string {
  const lines = [
    `# Monthly Archive Summary ${params.rollup.periodId}`,
    "",
    `Generated at: ${params.generatedAt}`,
    `Retention: keep the most recent ${params.retainDailyDays} daily notes at daily granularity; summarize older notes here.`,
    `Source daily notes: ${params.rollup.sourceCount}`,
    `Coverage: ${params.rollup.coverageStart ?? "n/a"} -> ${params.rollup.coverageEnd ?? "n/a"}`,
    "",
    "## Highlights",
    ...(params.rollup.highlights.length > 0
      ? params.rollup.highlights.map((highlight) => `- ${highlight}`)
      : ["- No durable highlights extracted yet."]),
    "",
    "## Source Notes",
    ...params.rollup.sourcePaths.map((sourcePath) => `- [[${sourcePath.replace(/\.md$/u, "")}]]`),
    "",
  ];
  return lines.join("\n");
}

function renderYearlyArchiveMarkdown(params: {
  generatedAt: string;
  retainDailyDays: number;
  rollup: MemoryArchiveRollup;
  monthlyRollups: MemoryArchiveRollup[];
}): string {
  const lines = [
    `# Yearly Archive Summary ${params.rollup.periodId}`,
    "",
    `Generated at: ${params.generatedAt}`,
    `Retention: keep the most recent ${params.retainDailyDays} daily notes at daily granularity; summarize older notes into monthly and yearly rollups.`,
    `Monthly rollups: ${params.monthlyRollups.length}`,
    `Source daily notes: ${params.rollup.sourceCount}`,
    `Coverage: ${params.rollup.coverageStart ?? "n/a"} -> ${params.rollup.coverageEnd ?? "n/a"}`,
    "",
    "## Highlights",
    ...(params.rollup.highlights.length > 0
      ? params.rollup.highlights.map((highlight) => `- ${highlight}`)
      : ["- No durable highlights extracted yet."]),
    "",
    "## Monthly Rollups",
    ...params.monthlyRollups.map(
      (monthlyRollup) => `- [[${monthlyRollup.targetPath.replace(/\.md$/u, "")}]]`,
    ),
    "",
  ];
  return lines.join("\n");
}

export async function generateUnifiedArchiveRollups(params: {
  workspaceDir: string;
  retainDailyDays?: number;
}): Promise<MemoryArchiveRollupResult> {
  const now = new Date();
  const generatedAt = now.toISOString();
  const retainDailyDays =
    typeof params.retainDailyDays === "number" &&
    Number.isFinite(params.retainDailyDays) &&
    params.retainDailyDays > 0
      ? Math.trunc(params.retainDailyDays)
      : DEFAULT_RETAIN_DAILY_DAYS;
  const todayIndex = currentDayIndex(now);
  const archivedNotes = listDailyMemoryNotes(params.workspaceDir).filter(
    (note) => todayIndex - noteDayIndex(note.noteDate) > retainDailyDays,
  );

  const monthlyRollups = [...groupNotesByMonth(archivedNotes).entries()]
    .toSorted(([left], [right]) => left.localeCompare(right))
    .map(([monthId, notes]) => buildMonthlyRollup(notes, monthId));
  const yearlyRollups = [...groupRollupsByYear(monthlyRollups).entries()]
    .toSorted(([left], [right]) => left.localeCompare(right))
    .map(([yearId, rollups]) => buildYearlyRollup(rollups, yearId));

  for (const monthlyRollup of monthlyRollups) {
    await writeFileWithinRoot({
      rootDir: params.workspaceDir,
      relativePath: monthlyRollup.targetPath,
      data: renderMonthlyArchiveMarkdown({
        generatedAt,
        retainDailyDays,
        rollup: monthlyRollup,
      }),
      mkdir: true,
    });
  }

  for (const yearlyRollup of yearlyRollups) {
    await writeFileWithinRoot({
      rootDir: params.workspaceDir,
      relativePath: yearlyRollup.targetPath,
      data: renderYearlyArchiveMarkdown({
        generatedAt,
        retainDailyDays,
        rollup: yearlyRollup,
        monthlyRollups: monthlyRollups.filter(
          (monthlyRollup) => monthlyRollup.periodId.slice(0, 4) === yearlyRollup.periodId,
        ),
      }),
      mkdir: true,
    });
  }

  const artifactPath = `${ARCHIVE_ARTIFACT_ROOT}/${generatedAt.slice(0, 10)}.json`;
  const ledgerPath = `${ARCHIVE_LEDGER_ROOT}/${generatedAt.slice(0, 10)}.jsonl`;
  const result: MemoryArchiveRollupResult = {
    generatedAt,
    workspaceDir: params.workspaceDir,
    retainDailyDays,
    archivedDailyNotes: archivedNotes.length,
    archivePaths: [...monthlyRollups, ...yearlyRollups].map((rollup) => rollup.targetPath),
    artifactPaths: [artifactPath],
    ledgerPaths: [ledgerPath],
    monthlyRollups,
    yearlyRollups,
  };

  await writeFileWithinRoot({
    rootDir: params.workspaceDir,
    relativePath: artifactPath,
    data: JSON.stringify(result, null, 2),
    mkdir: true,
  });

  const ledgerEntry = JSON.stringify({
    type: "memory-archive-rollup",
    createdAt: generatedAt,
    retainDailyDays,
    archivedDailyNotes: result.archivedDailyNotes,
    monthlyRollups: result.monthlyRollups.map((rollup) => ({
      periodId: rollup.periodId,
      targetPath: rollup.targetPath,
      sourceCount: rollup.sourceCount,
    })),
    yearlyRollups: result.yearlyRollups.map((rollup) => ({
      periodId: rollup.periodId,
      targetPath: rollup.targetPath,
      sourceCount: rollup.sourceCount,
    })),
    archivePaths: result.archivePaths,
    artifactPaths: result.artifactPaths,
  });

  await appendFileWithinRoot({
    rootDir: params.workspaceDir,
    relativePath: ledgerPath,
    data: ledgerEntry,
    mkdir: true,
    prependNewlineIfNeeded: true,
  });
  await appendFileWithinRoot({
    rootDir: params.workspaceDir,
    relativePath: SAFE_OPS_LEDGER_PATH,
    data: ledgerEntry,
    mkdir: true,
    prependNewlineIfNeeded: true,
  });

  return result;
}
