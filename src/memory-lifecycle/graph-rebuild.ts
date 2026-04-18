import fs from "node:fs";
import path from "node:path";
import { appendFileWithinRoot, writeFileWithinRoot } from "../infra/fs-safe.js";
import { listMeetingActionLogRelativePathsSync } from "./meetings.js";

const SAFE_OPS_LEDGER_PATH = "memory/ledgers/safe-ops.jsonl";
const GRAPH_REBUILD_LEDGER_ROOT = "memory/ledgers/graph-rebuild";
const GRAPH_REBUILD_ARTIFACT_ROOT = "memory/artifacts/graph-rebuild";
const ONTOLOGY_SCHEMA_PATH = "memory/ontology/schema.yaml";
const ONTOLOGY_RAW_GRAPH_PATH = "memory/ontology/graph.jsonl";
const ONTOLOGY_MATERIALIZED_PATH = "memory/ontology/materialized.jsonl";
const ONTOLOGY_SNAPSHOT_ROOT = "memory/ontology/snapshots";
const CURATED_TARGETS = ["MEMORY.md", "SOUL.md", "AGENTS.md", "TOOLS.md"] as const;
const LEARNING_FILES = [
  { relativePath: ".learnings/LEARNINGS.md", kind: "learning" },
  { relativePath: ".learnings/ERRORS.md", kind: "error" },
  { relativePath: ".learnings/FEATURE_REQUESTS.md", kind: "feature_request" },
] as const;

type GraphEntityRecord = {
  id: string;
  recordType: "entity";
  kind: string;
  title: string;
  summary?: string;
  sourcePath: string;
  sourcePaths?: string[];
  sourceType: string;
  updatedAt?: string;
  metadata?: Record<string, unknown>;
};

type GraphRelationRecord = {
  id: string;
  recordType: "relation";
  kind: string;
  title: string;
  summary?: string;
  from: string;
  to: string;
  sourcePath: string;
  sourcePaths?: string[];
  sourceType: string;
  updatedAt?: string;
  metadata?: Record<string, unknown>;
};

type GraphRecord = GraphEntityRecord | GraphRelationRecord;

export type MemoryGraphRebuildCount = {
  kind: string;
  count: number;
};

export type MemoryGraphRebuildResult = {
  generatedAt: string;
  workspaceDir: string;
  schemaPath: string;
  materializedPath: string;
  snapshotPath: string;
  artifactPaths: string[];
  ledgerPaths: string[];
  totals: {
    entityCount: number;
    relationCount: number;
    recordCount: number;
  };
  entityKinds: MemoryGraphRebuildCount[];
  relationKinds: MemoryGraphRebuildCount[];
  sourceTypes: MemoryGraphRebuildCount[];
};

type JsonLineRecord = {
  lineNumber: number;
  value: unknown;
};

const DEFAULT_GRAPH_SCHEMA = [
  "version: 1",
  "source: graph-rebuild",
  "entity_types:",
  "  - curated_plane",
  "  - curated_topic",
  "  - daily_note",
  "  - narrative_fact",
  "  - project",
  "  - project_event",
  "  - meeting_note",
  "  - action_item",
  "  - learning",
  "  - error",
  "  - feature_request",
  "  - person",
  "  - corpus",
  "  - corpus_document",
  "  - ontology_record",
  "relation_types:",
  "  - noted_in",
  "  - about_project",
  "  - assigned_to",
  "  - owned_by",
  "  - in_corpus",
  "",
].join("\n");

function slugifyValue(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "");
}

function truncateText(value: string, maxLength = 240): string {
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
    const normalized = value.trim();
    if (!normalized || seen.has(normalized)) {
      continue;
    }
    seen.add(normalized);
    out.push(normalized);
  }
  return out;
}

function toIsoDate(value: number | undefined): string | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? new Date(value).toISOString()
    : undefined;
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function deriveTitle(value: unknown, fallback: string): string {
  if (isRecord(value)) {
    for (const key of ["title", "name", "summary", "subject", "task", "decision", "id"]) {
      const candidate = value[key];
      if (typeof candidate === "string" && candidate.trim()) {
        return candidate.trim();
      }
    }
  }
  return fallback;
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
    } catch {}
  }
  return out;
}

function extractMarkdownHeading(text: string): string | null {
  for (const line of text.split(/\r?\n/u)) {
    const match = line.match(/^#\s+(.+)$/u);
    if (match?.[1]?.trim()) {
      return match[1].trim();
    }
  }
  return null;
}

function extractMarkdownBulletItems(text: string, maxItems = 8): string[] {
  return dedupePreserveOrder(
    text
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .filter((line) => /^[-*+]\s+/u.test(line) || /^\d+\.\s+/u.test(line))
      .map((line) => line.replace(/^[-*+]\s+/u, "").replace(/^\d+\.\s+/u, ""))
      .map((line) => truncateText(line, 180))
      .filter((line) => line.length >= 6),
  ).slice(0, maxItems);
}

function summarizeMarkdown(text: string, maxItems = 6): string {
  const bullets = extractMarkdownBulletItems(text, maxItems);
  if (bullets.length > 0) {
    return bullets.join(" | ");
  }
  return truncateText(
    text
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .filter(Boolean)
      .filter((line) => !line.startsWith("#"))
      .join(" "),
    220,
  );
}

function listMarkdownFiles(rootDir: string): string[] {
  if (!fs.existsSync(rootDir)) {
    return [];
  }
  const out: string[] = [];
  for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
    const absolutePath = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listMarkdownFiles(absolutePath));
      continue;
    }
    if (entry.isFile() && entry.name.toLowerCase().endsWith(".md")) {
      out.push(absolutePath);
    }
  }
  return out.toSorted((left, right) => left.localeCompare(right));
}

function inferProjectIdFromText(text: string, knownProjectIds: string[]): string | null {
  const haystack = text.toLowerCase();
  for (const projectId of knownProjectIds) {
    if (haystack.includes(projectId.toLowerCase())) {
      return projectId;
    }
  }
  return null;
}

class GraphBuilder {
  readonly nodes = new Map<string, GraphEntityRecord>();
  readonly edges = new Map<string, GraphRelationRecord>();

  addNode(node: GraphEntityRecord): void {
    const existing = this.nodes.get(node.id);
    if (!existing) {
      this.nodes.set(node.id, {
        ...node,
        sourcePaths: dedupePreserveOrder([...(node.sourcePaths ?? []), node.sourcePath]),
      });
      return;
    }
    existing.title ||= node.title;
    existing.summary ||= node.summary;
    existing.updatedAt =
      typeof node.updatedAt === "string" &&
      (!existing.updatedAt || node.updatedAt > existing.updatedAt)
        ? node.updatedAt
        : existing.updatedAt;
    existing.sourcePaths = dedupePreserveOrder([
      ...(existing.sourcePaths ?? []),
      existing.sourcePath,
      ...(node.sourcePaths ?? []),
      node.sourcePath,
    ]);
  }

  addEdge(edge: GraphRelationRecord): void {
    const existing = this.edges.get(edge.id);
    if (!existing) {
      this.edges.set(edge.id, {
        ...edge,
        sourcePaths: dedupePreserveOrder([...(edge.sourcePaths ?? []), edge.sourcePath]),
      });
      return;
    }
    existing.title ||= edge.title;
    existing.summary ||= edge.summary;
    existing.updatedAt =
      typeof edge.updatedAt === "string" &&
      (!existing.updatedAt || edge.updatedAt > existing.updatedAt)
        ? edge.updatedAt
        : existing.updatedAt;
    existing.sourcePaths = dedupePreserveOrder([
      ...(existing.sourcePaths ?? []),
      existing.sourcePath,
      ...(edge.sourcePaths ?? []),
      edge.sourcePath,
    ]);
  }

  ensurePersonNode(name: string, params: { sourcePath: string; updatedAt?: string }): string {
    const slug = slugifyValue(name) || "person";
    const id = `person:${slug}`;
    this.addNode({
      id,
      recordType: "entity",
      kind: "person",
      title: name.trim(),
      summary: name.trim(),
      sourcePath: params.sourcePath,
      sourceType: "graph-person",
      updatedAt: params.updatedAt,
    });
    return id;
  }
}

function ensureDefaultSchema(workspaceDir: string): void {
  const absolutePath = path.join(workspaceDir, ONTOLOGY_SCHEMA_PATH);
  if (fs.existsSync(absolutePath)) {
    return;
  }
  fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
  fs.writeFileSync(absolutePath, DEFAULT_GRAPH_SCHEMA, "utf-8");
}

function collectCuratedPlaneNodes(workspaceDir: string, builder: GraphBuilder): void {
  for (const relativePath of CURATED_TARGETS) {
    const absolutePath = path.join(workspaceDir, relativePath);
    const raw = readTextIfExists(absolutePath);
    if (!raw) {
      continue;
    }
    const stat = fs.statSync(absolutePath);
    builder.addNode({
      id: `curated-plane:${relativePath}`,
      recordType: "entity",
      kind: "curated_plane",
      title: relativePath,
      summary: summarizeMarkdown(raw, 6),
      sourcePath: relativePath,
      sourceType: "graph-curated-plane",
      updatedAt: toIsoDate(stat.mtimeMs),
    });
  }
}

function collectCuratedTopicNodes(workspaceDir: string, builder: GraphBuilder): void {
  const topicsDir = path.join(workspaceDir, "memory", "topics");
  for (const absolutePath of listMarkdownFiles(topicsDir)) {
    const raw = readTextIfExists(absolutePath);
    if (!raw) {
      continue;
    }
    const relativePath = path.relative(workspaceDir, absolutePath).replace(/\\/g, "/");
    const title =
      extractMarkdownHeading(raw) ?? path.basename(relativePath, path.extname(relativePath));
    const stat = fs.statSync(absolutePath);
    builder.addNode({
      id: `topic:${slugifyValue(relativePath) || path.basename(relativePath, ".md")}`,
      recordType: "entity",
      kind: "curated_topic",
      title,
      summary: summarizeMarkdown(raw, 8),
      sourcePath: relativePath,
      sourceType: "graph-curated-topic",
      updatedAt: toIsoDate(stat.mtimeMs),
    });
  }
}

function collectDailyNarrativeNodes(workspaceDir: string, builder: GraphBuilder): void {
  const memoryDir = path.join(workspaceDir, "memory");
  if (!fs.existsSync(memoryDir)) {
    return;
  }
  for (const entry of fs.readdirSync(memoryDir, { withFileTypes: true })) {
    if (!entry.isFile()) {
      continue;
    }
    const match = entry.name.match(/^(\d{4}-\d{2}-\d{2})\.md$/u);
    if (!match) {
      continue;
    }
    const noteDate = match[1] ?? entry.name;
    const relativePath = `memory/${entry.name}`;
    const absolutePath = path.join(memoryDir, entry.name);
    const raw = readTextIfExists(absolutePath);
    if (!raw) {
      continue;
    }
    const stat = fs.statSync(absolutePath);
    const noteId = `daily-note:${noteDate}`;
    builder.addNode({
      id: noteId,
      recordType: "entity",
      kind: "daily_note",
      title: `Daily Memory ${noteDate}`,
      summary: summarizeMarkdown(raw, 8),
      sourcePath: relativePath,
      sourceType: "graph-daily-note",
      updatedAt: toIsoDate(stat.mtimeMs),
      metadata: {
        noteDate,
      },
    });
    const bullets = extractMarkdownBulletItems(raw, 8);
    bullets.forEach((bullet, index) => {
      const factId = `daily-fact:${noteDate}:${index + 1}`;
      builder.addNode({
        id: factId,
        recordType: "entity",
        kind: "narrative_fact",
        title: truncateText(bullet, 80),
        summary: bullet,
        sourcePath: relativePath,
        sourceType: "graph-daily-fact",
        updatedAt: toIsoDate(stat.mtimeMs),
        metadata: {
          noteDate,
        },
      });
      builder.addEdge({
        id: `edge:noted_in:${factId}:${noteId}`,
        recordType: "relation",
        kind: "noted_in",
        title: `${truncateText(bullet, 48)} noted in ${noteDate}`,
        summary: bullet,
        from: factId,
        to: noteId,
        sourcePath: relativePath,
        sourceType: "graph-daily-fact",
        updatedAt: toIsoDate(stat.mtimeMs),
      });
    });
  }
}

function collectProjectNodes(workspaceDir: string, builder: GraphBuilder): string[] {
  const projectsDir = path.join(workspaceDir, "memory", "projects");
  if (!fs.existsSync(projectsDir)) {
    return [];
  }
  const knownProjectIds: string[] = [];
  for (const entry of fs.readdirSync(projectsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) {
      continue;
    }
    const projectId = entry.name;
    knownProjectIds.push(projectId);
    const statePath = path.join(projectsDir, projectId, "state.json");
    const state = readJsonIfExists(statePath);
    const stateStat = fs.existsSync(statePath) ? fs.statSync(statePath) : null;
    builder.addNode({
      id: `project:${projectId}`,
      recordType: "entity",
      kind: "project",
      title:
        (isRecord(state) && typeof state.title === "string" && state.title.trim()) ||
        (isRecord(state) && typeof state.name === "string" && state.name.trim()) ||
        projectId,
      summary: truncateText(flattenValue(state ?? projectId), 220),
      sourcePath: `memory/projects/${projectId}/state.json`,
      sourceType: "graph-project-state",
      updatedAt: toIsoDate(stateStat?.mtimeMs),
      metadata: isRecord(state) ? state : undefined,
    });

    const eventsPath = path.join(projectsDir, projectId, "events.jsonl");
    const events = readJsonLinesIfExists(eventsPath);
    const eventsStat = fs.existsSync(eventsPath) ? fs.statSync(eventsPath) : null;
    for (const event of events) {
      const eventTitle = deriveTitle(
        event.value,
        `Project Event ${projectId} L${event.lineNumber}`,
      );
      const eventId =
        isRecord(event.value) && typeof event.value.id === "string" && event.value.id.trim()
          ? `project-event:${projectId}:${slugifyValue(String(event.value.id))}`
          : `project-event:${projectId}:${event.lineNumber}`;
      builder.addNode({
        id: eventId,
        recordType: "entity",
        kind: "project_event",
        title: eventTitle,
        summary: truncateText(flattenValue(event.value), 220),
        sourcePath: `memory/projects/${projectId}/events.jsonl`,
        sourceType: "graph-project-event",
        updatedAt: toIsoDate(eventsStat?.mtimeMs),
        metadata: isRecord(event.value) ? event.value : undefined,
      });
      const projectNodeId = `project:${projectId}`;
      builder.addEdge({
        id: `edge:about_project:${eventId}:${projectNodeId}`,
        recordType: "relation",
        kind: "about_project",
        title: `${eventTitle} belongs to ${projectId}`,
        summary: truncateText(flattenValue(event.value), 160),
        from: eventId,
        to: projectNodeId,
        sourcePath: `memory/projects/${projectId}/events.jsonl`,
        sourceType: "graph-project-event",
        updatedAt: toIsoDate(eventsStat?.mtimeMs),
      });
      const owner =
        (isRecord(event.value) &&
          typeof event.value.owner === "string" &&
          event.value.owner.trim()) ||
        (isRecord(event.value) &&
          typeof event.value.assignee === "string" &&
          event.value.assignee.trim()) ||
        null;
      if (owner) {
        const personId = builder.ensurePersonNode(owner, {
          sourcePath: `memory/projects/${projectId}/events.jsonl`,
          updatedAt: toIsoDate(eventsStat?.mtimeMs),
        });
        builder.addEdge({
          id: `edge:owned_by:${eventId}:${personId}`,
          recordType: "relation",
          kind: "owned_by",
          title: `${eventTitle} owned by ${owner}`,
          summary: owner,
          from: eventId,
          to: personId,
          sourcePath: `memory/projects/${projectId}/events.jsonl`,
          sourceType: "graph-project-event",
          updatedAt: toIsoDate(eventsStat?.mtimeMs),
        });
      }
    }
  }
  return knownProjectIds.toSorted((left, right) => left.localeCompare(right));
}

function collectMeetingNodes(
  workspaceDir: string,
  builder: GraphBuilder,
  knownProjectIds: string[],
): void {
  const meetingsDir = path.join(workspaceDir, "memory", "meetings");
  if (!fs.existsSync(meetingsDir)) {
    return;
  }
  for (const relativePath of listMeetingActionLogRelativePathsSync(workspaceDir)) {
    const actionItemsPath = path.join(workspaceDir, relativePath);
    const actionItems = readJsonLinesIfExists(actionItemsPath);
    const actionItemsStat = fs.existsSync(actionItemsPath) ? fs.statSync(actionItemsPath) : null;
    for (const actionItem of actionItems) {
      const title = deriveTitle(actionItem.value, `Meeting Action Item L${actionItem.lineNumber}`);
      const actionId =
        isRecord(actionItem.value) &&
        typeof actionItem.value.id === "string" &&
        actionItem.value.id.trim()
          ? `action-item:${slugifyValue(String(actionItem.value.id))}`
          : `action-item:${slugifyValue(`${relativePath}:${String(actionItem.lineNumber)}`)}`;
      builder.addNode({
        id: actionId,
        recordType: "entity",
        kind: "action_item",
        title,
        summary: truncateText(flattenValue(actionItem.value), 220),
        sourcePath: relativePath,
        sourceType: "graph-meeting-action-item",
        updatedAt: toIsoDate(actionItemsStat?.mtimeMs),
        metadata: isRecord(actionItem.value) ? actionItem.value : undefined,
      });
      const assignee =
        (isRecord(actionItem.value) &&
          typeof actionItem.value.assignee === "string" &&
          actionItem.value.assignee.trim()) ||
        (isRecord(actionItem.value) &&
          typeof actionItem.value.owner === "string" &&
          actionItem.value.owner.trim()) ||
        null;
      if (assignee) {
        const personId = builder.ensurePersonNode(assignee, {
          sourcePath: relativePath,
          updatedAt: toIsoDate(actionItemsStat?.mtimeMs),
        });
        builder.addEdge({
          id: `edge:assigned_to:${actionId}:${personId}`,
          recordType: "relation",
          kind: "assigned_to",
          title: `${title} assigned to ${assignee}`,
          summary: assignee,
          from: actionId,
          to: personId,
          sourcePath: relativePath,
          sourceType: "graph-meeting-action-item",
          updatedAt: toIsoDate(actionItemsStat?.mtimeMs),
        });
      }
      const projectId =
        (isRecord(actionItem.value) &&
          typeof actionItem.value.projectId === "string" &&
          actionItem.value.projectId.trim()) ||
        inferProjectIdFromText(flattenValue(actionItem.value), knownProjectIds);
      if (projectId) {
        const projectNodeId = `project:${projectId}`;
        if (builder.nodes.has(projectNodeId)) {
          builder.addEdge({
            id: `edge:about_project:${actionId}:${projectNodeId}`,
            recordType: "relation",
            kind: "about_project",
            title: `${title} belongs to ${projectId}`,
            summary: projectId,
            from: actionId,
            to: projectNodeId,
            sourcePath: relativePath,
            sourceType: "graph-meeting-action-item",
            updatedAt: toIsoDate(actionItemsStat?.mtimeMs),
          });
        }
      }
    }
  }

  for (const absolutePath of listMarkdownFiles(meetingsDir)) {
    const relativePath = path.relative(workspaceDir, absolutePath).replace(/\\/g, "/");
    if (relativePath === "memory/meetings/action-items.jsonl") {
      continue;
    }
    const raw = readTextIfExists(absolutePath);
    if (!raw) {
      continue;
    }
    const stat = fs.statSync(absolutePath);
    builder.addNode({
      id: `meeting-note:${slugifyValue(relativePath) || path.basename(relativePath, ".md")}`,
      recordType: "entity",
      kind: "meeting_note",
      title: extractMarkdownHeading(raw) ?? path.basename(relativePath, path.extname(relativePath)),
      summary: summarizeMarkdown(raw, 8),
      sourcePath: relativePath,
      sourceType: "graph-meeting-note",
      updatedAt: toIsoDate(stat.mtimeMs),
    });
  }
}

function collectLearningNodes(workspaceDir: string, builder: GraphBuilder): void {
  for (const entry of LEARNING_FILES) {
    const absolutePath = path.join(workspaceDir, entry.relativePath);
    const raw = readTextIfExists(absolutePath);
    if (!raw) {
      continue;
    }
    const stat = fs.statSync(absolutePath);
    const bullets = extractMarkdownBulletItems(raw, 12);
    bullets.forEach((bullet, index) => {
      builder.addNode({
        id: `${entry.kind}:${slugifyValue(bullet) || index + 1}`,
        recordType: "entity",
        kind: entry.kind,
        title: truncateText(bullet, 90),
        summary: bullet,
        sourcePath: entry.relativePath,
        sourceType: `graph-${entry.kind}`,
        updatedAt: toIsoDate(stat.mtimeMs),
      });
    });
  }
}

function collectCorpusNodes(workspaceDir: string, builder: GraphBuilder): void {
  const corpusDir = path.join(workspaceDir, "memory", "corpus");
  if (!fs.existsSync(corpusDir)) {
    return;
  }
  for (const entry of fs.readdirSync(corpusDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) {
      continue;
    }
    const corpusId = entry.name;
    const corpusNodeId = `corpus:${corpusId}`;
    builder.addNode({
      id: corpusNodeId,
      recordType: "entity",
      kind: "corpus",
      title: corpusId,
      summary: corpusId,
      sourcePath: `memory/corpus/${corpusId}/manifest.jsonl`,
      sourceType: "graph-corpus",
    });
    const manifestPath = path.join(corpusDir, corpusId, "manifest.jsonl");
    const manifest = readJsonLinesIfExists(manifestPath);
    const manifestStat = fs.existsSync(manifestPath) ? fs.statSync(manifestPath) : null;
    for (const record of manifest) {
      const title = deriveTitle(record.value, `Corpus Entry ${corpusId} L${record.lineNumber}`);
      const docId =
        isRecord(record.value) && typeof record.value.id === "string" && record.value.id.trim()
          ? `corpus-doc:${corpusId}:${slugifyValue(String(record.value.id))}`
          : `corpus-doc:${corpusId}:${record.lineNumber}`;
      builder.addNode({
        id: docId,
        recordType: "entity",
        kind: "corpus_document",
        title,
        summary: truncateText(flattenValue(record.value), 220),
        sourcePath: `memory/corpus/${corpusId}/manifest.jsonl`,
        sourceType: "graph-corpus-document",
        updatedAt: toIsoDate(manifestStat?.mtimeMs),
        metadata: isRecord(record.value) ? record.value : undefined,
      });
      builder.addEdge({
        id: `edge:in_corpus:${docId}:${corpusNodeId}`,
        recordType: "relation",
        kind: "in_corpus",
        title: `${title} belongs to corpus ${corpusId}`,
        summary: corpusId,
        from: docId,
        to: corpusNodeId,
        sourcePath: `memory/corpus/${corpusId}/manifest.jsonl`,
        sourceType: "graph-corpus-document",
        updatedAt: toIsoDate(manifestStat?.mtimeMs),
      });
    }
  }
}

function collectRawOntologyGraph(workspaceDir: string, builder: GraphBuilder): void {
  const absolutePath = path.join(workspaceDir, ONTOLOGY_RAW_GRAPH_PATH);
  const records = readJsonLinesIfExists(absolutePath);
  const updatedAt = fs.existsSync(absolutePath)
    ? toIsoDate(fs.statSync(absolutePath).mtimeMs)
    : undefined;
  for (const record of records) {
    const value = isRecord(record.value) ? record.value : null;
    if (!value) {
      continue;
    }
    const title = deriveTitle(value, `Ontology Record L${record.lineNumber}`);
    const id =
      (typeof value.id === "string" && value.id.trim()) || `ontology-record:${record.lineNumber}`;
    const sourcePath = ONTOLOGY_RAW_GRAPH_PATH;
    const sourceType = "graph-raw-ontology";
    const relationFrom =
      typeof value.from === "string" && value.from.trim()
        ? value.from.trim()
        : typeof value.subject === "string" && value.subject.trim()
          ? value.subject.trim()
          : null;
    const relationTo =
      typeof value.to === "string" && value.to.trim()
        ? value.to.trim()
        : typeof value.object === "string" && value.object.trim()
          ? value.object.trim()
          : null;
    if (relationFrom && relationTo) {
      builder.addEdge({
        id: String(id),
        recordType: "relation",
        kind:
          (typeof value.kind === "string" && value.kind.trim()) ||
          (typeof value.type === "string" && value.type.trim()) ||
          "ontology_relation",
        title,
        summary: truncateText(flattenValue(value), 220),
        from: relationFrom,
        to: relationTo,
        sourcePath,
        sourceType,
        updatedAt:
          (typeof value.updatedAt === "string" && value.updatedAt.trim()) || updatedAt || undefined,
        metadata: value,
      });
      continue;
    }
    builder.addNode({
      id: String(id),
      recordType: "entity",
      kind:
        (typeof value.kind === "string" && value.kind.trim()) ||
        (typeof value.type === "string" && value.type.trim()) ||
        "ontology_record",
      title,
      summary: truncateText(flattenValue(value), 220),
      sourcePath,
      sourceType,
      updatedAt:
        (typeof value.updatedAt === "string" && value.updatedAt.trim()) || updatedAt || undefined,
      metadata: value,
    });
  }
}

function countKinds(records: Array<{ kind: string }>): MemoryGraphRebuildCount[] {
  const counts = new Map<string, number>();
  for (const record of records) {
    counts.set(record.kind, (counts.get(record.kind) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([kind, count]) => ({ kind, count }))
    .toSorted((left, right) => right.count - left.count || left.kind.localeCompare(right.kind));
}

function countSourceTypes(records: GraphRecord[]): MemoryGraphRebuildCount[] {
  const counts = new Map<string, number>();
  for (const record of records) {
    counts.set(record.sourceType, (counts.get(record.sourceType) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([kind, count]) => ({ kind, count }))
    .toSorted((left, right) => right.count - left.count || left.kind.localeCompare(right.kind));
}

function renderGraphRebuildMarkdown(result: MemoryGraphRebuildResult): string {
  const lines = [
    `# Graph Rebuild ${result.generatedAt.slice(0, 10)}`,
    "",
    `Generated at: ${result.generatedAt}`,
    `Materialized graph: ${result.materializedPath}`,
    `Snapshot: ${result.snapshotPath}`,
    "",
    "## Totals",
    `- Entities: ${result.totals.entityCount}`,
    `- Relations: ${result.totals.relationCount}`,
    `- Records: ${result.totals.recordCount}`,
    "",
    "## Entity Kinds",
    ...(result.entityKinds.length > 0
      ? result.entityKinds.map((entry) => `- ${entry.kind}: ${entry.count}`)
      : ["- None"]),
    "",
    "## Relation Kinds",
    ...(result.relationKinds.length > 0
      ? result.relationKinds.map((entry) => `- ${entry.kind}: ${entry.count}`)
      : ["- None"]),
    "",
    "## Source Types",
    ...(result.sourceTypes.length > 0
      ? result.sourceTypes.map((entry) => `- ${entry.kind}: ${entry.count}`)
      : ["- None"]),
    "",
  ];
  return lines.join("\n");
}

export async function rebuildStructuredMemoryGraph(params: {
  workspaceDir: string;
}): Promise<MemoryGraphRebuildResult> {
  const generatedAt = new Date().toISOString();
  ensureDefaultSchema(params.workspaceDir);

  const builder = new GraphBuilder();
  collectCuratedPlaneNodes(params.workspaceDir, builder);
  collectCuratedTopicNodes(params.workspaceDir, builder);
  collectDailyNarrativeNodes(params.workspaceDir, builder);
  const knownProjectIds = collectProjectNodes(params.workspaceDir, builder);
  collectMeetingNodes(params.workspaceDir, builder, knownProjectIds);
  collectLearningNodes(params.workspaceDir, builder);
  collectCorpusNodes(params.workspaceDir, builder);
  collectRawOntologyGraph(params.workspaceDir, builder);

  const entities = [...builder.nodes.values()].toSorted((left, right) =>
    left.id.localeCompare(right.id),
  );
  const relations = [...builder.edges.values()].toSorted((left, right) =>
    left.id.localeCompare(right.id),
  );
  const records: GraphRecord[] = [...entities, ...relations];

  const snapshotPath = `${ONTOLOGY_SNAPSHOT_ROOT}/${generatedAt.slice(0, 10)}.json`;
  const artifactJsonPath = `${GRAPH_REBUILD_ARTIFACT_ROOT}/${generatedAt.slice(0, 10)}.json`;
  const artifactMdPath = `${GRAPH_REBUILD_ARTIFACT_ROOT}/${generatedAt.slice(0, 10)}.md`;
  const ledgerPath = `${GRAPH_REBUILD_LEDGER_ROOT}/${generatedAt.slice(0, 10)}.jsonl`;

  const result: MemoryGraphRebuildResult = {
    generatedAt,
    workspaceDir: params.workspaceDir,
    schemaPath: ONTOLOGY_SCHEMA_PATH,
    materializedPath: ONTOLOGY_MATERIALIZED_PATH,
    snapshotPath,
    artifactPaths: [artifactJsonPath, artifactMdPath],
    ledgerPaths: [ledgerPath],
    totals: {
      entityCount: entities.length,
      relationCount: relations.length,
      recordCount: records.length,
    },
    entityKinds: countKinds(entities),
    relationKinds: countKinds(relations),
    sourceTypes: countSourceTypes(records),
  };

  const snapshot = {
    generatedAt,
    schemaPath: result.schemaPath,
    materializedPath: result.materializedPath,
    totals: result.totals,
    entityKinds: result.entityKinds,
    relationKinds: result.relationKinds,
    sourceTypes: result.sourceTypes,
    entities,
    relations,
  };

  await writeFileWithinRoot({
    rootDir: params.workspaceDir,
    relativePath: ONTOLOGY_MATERIALIZED_PATH,
    data:
      records.map((record) => JSON.stringify(record)).join("\n") + (records.length > 0 ? "\n" : ""),
    encoding: "utf-8",
  });
  await writeFileWithinRoot({
    rootDir: params.workspaceDir,
    relativePath: snapshotPath,
    data: `${JSON.stringify(snapshot, null, 2)}\n`,
    encoding: "utf-8",
  });
  await writeFileWithinRoot({
    rootDir: params.workspaceDir,
    relativePath: artifactJsonPath,
    data: `${JSON.stringify(result, null, 2)}\n`,
    encoding: "utf-8",
  });
  await writeFileWithinRoot({
    rootDir: params.workspaceDir,
    relativePath: artifactMdPath,
    data: renderGraphRebuildMarkdown(result),
    encoding: "utf-8",
  });

  const line = `${JSON.stringify({
    type: "memory-graph-rebuild",
    createdAt: generatedAt,
    snapshotPath,
    materializedPath: ONTOLOGY_MATERIALIZED_PATH,
    totals: result.totals,
    entityKinds: result.entityKinds,
    relationKinds: result.relationKinds,
    sourceTypes: result.sourceTypes,
    artifactPaths: result.artifactPaths,
  })}\n`;

  await appendFileWithinRoot({
    rootDir: params.workspaceDir,
    relativePath: ledgerPath,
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
