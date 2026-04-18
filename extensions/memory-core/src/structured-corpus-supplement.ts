import fs from "node:fs/promises";
import path from "node:path";
import {
  isMeetingActionLogRelativePath,
  listMeetingActionLogRelativePaths,
} from "../../../src/memory-lifecycle/meetings.js";
import type {
  MemoryCorpusGetResult,
  MemoryCorpusSearchResult,
  MemoryCorpusSupplement,
} from "../../../src/plugins/memory-state.js";
import { parseRecallLineAnchor } from "./recall-paths.js";

type StructuredEntry = {
  corpus: string;
  path: string;
  title?: string;
  kind?: string;
  content: string;
  searchText: string;
  citation?: string;
  provenanceLabel: string;
  sourceType: string;
  sourcePath: string;
  updatedAt?: string;
  fromLine: number;
  lineCount: number;
};

type JsonLineRecord = {
  lineNumber: number;
  value: unknown;
};

async function statIfExists(filePath: string) {
  try {
    return await fs.stat(filePath);
  } catch {
    return null;
  }
}

function toIsoDate(value: number | undefined): string | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? new Date(value).toISOString()
    : undefined;
}

function buildAnchoredPath(relativePath: string, fromLine: number, lineCount: number): string {
  const endLine = Math.max(fromLine, fromLine + Math.max(1, lineCount) - 1);
  return endLine === fromLine
    ? `${relativePath}#L${fromLine}`
    : `${relativePath}#L${fromLine}-L${endLine}`;
}

function normalizeText(value: unknown): string {
  if (typeof value === "string") {
    return value.trim();
  }
  if (
    typeof value === "number" ||
    typeof value === "boolean" ||
    value === null ||
    value === undefined
  ) {
    return String(value);
  }
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function flattenValue(value: unknown): string {
  if (Array.isArray(value)) {
    return value
      .map((entry) => flattenValue(entry))
      .filter(Boolean)
      .join(" ");
  }
  if (value && typeof value === "object") {
    return Object.entries(value as Record<string, unknown>)
      .flatMap(([key, entry]) => [key, flattenValue(entry)])
      .filter(Boolean)
      .join(" ");
  }
  return normalizeText(value);
}

function deriveTitle(value: unknown, fallback: string): string {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    for (const key of [
      "title",
      "name",
      "summary",
      "subject",
      "task",
      "decision",
      "description",
      "id",
    ]) {
      const candidate = record[key];
      if (typeof candidate === "string" && candidate.trim()) {
        return candidate.trim();
      }
    }
  }
  return fallback;
}

function deriveKind(value: unknown, fallback: string): string {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    for (const key of ["kind", "type", "eventType", "category"]) {
      const candidate = record[key];
      if (typeof candidate === "string" && candidate.trim()) {
        return candidate.trim();
      }
    }
  }
  return fallback;
}

function deriveSourcePath(value: unknown, fallback: string): string {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    if (typeof record.sourcePath === "string" && record.sourcePath.trim()) {
      return record.sourcePath.trim();
    }
  }
  return fallback;
}

function deriveSourceType(value: unknown, fallback: string): string {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    if (typeof record.sourceType === "string" && record.sourceType.trim()) {
      return record.sourceType.trim();
    }
  }
  return fallback;
}

function deriveProvenanceLabel(value: unknown, fallback: string): string {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    if (typeof record.provenanceLabel === "string" && record.provenanceLabel.trim()) {
      return record.provenanceLabel.trim();
    }
  }
  return fallback;
}

function formatBulletValue(value: unknown): string {
  const text = normalizeText(value);
  return text.length > 180 ? `${text.slice(0, 177)}...` : text;
}

function renderRecordBullets(value: unknown, limit: number): string[] {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return [`- value: ${formatBulletValue(value)}`];
  }
  return Object.entries(value as Record<string, unknown>)
    .slice(0, limit)
    .map(([key, entry]) => `- ${key}: ${formatBulletValue(entry)}`);
}

function renderStructuredContent(params: {
  heading: string;
  path: string;
  kind: string;
  value: unknown;
  provenanceLabel: string;
}): string {
  return [
    `# ${params.heading}`,
    "",
    `Path: ${params.path}`,
    `Kind: ${params.kind}`,
    `Source: ${params.provenanceLabel}`,
    "",
    ...renderRecordBullets(params.value, 12),
    "",
  ].join("\n");
}

function buildSnippet(content: string, query: string): string {
  const trimmed = content.replace(/\s+/gu, " ").trim();
  if (!trimmed) {
    return "";
  }
  const queryLower = query.trim().toLowerCase();
  if (!queryLower) {
    return trimmed.slice(0, 240);
  }
  const haystack = trimmed.toLowerCase();
  const matchIndex = haystack.indexOf(queryLower);
  if (matchIndex < 0) {
    return trimmed.slice(0, 240);
  }
  const start = Math.max(0, matchIndex - 80);
  const end = Math.min(trimmed.length, matchIndex + Math.max(120, queryLower.length + 80));
  const prefix = start > 0 ? "..." : "";
  const suffix = end < trimmed.length ? "..." : "";
  return `${prefix}${trimmed.slice(start, end)}${suffix}`;
}

function scoreStructuredEntry(query: string, searchText: string): number {
  const haystack = searchText.toLowerCase();
  const normalizedQuery = query.trim().toLowerCase();
  if (!normalizedQuery) {
    return 0;
  }
  const tokens = Array.from(
    new Set(
      normalizedQuery
        .split(/[\s,.;:!?()[\]{}"'`/\\|+-]+/u)
        .map((token) => token.trim())
        .filter(Boolean),
    ),
  );
  let score = 0;
  if (haystack.includes(normalizedQuery)) {
    score += Math.max(2, Math.min(6, normalizedQuery.length / 3));
  }
  for (const token of tokens) {
    if (haystack.includes(token)) {
      score += token.length >= 4 ? 1 : 0.5;
    }
  }
  if (score <= 0) {
    return 0;
  }
  return Number(Math.min(0.99, 0.2 + score / Math.max(tokens.length + 2, 3)).toFixed(4));
}

async function readJsonFile(filePath: string): Promise<unknown | null> {
  try {
    const raw = await fs.readFile(filePath, "utf-8");
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

async function readTextFile(filePath: string): Promise<string | null> {
  try {
    return await fs.readFile(filePath, "utf-8");
  } catch {
    return null;
  }
}

async function listMarkdownRelativePaths(rootDir: string, workspaceDir: string): Promise<string[]> {
  const out: string[] = [];
  async function walk(currentDir: string): Promise<void> {
    let entries: Awaited<ReturnType<typeof fs.readdir>>;
    try {
      entries = await fs.readdir(currentDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const absolutePath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        await walk(absolutePath);
        continue;
      }
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith(".md")) {
        continue;
      }
      out.push(path.relative(workspaceDir, absolutePath).replace(/\\/g, "/"));
    }
  }
  await walk(rootDir);
  return out.toSorted((left, right) => left.localeCompare(right));
}

async function readJsonLines(filePath: string): Promise<JsonLineRecord[]> {
  const raw = await readTextFile(filePath);
  if (!raw) {
    return [];
  }
  const lines = raw.split(/\r?\n/u);
  const records: JsonLineRecord[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]?.trim();
    if (!line) {
      continue;
    }
    try {
      records.push({
        lineNumber: index + 1,
        value: JSON.parse(line),
      });
    } catch {
      continue;
    }
  }
  return records;
}

function buildJsonFileEntry(params: {
  corpus: string;
  relativePath: string;
  value: unknown;
  fallbackTitle: string;
  fallbackKind: string;
  provenanceLabel: string;
  sourceType: string;
  updatedAt?: string;
}): StructuredEntry {
  const title = deriveTitle(params.value, params.fallbackTitle);
  const kind = deriveKind(params.value, params.fallbackKind);
  const content = renderStructuredContent({
    heading: title,
    path: params.relativePath,
    kind,
    value: params.value,
    provenanceLabel: params.provenanceLabel,
  });
  return {
    corpus: params.corpus,
    path: params.relativePath,
    title,
    kind,
    content,
    searchText: [params.relativePath, title, kind, flattenValue(params.value)].join(" "),
    citation: params.relativePath,
    provenanceLabel: params.provenanceLabel,
    sourceType: params.sourceType,
    sourcePath: params.relativePath,
    updatedAt: params.updatedAt,
    fromLine: 1,
    lineCount: 1,
  };
}

function buildJsonLineEntry(params: {
  corpus: string;
  relativePath: string;
  record: JsonLineRecord;
  fallbackTitle: string;
  fallbackKind: string;
  provenanceLabel: string;
  sourceType: string;
  updatedAt?: string;
}): StructuredEntry {
  const anchoredPath = buildAnchoredPath(params.relativePath, params.record.lineNumber, 1);
  const title = deriveTitle(params.record.value, params.fallbackTitle);
  const kind = deriveKind(params.record.value, params.fallbackKind);
  const sourcePath = deriveSourcePath(params.record.value, params.relativePath);
  const sourceType = deriveSourceType(params.record.value, params.sourceType);
  const provenanceLabel = deriveProvenanceLabel(params.record.value, params.provenanceLabel);
  const content = renderStructuredContent({
    heading: title,
    path: anchoredPath,
    kind,
    value: params.record.value,
    provenanceLabel,
  });
  return {
    corpus: params.corpus,
    path: anchoredPath,
    title,
    kind,
    content,
    searchText: [params.relativePath, title, kind, flattenValue(params.record.value)].join(" "),
    citation: anchoredPath,
    provenanceLabel,
    sourceType,
    sourcePath,
    updatedAt:
      (params.record.value &&
      typeof params.record.value === "object" &&
      typeof (params.record.value as Record<string, unknown>).updatedAt === "string"
        ? String((params.record.value as Record<string, unknown>).updatedAt)
        : undefined) ?? params.updatedAt,
    fromLine: params.record.lineNumber,
    lineCount: 1,
  };
}

async function buildCorpusDocumentEntry(params: {
  workspaceDir: string;
  corpusId: string;
  record: unknown;
  updatedAt?: string;
}): Promise<StructuredEntry | null> {
  if (!params.record || typeof params.record !== "object" || Array.isArray(params.record)) {
    return null;
  }
  const record = params.record as Record<string, unknown>;
  const docPath =
    typeof record.docPath === "string" && record.docPath.trim() ? record.docPath.trim() : "";
  if (!docPath) {
    return null;
  }
  const content = await readTextFile(path.join(params.workspaceDir, docPath));
  if (!content?.trim()) {
    return null;
  }
  const docStat = await statIfExists(path.join(params.workspaceDir, docPath));
  const title = deriveTitle(record, `Corpus Document ${params.corpusId}`);
  const kind = deriveKind(record, "corpus_document");
  const sourcePath = deriveSourcePath(record, docPath);
  const sourceType = deriveSourceType(record, "structured-corpus-document");
  const provenanceLabel = deriveProvenanceLabel(record, "corpus-document");
  return {
    corpus: `corpus:${params.corpusId}`,
    path: docPath,
    title,
    kind,
    content,
    searchText: [docPath, title, kind, flattenValue(record), content].join(" "),
    citation: docPath,
    provenanceLabel,
    sourceType,
    sourcePath,
    updatedAt: toIsoDate(docStat?.mtimeMs) ?? params.updatedAt,
    fromLine: 1,
    lineCount: Math.max(1, content.split(/\r?\n/u).length),
  };
}

function extractMarkdownTitle(content: string, fallback: string): string {
  for (const line of content.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("#")) {
      continue;
    }
    const heading = trimmed.replace(/^#+\s*/u, "").trim();
    if (heading) {
      return heading;
    }
  }
  return fallback;
}

function buildMarkdownEntry(params: {
  corpus: string;
  relativePath: string;
  content: string;
  fallbackTitle: string;
  fallbackKind: string;
  provenanceLabel: string;
  sourceType: string;
  updatedAt?: string;
}): StructuredEntry {
  const title = extractMarkdownTitle(params.content, params.fallbackTitle);
  return {
    corpus: params.corpus,
    path: params.relativePath,
    title,
    kind: params.fallbackKind,
    content: params.content,
    searchText: [params.relativePath, title, params.fallbackKind, params.content].join(" "),
    citation: params.relativePath,
    provenanceLabel: params.provenanceLabel,
    sourceType: params.sourceType,
    sourcePath: params.relativePath,
    updatedAt: params.updatedAt,
    fromLine: 1,
    lineCount: Math.max(1, params.content.split(/\r?\n/u).length),
  };
}

async function loadStructuredEntries(workspaceDir: string): Promise<StructuredEntry[]> {
  const entries: StructuredEntry[] = [];

  const projectsDir = path.join(workspaceDir, "memory", "projects");
  const projectDirStat = await statIfExists(projectsDir);
  if (projectDirStat?.isDirectory()) {
    const projectEntries = await fs.readdir(projectsDir, { withFileTypes: true });
    for (const entry of projectEntries) {
      if (!entry.isDirectory()) {
        continue;
      }
      const projectId = entry.name;
      const projectStatePath = path.join(projectsDir, projectId, "state.json");
      const projectStateStat = await statIfExists(projectStatePath);
      if (projectStateStat?.isFile()) {
        const state = await readJsonFile(projectStatePath);
        if (state !== null) {
          entries.push(
            buildJsonFileEntry({
              corpus: "projects",
              relativePath: `memory/projects/${projectId}/state.json`,
              value: state,
              fallbackTitle: `Project State: ${projectId}`,
              fallbackKind: "project_state",
              provenanceLabel: "project-state",
              sourceType: "structured-project-state",
              updatedAt: toIsoDate(projectStateStat.mtimeMs),
            }),
          );
        }
      }

      const projectEventsPath = path.join(projectsDir, projectId, "events.jsonl");
      const projectEventsStat = await statIfExists(projectEventsPath);
      if (projectEventsStat?.isFile()) {
        const projectEvents = await readJsonLines(projectEventsPath);
        for (const event of projectEvents) {
          entries.push(
            buildJsonLineEntry({
              corpus: "projects",
              relativePath: `memory/projects/${projectId}/events.jsonl`,
              record: event,
              fallbackTitle: `Project Event ${projectId} L${event.lineNumber}`,
              fallbackKind: "project_event",
              provenanceLabel: "project-event",
              sourceType: "structured-project-event",
              updatedAt: toIsoDate(projectEventsStat.mtimeMs),
            }),
          );
        }
      }
    }
  }

  for (const relativePath of await listMeetingActionLogRelativePaths(workspaceDir)) {
    const meetingActionItemsPath = path.join(workspaceDir, relativePath);
    const meetingActionItemsStat = await statIfExists(meetingActionItemsPath);
    if (!meetingActionItemsStat?.isFile()) {
      continue;
    }
    const actionItems = await readJsonLines(meetingActionItemsPath);
    for (const actionItem of actionItems) {
      entries.push(
        buildJsonLineEntry({
          corpus: "meetings",
          relativePath,
          record: actionItem,
          fallbackTitle: `Meeting Action Item L${actionItem.lineNumber}`,
          fallbackKind: "action_item",
          provenanceLabel: "meeting-action-item",
          sourceType: "structured-meeting-action-item",
          updatedAt: toIsoDate(meetingActionItemsStat.mtimeMs),
        }),
      );
    }
  }

  const meetingsDir = path.join(workspaceDir, "memory", "meetings");
  for (const relativePath of await listMarkdownRelativePaths(meetingsDir, workspaceDir)) {
    const absolutePath = path.join(workspaceDir, relativePath);
    const stat = await statIfExists(absolutePath);
    const content = await readTextFile(absolutePath);
    if (!content?.trim()) {
      continue;
    }
    entries.push(
      buildMarkdownEntry({
        corpus: "meetings",
        relativePath,
        content,
        fallbackTitle: path.basename(relativePath, ".md"),
        fallbackKind: "meeting_note",
        provenanceLabel: "meeting-note",
        sourceType: "structured-meeting-note",
        updatedAt: toIsoDate(stat?.mtimeMs),
      }),
    );
  }

  const ontologyGraphPath = path.join(workspaceDir, "memory", "ontology", "graph.jsonl");
  const ontologyMaterializedPath = path.join(
    workspaceDir,
    "memory",
    "ontology",
    "materialized.jsonl",
  );
  const ontologyMaterializedStat = await statIfExists(ontologyMaterializedPath);
  if (ontologyMaterializedStat?.isFile()) {
    const graphRecords = await readJsonLines(ontologyMaterializedPath);
    for (const graphRecord of graphRecords) {
      entries.push(
        buildJsonLineEntry({
          corpus: "ontology",
          relativePath: "memory/ontology/materialized.jsonl",
          record: graphRecord,
          fallbackTitle: `Ontology Record L${graphRecord.lineNumber}`,
          fallbackKind: "ontology_record",
          provenanceLabel: "ontology-materialized-record",
          sourceType: "structured-ontology-materialized",
          updatedAt: toIsoDate(ontologyMaterializedStat.mtimeMs),
        }),
      );
    }
  } else {
    const ontologyGraphStat = await statIfExists(ontologyGraphPath);
    if (ontologyGraphStat?.isFile()) {
      const graphRecords = await readJsonLines(ontologyGraphPath);
      for (const graphRecord of graphRecords) {
        entries.push(
          buildJsonLineEntry({
            corpus: "ontology",
            relativePath: "memory/ontology/graph.jsonl",
            record: graphRecord,
            fallbackTitle: `Ontology Record L${graphRecord.lineNumber}`,
            fallbackKind: "ontology_record",
            provenanceLabel: "ontology-graph-record",
            sourceType: "structured-ontology-graph",
            updatedAt: toIsoDate(ontologyGraphStat.mtimeMs),
          }),
        );
      }
    }
  }

  const ontologySchemaPath = path.join(workspaceDir, "memory", "ontology", "schema.yaml");
  const ontologySchemaStat = await statIfExists(ontologySchemaPath);
  if (ontologySchemaStat?.isFile()) {
    const schemaText = await readTextFile(ontologySchemaPath);
    if (schemaText) {
      entries.push({
        corpus: "ontology",
        path: "memory/ontology/schema.yaml",
        title: "Ontology Schema",
        kind: "ontology_schema",
        content: [
          "# Ontology Schema",
          "",
          "Path: memory/ontology/schema.yaml",
          "Kind: ontology_schema",
          "Source: ontology-schema",
          "",
          schemaText.trim(),
          "",
        ].join("\n"),
        searchText: `memory/ontology/schema.yaml ontology schema ${schemaText}`,
        citation: "memory/ontology/schema.yaml",
        provenanceLabel: "ontology-schema",
        sourceType: "structured-ontology-schema",
        sourcePath: "memory/ontology/schema.yaml",
        updatedAt: toIsoDate(ontologySchemaStat.mtimeMs),
        fromLine: 1,
        lineCount: Math.max(1, schemaText.split(/\r?\n/u).length),
      });
    }
  }

  const corpusDir = path.join(workspaceDir, "memory", "corpus");
  const corpusDirStat = await statIfExists(corpusDir);
  if (corpusDirStat?.isDirectory()) {
    const corpusEntries = await fs.readdir(corpusDir, { withFileTypes: true });
    for (const entry of corpusEntries) {
      if (!entry.isDirectory()) {
        continue;
      }
      const corpusId = entry.name;
      const manifestPath = path.join(corpusDir, corpusId, "manifest.jsonl");
      const manifestStat = await statIfExists(manifestPath);
      if (!manifestStat?.isFile()) {
        continue;
      }
      const manifestRecords = await readJsonLines(manifestPath);
      for (const manifestRecord of manifestRecords) {
        entries.push(
          buildJsonLineEntry({
            corpus: `corpus:${corpusId}`,
            relativePath: `memory/corpus/${corpusId}/manifest.jsonl`,
            record: manifestRecord,
            fallbackTitle: `Corpus Manifest ${corpusId} L${manifestRecord.lineNumber}`,
            fallbackKind: "corpus_manifest_entry",
            provenanceLabel: "corpus-manifest-entry",
            sourceType: "structured-corpus-manifest",
            updatedAt: toIsoDate(manifestStat.mtimeMs),
          }),
        );
        const docEntry = await buildCorpusDocumentEntry({
          workspaceDir,
          corpusId,
          record: manifestRecord.value,
          updatedAt: toIsoDate(manifestStat.mtimeMs),
        });
        if (docEntry) {
          entries.push(docEntry);
        }
      }
    }
  }

  return entries;
}

function resolveEntryByLookup(entries: StructuredEntry[], lookup: string): StructuredEntry | null {
  const exact = entries.find((entry) => entry.path === lookup);
  if (exact) {
    return exact;
  }
  const parsed = parseRecallLineAnchor(lookup);
  return entries.find((entry) => entry.path === parsed.path) ?? null;
}

function buildAggregateJsonLinesContent(params: {
  heading: string;
  relativePath: string;
  records: JsonLineRecord[];
  provenanceLabel: string;
}): string {
  const topLines = params.records
    .slice(0, 20)
    .flatMap((record) => [
      `## ${buildAnchoredPath(params.relativePath, record.lineNumber, 1)}`,
      ...renderRecordBullets(record.value, 8),
      "",
    ]);
  return [
    `# ${params.heading}`,
    "",
    `Path: ${params.relativePath}`,
    `Source: ${params.provenanceLabel}`,
    `Items: ${params.records.length}`,
    "",
    ...topLines,
  ].join("\n");
}

export const structuredMemoryCorpusSupplement: MemoryCorpusSupplement = {
  async search(params) {
    const workspaceDir = params.workspaceDir?.trim();
    if (!workspaceDir) {
      return [];
    }
    const entries = await loadStructuredEntries(workspaceDir);
    const results = entries
      .map((entry) => {
        const score = scoreStructuredEntry(params.query, entry.searchText);
        if (score <= 0) {
          return null;
        }
        const snippet = buildSnippet(entry.content, params.query);
        return {
          corpus: entry.corpus,
          path: entry.path,
          title: entry.title,
          kind: entry.kind,
          score,
          snippet,
          citation: entry.citation,
          provenanceLabel: entry.provenanceLabel,
          sourceType: entry.sourceType,
          sourcePath: entry.sourcePath,
          updatedAt: entry.updatedAt,
          source: "memory" as const,
        } satisfies MemoryCorpusSearchResult;
      })
      .filter((entry): entry is MemoryCorpusSearchResult => entry !== null)
      .sort((left, right) => right.score - left.score || left.path.localeCompare(right.path));
    return typeof params.maxResults === "number" && params.maxResults > 0
      ? results.slice(0, Math.floor(params.maxResults))
      : results;
  },
  async get(params) {
    const workspaceDir = params.workspaceDir?.trim();
    if (!workspaceDir) {
      return null;
    }
    const entries = await loadStructuredEntries(workspaceDir);
    const matchedEntry = resolveEntryByLookup(entries, params.lookup);
    if (matchedEntry) {
      return {
        corpus: matchedEntry.corpus,
        path: matchedEntry.path,
        lookup: params.lookup,
        title: matchedEntry.title,
        kind: matchedEntry.kind,
        content: matchedEntry.content,
        fromLine: matchedEntry.fromLine,
        lineCount: matchedEntry.lineCount,
        provenanceLabel: matchedEntry.provenanceLabel,
        sourceType: matchedEntry.sourceType,
        sourcePath: matchedEntry.sourcePath,
        updatedAt: matchedEntry.updatedAt,
      } satisfies MemoryCorpusGetResult;
    }

    const parsed = parseRecallLineAnchor(params.lookup);
    const relativePath = parsed.path;
    if (!relativePath) {
      return null;
    }
    const absolutePath = path.join(workspaceDir, relativePath);
    if (relativePath.startsWith("memory/projects/") && relativePath.endsWith("/events.jsonl")) {
      const records = await readJsonLines(absolutePath);
      if (records.length === 0) {
        return null;
      }
      return {
        corpus: "projects",
        path: relativePath,
        lookup: params.lookup,
        title: "Project Events",
        kind: "project_event",
        content: buildAggregateJsonLinesContent({
          heading: "Project Events",
          relativePath,
          records,
          provenanceLabel: "project-event",
        }),
        fromLine: 1,
        lineCount: records.length,
        provenanceLabel: "project-event",
        sourceType: "structured-project-event",
        sourcePath: relativePath,
        updatedAt: toIsoDate((await statIfExists(absolutePath))?.mtimeMs),
      };
    }
    if (isMeetingActionLogRelativePath(relativePath)) {
      const records = await readJsonLines(absolutePath);
      if (records.length === 0) {
        return null;
      }
      return {
        corpus: "meetings",
        path: relativePath,
        lookup: params.lookup,
        title: "Meeting Action Items",
        kind: "action_item",
        content: buildAggregateJsonLinesContent({
          heading: "Meeting Action Items",
          relativePath,
          records,
          provenanceLabel: "meeting-action-item",
        }),
        fromLine: 1,
        lineCount: records.length,
        provenanceLabel: "meeting-action-item",
        sourceType: "structured-meeting-action-item",
        sourcePath: relativePath,
        updatedAt: toIsoDate((await statIfExists(absolutePath))?.mtimeMs),
      };
    }
    if (
      relativePath === "memory/ontology/graph.jsonl" ||
      relativePath === "memory/ontology/materialized.jsonl"
    ) {
      const records = await readJsonLines(absolutePath);
      if (records.length === 0) {
        return null;
      }
      return {
        corpus: "ontology",
        path: relativePath,
        lookup: params.lookup,
        title:
          relativePath === "memory/ontology/materialized.jsonl"
            ? "Ontology Materialized Graph"
            : "Ontology Graph",
        kind: "ontology_record",
        content: buildAggregateJsonLinesContent({
          heading:
            relativePath === "memory/ontology/materialized.jsonl"
              ? "Ontology Materialized Graph"
              : "Ontology Graph",
          relativePath,
          records,
          provenanceLabel:
            relativePath === "memory/ontology/materialized.jsonl"
              ? "ontology-materialized-record"
              : "ontology-graph-record",
        }),
        fromLine: 1,
        lineCount: records.length,
        provenanceLabel:
          relativePath === "memory/ontology/materialized.jsonl"
            ? "ontology-materialized-record"
            : "ontology-graph-record",
        sourceType:
          relativePath === "memory/ontology/materialized.jsonl"
            ? "structured-ontology-materialized"
            : "structured-ontology-graph",
        sourcePath: relativePath,
        updatedAt: toIsoDate((await statIfExists(absolutePath))?.mtimeMs),
      };
    }
    if (relativePath.startsWith("memory/corpus/") && relativePath.endsWith("/manifest.jsonl")) {
      const records = await readJsonLines(absolutePath);
      if (records.length === 0) {
        return null;
      }
      return {
        corpus: "corpus",
        path: relativePath,
        lookup: params.lookup,
        title: "Corpus Manifest",
        kind: "corpus_manifest_entry",
        content: buildAggregateJsonLinesContent({
          heading: "Corpus Manifest",
          relativePath,
          records,
          provenanceLabel: "corpus-manifest-entry",
        }),
        fromLine: 1,
        lineCount: records.length,
        provenanceLabel: "corpus-manifest-entry",
        sourceType: "structured-corpus-manifest",
        sourcePath: relativePath,
        updatedAt: toIsoDate((await statIfExists(absolutePath))?.mtimeMs),
      };
    }
    return null;
  },
};
