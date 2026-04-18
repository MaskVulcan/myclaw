import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { appendFileWithinRoot, writeFileWithinRoot } from "../infra/fs-safe.js";
import type { MemoryLifecycleCandidate } from "../plugins/memory-state.js";
import { normalizeHyphenSlug } from "../shared/string-normalization.js";
import { buildScopedMemoryCorpusId } from "./corpus.js";
import { buildScopedLearningsRelativePath } from "./learnings.js";
import {
  buildMeetingActionLogRelativePath,
  buildMeetingNoteRelativePath,
  isMeetingActionLogRelativePath,
  isMeetingNoteRelativePath,
} from "./meetings.js";

const MEMORY_ROOT_PREFIX = "memory/";
const LEARNINGS_ROOT_PREFIX = ".learnings/";
const MEMORY_STEWARD_LEDGER_PREFIX = "memory/steward/runs/";

export type MemoryLifecycleWriteTargetKind =
  | "daily_note"
  | "user_scope"
  | "group_scope"
  | "project_scope"
  | "meeting_note"
  | "project_event_log"
  | "project_state"
  | "meeting_action_log"
  | "ontology_graph"
  | "corpus_manifest"
  | "session_scope"
  | "candidate_inbox"
  | "learnings";

export type MemoryLifecycleWriteTarget = {
  kind: MemoryLifecycleWriteTargetKind;
  mode:
    | "narrative"
    | "candidate_note"
    | "structured_jsonl"
    | "structured_json"
    | "structured_corpus";
  relativePath: string;
};

export type PersistedMemoryLifecycleCandidateResult = {
  target: MemoryLifecycleWriteTarget;
  action: "append" | "write";
  absolutePath: string;
  ledgerRelativePath: string;
  auxiliaryRelativePaths: string[];
};

type CandidateMetadataStringKey =
  | "relativePath"
  | "title"
  | "sessionId"
  | "commandSource"
  | "documentId"
  | "excerpt"
  | "sourcePath";

function getCandidateMetadataString(
  candidate: MemoryLifecycleCandidate,
  key: CandidateMetadataStringKey,
): string | undefined {
  const value = candidate.metadata?.[key];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function getCandidateMetadataValue(candidate: MemoryLifecycleCandidate, key: string): unknown {
  return candidate.metadata?.[key];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function pickStructuredString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function truncateText(value: string, maxLength = 240): string {
  const normalized = value.replace(/\s+/g, " ").trim();
  if (normalized.length <= maxLength) {
    return normalized;
  }
  return `${normalized.slice(0, Math.max(1, maxLength - 1)).trimEnd()}...`;
}

function yamlString(value: string): string {
  return JSON.stringify(value);
}

function renderFrontmatter(fields: Array<[string, string | number | boolean | string[]]>): string {
  const lines = ["---"];
  for (const [key, value] of fields) {
    if (Array.isArray(value)) {
      lines.push(`${key}:`);
      for (const entry of value) {
        lines.push(`  - ${yamlString(entry)}`);
      }
      continue;
    }
    if (typeof value === "string") {
      lines.push(`${key}: ${yamlString(value)}`);
      continue;
    }
    lines.push(`${key}: ${String(value)}`);
  }
  lines.push("---", "");
  return lines.join("\n");
}

function normalizeWorkspaceRelativePath(relativePath: string): string {
  const normalized = path.posix.normalize(relativePath.trim().replace(/\\/g, "/"));
  if (!normalized || normalized === "." || normalized === "..") {
    throw new Error("invalid memory lifecycle relative path");
  }
  if (path.posix.isAbsolute(normalized) || normalized.startsWith("../")) {
    throw new Error("memory lifecycle path must stay within workspace");
  }
  if (!normalized.startsWith(MEMORY_ROOT_PREFIX) && !normalized.startsWith(LEARNINGS_ROOT_PREFIX)) {
    throw new Error("memory lifecycle path must stay under memory/ or .learnings/");
  }
  return normalized;
}

function buildShortHash(input: string): string {
  return crypto.createHash("sha1").update(input).digest("hex").slice(0, 10);
}

function normalizePathToken(value: string | undefined, fallback: string): string {
  const slug = normalizeHyphenSlug(value);
  if (slug) {
    return slug.slice(0, 72);
  }
  return fallback;
}

export function resolveMemoryLifecycleCandidateDateStamp(
  candidate: MemoryLifecycleCandidate,
): string {
  const iso = candidate.createdAt.trim();
  const match = iso.match(/^(\d{4}-\d{2}-\d{2})/u);
  return match?.[1] ?? new Date().toISOString().slice(0, 10);
}

function buildUserScopeRelativePath(candidate: MemoryLifecycleCandidate): string {
  const provider = normalizePathToken(candidate.scope.channelId, "default");
  const user = normalizePathToken(
    candidate.scope.userId ?? candidate.scope.chatId ?? candidate.sessionKey,
    "unknown-user",
  );
  return `memory/scopes/users/${provider}/${user}.md`;
}

function buildGroupScopeRelativePath(candidate: MemoryLifecycleCandidate): string {
  const provider = normalizePathToken(candidate.scope.channelId, "default");
  const chat = normalizePathToken(candidate.scope.chatId ?? candidate.sessionKey, "shared-chat");
  return `memory/scopes/channels/${provider}/${chat}.md`;
}

function buildProjectScopeRelativePath(candidate: MemoryLifecycleCandidate): string {
  return resolveMemoryLifecycleProjectScopeRelativePath(candidate.scope.projectId);
}

function resolveMemoryLifecycleStructuredProjectRoot(projectId?: string): string {
  const project = normalizePathToken(projectId, "project");
  return `memory/projects/${project}`;
}

function buildProjectEventLogRelativePath(candidate: MemoryLifecycleCandidate): string {
  const projectId =
    candidate.scope.projectId ??
    (typeof getCandidateMetadataValue(candidate, "projectId") === "string"
      ? String(getCandidateMetadataValue(candidate, "projectId"))
      : undefined);
  return `${resolveMemoryLifecycleStructuredProjectRoot(projectId)}/events.jsonl`;
}

function buildProjectStateRelativePath(candidate: MemoryLifecycleCandidate): string {
  const projectId =
    candidate.scope.projectId ??
    (typeof getCandidateMetadataValue(candidate, "projectId") === "string"
      ? String(getCandidateMetadataValue(candidate, "projectId"))
      : undefined);
  return `${resolveMemoryLifecycleStructuredProjectRoot(projectId)}/state.json`;
}

function buildSessionScopeRelativePath(candidate: MemoryLifecycleCandidate): string {
  return resolveMemoryLifecycleSessionScopeRelativePath(
    candidate.scope.sessionKey ?? candidate.sessionKey,
  );
}

export function resolveMemoryLifecycleProjectScopeRelativePath(projectId?: string): string {
  const project = normalizePathToken(projectId, "project");
  return `memory/scopes/projects/${project}.md`;
}

export function resolveMemoryLifecycleSessionScopeRelativePath(sessionKey?: string): string {
  const normalizedSessionKey = sessionKey?.trim() || "session";
  const base = normalizePathToken(normalizedSessionKey, "session");
  const suffix = buildShortHash(normalizedSessionKey);
  return `memory/scopes/sessions/${base}-${suffix}.md`;
}

function buildOntologyGraphRelativePath(): string {
  return "memory/ontology/graph.jsonl";
}

function buildCorpusManifestRelativePath(candidate: MemoryLifecycleCandidate): string {
  const baseCorpusId =
    (typeof getCandidateMetadataValue(candidate, "corpusId") === "string"
      ? String(getCandidateMetadataValue(candidate, "corpusId"))
      : undefined) ?? "knowledge-base";
  const corpusId = buildScopedMemoryCorpusId({
    baseId: baseCorpusId,
    scope: candidate.scope,
  });
  return `memory/corpus/${corpusId}/manifest.jsonl`;
}

function buildCandidateInboxRelativePath(candidate: MemoryLifecycleCandidate): string {
  const dateStamp = resolveMemoryLifecycleCandidateDateStamp(candidate);
  const title = resolveNarrativeEntryTitle(candidate);
  const textSeed = firstNonEmptyLine(candidate.text) ?? candidate.source;
  const base =
    normalizeHyphenSlug(title) ||
    normalizeHyphenSlug(textSeed) ||
    normalizeHyphenSlug(`${candidate.source}-${candidate.memoryType}`) ||
    "memory-candidate";
  const suffix = buildShortHash(`${candidate.id}:${candidate.createdAt}:${candidate.source}`);
  return `memory/inbox/${dateStamp}/${base.slice(0, 64)}-${suffix}.md`;
}

function buildLearningsRelativePath(candidate: MemoryLifecycleCandidate): string {
  return buildScopedLearningsRelativePath({
    scope: candidate.scope,
    memoryType: candidate.memoryType,
  });
}

function classifyTargetByRelativePath(relativePath: string): MemoryLifecycleWriteTarget {
  if (relativePath.startsWith("memory/inbox/")) {
    return {
      kind: "candidate_inbox",
      mode: "candidate_note",
      relativePath,
    };
  }
  if (relativePath.startsWith(".learnings/")) {
    return {
      kind: "learnings",
      mode: "narrative",
      relativePath,
    };
  }
  if (relativePath.startsWith("memory/scopes/users/")) {
    return {
      kind: "user_scope",
      mode: "narrative",
      relativePath,
    };
  }
  if (relativePath.startsWith("memory/scopes/channels/")) {
    return {
      kind: "group_scope",
      mode: "narrative",
      relativePath,
    };
  }
  if (relativePath.startsWith("memory/scopes/projects/")) {
    return {
      kind: "project_scope",
      mode: "narrative",
      relativePath,
    };
  }
  if (/^memory\/projects\/[^/]+\/events\.jsonl$/u.test(relativePath)) {
    return {
      kind: "project_event_log",
      mode: "structured_jsonl",
      relativePath,
    };
  }
  if (/^memory\/projects\/[^/]+\/state\.json$/u.test(relativePath)) {
    return {
      kind: "project_state",
      mode: "structured_json",
      relativePath,
    };
  }
  if (isMeetingActionLogRelativePath(relativePath)) {
    return {
      kind: "meeting_action_log",
      mode: "structured_jsonl",
      relativePath,
    };
  }
  if (isMeetingNoteRelativePath(relativePath)) {
    return {
      kind: "meeting_note",
      mode: "narrative",
      relativePath,
    };
  }
  if (relativePath === "memory/ontology/graph.jsonl") {
    return {
      kind: "ontology_graph",
      mode: "structured_jsonl",
      relativePath,
    };
  }
  if (/^memory\/corpus\/[^/]+\/manifest\.jsonl$/u.test(relativePath)) {
    return {
      kind: "corpus_manifest",
      mode: "structured_corpus",
      relativePath,
    };
  }
  if (relativePath.startsWith("memory/scopes/sessions/")) {
    return {
      kind: "session_scope",
      mode: "narrative",
      relativePath,
    };
  }
  return {
    kind: "daily_note",
    mode: "narrative",
    relativePath,
  };
}

export function resolveMemoryLifecycleWriteTarget(
  candidate: MemoryLifecycleCandidate,
): MemoryLifecycleWriteTarget {
  const explicitRelativePath = getCandidateMetadataString(candidate, "relativePath");
  if (explicitRelativePath) {
    return classifyTargetByRelativePath(normalizeWorkspaceRelativePath(explicitRelativePath));
  }

  if (
    candidate.memoryType === "learning" ||
    candidate.memoryType === "error" ||
    candidate.memoryType === "feature_request"
  ) {
    return classifyTargetByRelativePath(buildLearningsRelativePath(candidate));
  }

  if (candidate.durability === "promotable") {
    return classifyTargetByRelativePath(buildCandidateInboxRelativePath(candidate));
  }

  if (candidate.memoryType === "project_event" && candidate.scope.projectId) {
    return classifyTargetByRelativePath(buildProjectEventLogRelativePath(candidate));
  }

  if (candidate.memoryType === "meeting") {
    return classifyTargetByRelativePath(buildMeetingNoteRelativePath(candidate));
  }

  if (candidate.memoryType === "action_item") {
    return classifyTargetByRelativePath(buildMeetingActionLogRelativePath(candidate.scope));
  }

  if (candidate.memoryType === "ontology_entity" || candidate.memoryType === "ontology_relation") {
    return classifyTargetByRelativePath(buildOntologyGraphRelativePath());
  }

  if (candidate.memoryType === "corpus_document") {
    return classifyTargetByRelativePath(buildCorpusManifestRelativePath(candidate));
  }

  if (candidate.scope.visibility === "project" && candidate.scope.projectId) {
    return classifyTargetByRelativePath(buildProjectScopeRelativePath(candidate));
  }

  if (
    candidate.scope.visibility === "private" &&
    (candidate.scope.userId || candidate.scope.chatId || candidate.sessionKey)
  ) {
    return classifyTargetByRelativePath(buildUserScopeRelativePath(candidate));
  }

  if (
    candidate.scope.visibility === "group" &&
    (candidate.scope.channelId || candidate.scope.chatId || candidate.sessionKey)
  ) {
    return classifyTargetByRelativePath(buildGroupScopeRelativePath(candidate));
  }

  if (candidate.durability === "session" && (candidate.scope.sessionKey || candidate.sessionKey)) {
    return classifyTargetByRelativePath(buildSessionScopeRelativePath(candidate));
  }

  if (candidate.memoryType === "daily_note") {
    return classifyTargetByRelativePath(
      `memory/${resolveMemoryLifecycleCandidateDateStamp(candidate)}.md`,
    );
  }

  return classifyTargetByRelativePath(buildCandidateInboxRelativePath(candidate));
}

function resolveFileHeader(target: MemoryLifecycleWriteTarget): string {
  switch (target.kind) {
    case "daily_note":
      return "# Daily Memory";
    case "user_scope":
      return "# User Scoped Memory";
    case "group_scope":
      return "# Channel Scoped Memory";
    case "project_scope":
      return "# Project Scoped Memory";
    case "meeting_note":
      return "# Meeting Notes";
    case "project_event_log":
      return "# Project Events";
    case "project_state":
      return "# Project State";
    case "meeting_action_log":
      return "# Meeting Action Items";
    case "ontology_graph":
      return "# Ontology Graph";
    case "corpus_manifest":
      return "# Corpus Manifest";
    case "session_scope":
      return "# Session Scoped Memory";
    case "learnings":
      if (
        /\/ERRORS\.md$/iu.test(target.relativePath) ||
        /^\.learnings\/ERRORS\.md$/iu.test(target.relativePath)
      ) {
        return "# Errors";
      }
      if (
        /\/FEATURE_REQUESTS\.md$/iu.test(target.relativePath) ||
        /^\.learnings\/FEATURE_REQUESTS\.md$/iu.test(target.relativePath)
      ) {
        return "# Feature Requests";
      }
      return "# Learnings";
    case "candidate_inbox":
      return "# Memory Candidate";
  }
}

function firstNonEmptyLine(text: string): string | null {
  for (const line of text.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (trimmed) {
      return trimmed;
    }
  }
  return null;
}

function normalizeFactBullets(text: string): string[] {
  const lines = text
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) {
    return [];
  }

  const bullets = lines
    .map((line) =>
      line
        .replace(/^[-*]\s+/u, "")
        .replace(/^\d+\.\s+/u, "")
        .trim(),
    )
    .filter(Boolean);
  if (bullets.length > 1) {
    return dedupePreserveOrder(bullets);
  }

  return [text.replace(/\s+/g, " ").trim()].filter(Boolean);
}

function normalizeStructuredSummary(text: string, maxLength = 4_000): string {
  const normalized = text
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) =>
      line
        .replace(/^[-*]\s+/u, "")
        .replace(/^\d+\.\s+/u, "")
        .trim(),
    )
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  return truncateText(normalized || text, maxLength);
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

function resolveNarrativeEntryTitle(candidate: MemoryLifecycleCandidate): string {
  const explicitTitle = getCandidateMetadataString(candidate, "title");
  if (explicitTitle) {
    return explicitTitle;
  }
  const firstLine = firstNonEmptyLine(candidate.text);
  if (firstLine) {
    return firstLine.replace(/^[-*]\s+/u, "").slice(0, 96);
  }
  return `${candidate.source} ${candidate.memoryType}`.replace(/[-_]+/g, " ");
}

function renderNarrativeEntry(
  candidate: MemoryLifecycleCandidate,
  target: MemoryLifecycleWriteTarget,
): string {
  const lines = [
    `## ${resolveNarrativeEntryTitle(candidate)}`,
    "",
    `- **Captured At**: ${candidate.createdAt}`,
    `- **Source**: ${candidate.source}`,
    `- **Memory Type**: ${candidate.memoryType}`,
    `- **Durability**: ${candidate.durability}`,
    `- **Sensitivity**: ${candidate.sensitivity}`,
    `- **Confidence**: ${candidate.confidence.toFixed(2)}`,
    `- **Visibility**: ${candidate.scope.visibility}`,
  ];

  if (candidate.agentId) {
    lines.push(`- **Agent ID**: ${candidate.agentId}`);
  }
  if (candidate.sessionKey) {
    lines.push(`- **Session Key**: ${candidate.sessionKey}`);
  }
  if (candidate.scope.userId) {
    lines.push(`- **User ID**: ${candidate.scope.userId}`);
  }
  if (candidate.scope.channelId) {
    lines.push(`- **Channel ID**: ${candidate.scope.channelId}`);
  }
  if (candidate.scope.chatId) {
    lines.push(`- **Chat ID**: ${candidate.scope.chatId}`);
  }
  if (candidate.scope.projectId) {
    lines.push(`- **Project ID**: ${candidate.scope.projectId}`);
  }

  const sessionId = getCandidateMetadataString(candidate, "sessionId");
  if (sessionId) {
    lines.push(`- **Session ID**: ${sessionId}`);
  }

  const commandSource = getCandidateMetadataString(candidate, "commandSource");
  if (commandSource) {
    lines.push(`- **Source Trigger**: ${commandSource}`);
  }

  if (candidate.tags && candidate.tags.length > 0) {
    lines.push(`- **Tags**: ${candidate.tags.join(", ")}`);
  }

  lines.push("", "### Memory", "", candidate.text.trim());

  if (candidate.evidence && candidate.evidence.length > 0) {
    lines.push("", "### Evidence", ...candidate.evidence.map((item) => `- ${item}`));
  }

  if (target.kind === "daily_note") {
    lines.push("", "### Suggested Links", "- [[MEMORY]]");
  }

  lines.push("");
  return lines.join("\n");
}

export function renderMemoryLifecycleCandidateNote(candidate: MemoryLifecycleCandidate): string {
  const facts = normalizeFactBullets(candidate.text);
  const frontmatter = renderFrontmatter([
    ["type", "steward-memory-candidate"],
    ["source", candidate.source],
    ["candidate_id", candidate.id],
    ...(candidate.agentId ? ([["agent_id", candidate.agentId]] as const) : []),
    ...(candidate.sessionKey ? ([["session_key", candidate.sessionKey]] as const) : []),
    ["updated_at", candidate.createdAt],
    ["memory_type", candidate.memoryType],
    ["durability", candidate.durability],
    ["sensitivity", candidate.sensitivity],
    ["confidence", candidate.confidence],
    ["visibility", candidate.scope.visibility],
    [
      "tags",
      dedupePreserveOrder([
        "memory/inbox",
        "candidate/memory",
        `memory/${candidate.memoryType}`,
        ...(candidate.tags ?? []),
      ]),
    ],
  ]);
  const lines = [
    frontmatter.trimEnd(),
    `# ${resolveNarrativeEntryTitle(candidate)}`,
    "",
    "Generated by the unified memory lifecycle staging pipeline. Review before promoting into long-term memory.",
    "",
    "## Candidate Durable Facts",
    ...(facts.length > 0 ? facts.map((fact) => `- ${fact}`) : ["- No normalized facts extracted."]),
    "",
    "## Scope",
    `- Visibility: ${candidate.scope.visibility}`,
    ...(candidate.scope.userId ? [`- User: ${candidate.scope.userId}`] : []),
    ...(candidate.scope.channelId ? [`- Channel: ${candidate.scope.channelId}`] : []),
    ...(candidate.scope.chatId ? [`- Chat: ${candidate.scope.chatId}`] : []),
    ...(candidate.scope.projectId ? [`- Project: ${candidate.scope.projectId}`] : []),
    ...(candidate.sessionKey ? [`- Session Key: ${candidate.sessionKey}`] : []),
    "",
    "## Evidence",
    ...(candidate.evidence && candidate.evidence.length > 0
      ? candidate.evidence.map((item) => `- ${item}`)
      : ["- Captured automatically by the memory lifecycle pipeline."]),
    "",
    "## Suggested Links",
    "- [[MEMORY]]",
    "",
  ];
  return lines.join("\n");
}

async function persistNarrativeCandidate(params: {
  workspaceDir: string;
  candidate: MemoryLifecycleCandidate;
  target: MemoryLifecycleWriteTarget;
}): Promise<"append" | "write"> {
  const absolutePath = path.join(params.workspaceDir, params.target.relativePath);
  const entry = renderNarrativeEntry(params.candidate, params.target);
  const exists = await fs
    .access(absolutePath)
    .then(() => true)
    .catch(() => false);

  if (!exists) {
    const content = `${resolveFileHeader(params.target)}\n\n${entry}`.trimEnd() + "\n";
    await writeFileWithinRoot({
      rootDir: params.workspaceDir,
      relativePath: params.target.relativePath,
      data: content,
      encoding: "utf-8",
    });
    return "write";
  }

  await appendFileWithinRoot({
    rootDir: params.workspaceDir,
    relativePath: params.target.relativePath,
    data: `\n\n${entry}`.trimEnd() + "\n",
    encoding: "utf-8",
  });
  return "append";
}

async function persistCandidateNote(params: {
  workspaceDir: string;
  candidate: MemoryLifecycleCandidate;
  target: MemoryLifecycleWriteTarget;
}): Promise<"write"> {
  const content = renderMemoryLifecycleCandidateNote(params.candidate);
  await writeFileWithinRoot({
    rootDir: params.workspaceDir,
    relativePath: params.target.relativePath,
    data: content,
    encoding: "utf-8",
  });
  return "write";
}

function filterCandidateMetadata(
  candidate: MemoryLifecycleCandidate,
  excludedKeys: string[] = [],
): Record<string, unknown> {
  if (!isRecord(candidate.metadata)) {
    return {};
  }
  const excluded = new Set(excludedKeys);
  const filtered: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(candidate.metadata)) {
    if (excluded.has(key)) {
      continue;
    }
    filtered[key] = value;
  }
  return filtered;
}

function applyPreferredStructuredMetadata(
  target: Record<string, unknown>,
  metadata: Record<string, unknown>,
): void {
  const preferredKeys = [
    "status",
    "phase",
    "owner",
    "assignee",
    "dueAt",
    "due",
    "nextStep",
    "nextSteps",
    "blocker",
    "blockers",
    "decision",
    "decisions",
    "kind",
    "name",
    "from",
    "to",
    "subject",
    "object",
  ];
  for (const key of preferredKeys) {
    if (!(key in metadata) || key in target) {
      continue;
    }
    target[key] = metadata[key];
  }
}

function buildStructuredJsonLineRecord(params: {
  candidate: MemoryLifecycleCandidate;
  target: MemoryLifecycleWriteTarget;
}): Record<string, unknown> {
  const filteredMetadata = filterCandidateMetadata(params.candidate, [
    "relativePath",
    "title",
    "projectState",
  ]);
  const title = resolveNarrativeEntryTitle(params.candidate);
  const base: Record<string, unknown> = {
    id: params.candidate.id,
    type: params.candidate.memoryType,
    title,
    summary: normalizeStructuredSummary(params.candidate.text),
    text: params.candidate.text.trim(),
    createdAt: params.candidate.createdAt,
    updatedAt: params.candidate.createdAt,
    source: params.candidate.source,
    visibility: params.candidate.scope.visibility,
    sensitivity: params.candidate.sensitivity,
    confidence: params.candidate.confidence,
  };
  if (params.candidate.sourceRef) {
    base.sourceRef = params.candidate.sourceRef;
  }
  if (params.candidate.agentId) {
    base.agentId = params.candidate.agentId;
  }
  if (params.candidate.sessionKey) {
    base.sessionKey = params.candidate.sessionKey;
  }
  if (params.candidate.scope.projectId) {
    base.projectId = params.candidate.scope.projectId;
  }
  if (params.candidate.tags?.length) {
    base.tags = dedupePreserveOrder(params.candidate.tags);
  }
  if (params.candidate.evidence?.length) {
    base.evidence = dedupePreserveOrder(params.candidate.evidence);
  }
  applyPreferredStructuredMetadata(base, filteredMetadata);
  if (params.target.kind === "ontology_graph") {
    if (params.candidate.memoryType === "ontology_relation") {
      base.from =
        pickStructuredString(filteredMetadata.from) ??
        pickStructuredString(filteredMetadata.subject) ??
        base.from ??
        "unknown";
      base.to =
        pickStructuredString(filteredMetadata.to) ??
        pickStructuredString(filteredMetadata.object) ??
        base.to ??
        "unknown";
    }
    if (!base.kind) {
      base.kind =
        pickStructuredString(filteredMetadata.kind) ??
        (params.candidate.memoryType === "ontology_relation" ? "related_to" : "entity");
    }
  }
  if (Object.keys(filteredMetadata).length > 0) {
    base.metadata = filteredMetadata;
  }
  return base;
}

function buildProjectStateRecord(candidate: MemoryLifecycleCandidate): Record<string, unknown> {
  const title =
    getCandidateMetadataString(candidate, "title") ?? candidate.scope.projectId ?? "Project";
  const metadata = filterCandidateMetadata(candidate, ["relativePath", "title", "projectState"]);
  const record: Record<string, unknown> = {
    projectId: candidate.scope.projectId,
    title,
    summary: normalizeStructuredSummary(candidate.text),
    updatedAt: candidate.createdAt,
    lastEventId: candidate.id,
    lastSource: candidate.source,
  };
  const explicitProjectState = getCandidateMetadataValue(candidate, "projectState");
  if (isRecord(explicitProjectState)) {
    Object.assign(record, explicitProjectState);
  }
  applyPreferredStructuredMetadata(record, metadata);
  return record;
}

function resolveCorpusRelativePathRoot(target: MemoryLifecycleWriteTarget): string {
  return target.relativePath.replace(/\/manifest\.jsonl$/u, "");
}

function resolveCorpusDocumentTitle(candidate: MemoryLifecycleCandidate): string {
  return getCandidateMetadataString(candidate, "title") ?? resolveNarrativeEntryTitle(candidate);
}

function resolveCorpusDocumentId(candidate: MemoryLifecycleCandidate): string {
  const explicitId = getCandidateMetadataString(candidate, "documentId");
  if (explicitId) {
    return explicitId;
  }
  const title = resolveCorpusDocumentTitle(candidate);
  const titleSlug = normalizeHyphenSlug(title) || "document";
  const suffix = buildShortHash(`${candidate.id}:${candidate.createdAt}:${candidate.source}`);
  return `${titleSlug.slice(0, 48)}-${suffix}`;
}

function renderCorpusDocumentFrontmatter(
  candidate: MemoryLifecycleCandidate,
  target: MemoryLifecycleWriteTarget,
): string {
  const corpusId = path.posix.basename(resolveCorpusRelativePathRoot(target));
  return renderFrontmatter([
    ["type", "memory-corpus-document"],
    ["corpus_id", corpusId],
    ["document_id", resolveCorpusDocumentId(candidate)],
    ["source", candidate.source],
    ["created_at", candidate.createdAt],
    ["visibility", candidate.scope.visibility],
    ["sensitivity", candidate.sensitivity],
    ["confidence", candidate.confidence],
    ...(candidate.scope.projectId ? ([["project_id", candidate.scope.projectId]] as const) : []),
    ...(candidate.tags?.length ? ([["tags", dedupePreserveOrder(candidate.tags)]] as const) : []),
  ]);
}

function renderCorpusDocumentContent(params: {
  candidate: MemoryLifecycleCandidate;
  target: MemoryLifecycleWriteTarget;
  docContent: string;
}): string {
  const frontmatter = renderCorpusDocumentFrontmatter(params.candidate, params.target);
  const title = resolveCorpusDocumentTitle(params.candidate);
  const sourcePath = getCandidateMetadataString(params.candidate, "sourcePath");
  const lines = [frontmatter.trimEnd(), `# ${title}`, ""];
  if (sourcePath) {
    lines.push(`Source Path: ${sourcePath}`, "");
  }
  lines.push(params.docContent.trim(), "");
  return lines.join("\n");
}

function buildCorpusManifestRecord(params: {
  candidate: MemoryLifecycleCandidate;
  target: MemoryLifecycleWriteTarget;
  docRelativePath?: string;
}): Record<string, unknown> {
  const filteredMetadata = filterCandidateMetadata(params.candidate, [
    "corpusId",
    "docContent",
    "documentId",
    "excerpt",
    "relativePath",
    "title",
  ]);
  const corpusId = path.posix.basename(resolveCorpusRelativePathRoot(params.target));
  const record: Record<string, unknown> = {
    id: resolveCorpusDocumentId(params.candidate),
    type: "corpus_document",
    kind: "corpus_document",
    title: resolveCorpusDocumentTitle(params.candidate),
    summary: normalizeStructuredSummary(params.candidate.text),
    text: params.candidate.text.trim(),
    corpusId,
    createdAt: params.candidate.createdAt,
    updatedAt: params.candidate.createdAt,
    source: params.candidate.source,
    visibility: params.candidate.scope.visibility,
    sensitivity: params.candidate.sensitivity,
    confidence: params.candidate.confidence,
    provenanceLabel: pickStructuredString(filteredMetadata.provenanceLabel) ?? "corpus-document",
    sourceType: pickStructuredString(filteredMetadata.sourceType) ?? "structured-corpus-document",
  };
  if (params.candidate.scope.projectId) {
    record.projectId = params.candidate.scope.projectId;
  }
  if (params.candidate.tags?.length) {
    record.tags = dedupePreserveOrder(params.candidate.tags);
  }
  if (params.candidate.evidence?.length) {
    record.evidence = dedupePreserveOrder(params.candidate.evidence);
  }
  if (params.docRelativePath) {
    record.docPath = params.docRelativePath;
  }
  const sourcePath = getCandidateMetadataString(params.candidate, "sourcePath");
  if (sourcePath) {
    record.sourcePath = sourcePath;
  }
  const excerpt =
    getCandidateMetadataString(params.candidate, "excerpt") ??
    truncateText(normalizeStructuredSummary(params.candidate.text, 2_000), 2_000);
  if (excerpt) {
    record.excerpt = excerpt;
  }
  applyPreferredStructuredMetadata(record, filteredMetadata);
  if (Object.keys(filteredMetadata).length > 0) {
    record.metadata = filteredMetadata;
  }
  return record;
}

async function persistStructuredJsonLineCandidate(params: {
  workspaceDir: string;
  candidate: MemoryLifecycleCandidate;
  target: MemoryLifecycleWriteTarget;
}): Promise<{ action: "append" | "write"; auxiliaryRelativePaths: string[] }> {
  const absolutePath = path.join(params.workspaceDir, params.target.relativePath);
  const exists = await fs
    .access(absolutePath)
    .then(() => true)
    .catch(() => false);
  const record = buildStructuredJsonLineRecord(params);
  const line = `${JSON.stringify(record)}\n`;
  if (!exists) {
    await writeFileWithinRoot({
      rootDir: params.workspaceDir,
      relativePath: params.target.relativePath,
      data: line,
      encoding: "utf-8",
    });
  } else {
    await appendFileWithinRoot({
      rootDir: params.workspaceDir,
      relativePath: params.target.relativePath,
      data: line,
      encoding: "utf-8",
    });
  }

  const auxiliaryRelativePaths: string[] = [];
  if (params.target.kind === "project_event_log") {
    const stateRelativePath = buildProjectStateRelativePath(params.candidate);
    await writeFileWithinRoot({
      rootDir: params.workspaceDir,
      relativePath: stateRelativePath,
      data: `${JSON.stringify(buildProjectStateRecord(params.candidate), null, 2)}\n`,
      encoding: "utf-8",
    });
    auxiliaryRelativePaths.push(stateRelativePath);
  }

  return {
    action: exists ? "append" : "write",
    auxiliaryRelativePaths,
  };
}

async function persistStructuredCorpusCandidate(params: {
  workspaceDir: string;
  candidate: MemoryLifecycleCandidate;
  target: MemoryLifecycleWriteTarget;
}): Promise<{ action: "append" | "write"; auxiliaryRelativePaths: string[] }> {
  const absolutePath = path.join(params.workspaceDir, params.target.relativePath);
  const exists = await fs
    .access(absolutePath)
    .then(() => true)
    .catch(() => false);
  const docContent =
    (typeof getCandidateMetadataValue(params.candidate, "docContent") === "string"
      ? String(getCandidateMetadataValue(params.candidate, "docContent"))
      : undefined) ?? "";
  const corpusRoot = resolveCorpusRelativePathRoot(params.target);
  const documentId = resolveCorpusDocumentId(params.candidate);
  const docRelativePath = docContent.trim()
    ? `${corpusRoot}/docs/${normalizePathToken(documentId, "document")}.md`
    : undefined;
  if (docRelativePath && docContent.trim()) {
    await writeFileWithinRoot({
      rootDir: params.workspaceDir,
      relativePath: docRelativePath,
      data: renderCorpusDocumentContent({
        candidate: params.candidate,
        target: params.target,
        docContent,
      }),
      encoding: "utf-8",
    });
  }

  const record = buildCorpusManifestRecord({
    candidate: params.candidate,
    target: params.target,
    docRelativePath,
  });
  const line = `${JSON.stringify(record)}\n`;
  if (!exists) {
    await writeFileWithinRoot({
      rootDir: params.workspaceDir,
      relativePath: params.target.relativePath,
      data: line,
      encoding: "utf-8",
    });
  } else {
    await appendFileWithinRoot({
      rootDir: params.workspaceDir,
      relativePath: params.target.relativePath,
      data: line,
      encoding: "utf-8",
    });
  }

  return {
    action: exists ? "append" : "write",
    auxiliaryRelativePaths: docRelativePath ? [docRelativePath] : [],
  };
}

async function persistStructuredJsonCandidate(params: {
  workspaceDir: string;
  candidate: MemoryLifecycleCandidate;
  target: MemoryLifecycleWriteTarget;
}): Promise<{ action: "write"; auxiliaryRelativePaths: string[] }> {
  const record =
    params.target.kind === "project_state"
      ? buildProjectStateRecord(params.candidate)
      : buildStructuredJsonLineRecord(params);
  await writeFileWithinRoot({
    rootDir: params.workspaceDir,
    relativePath: params.target.relativePath,
    data: `${JSON.stringify(record, null, 2)}\n`,
    encoding: "utf-8",
  });
  return {
    action: "write",
    auxiliaryRelativePaths: [],
  };
}

async function appendMemoryLifecycleLedger(params: {
  workspaceDir: string;
  candidate: MemoryLifecycleCandidate;
  target: MemoryLifecycleWriteTarget;
  action: "append" | "write";
  auxiliaryRelativePaths: string[];
}): Promise<string> {
  const ledgerRelativePath = `${MEMORY_STEWARD_LEDGER_PREFIX}${resolveMemoryLifecycleCandidateDateStamp(params.candidate)}.jsonl`;
  const persistedAt = new Date().toISOString();
  const line = `${JSON.stringify({
    type: "memory-lifecycle-persist",
    persistedAt,
    action: params.action,
    target: params.target.relativePath,
    targetKind: params.target.kind,
    candidateId: params.candidate.id,
    source: params.candidate.source,
    memoryType: params.candidate.memoryType,
    durability: params.candidate.durability,
    sensitivity: params.candidate.sensitivity,
    confidence: params.candidate.confidence,
    scope: params.candidate.scope,
    sessionKey: params.candidate.sessionKey,
    agentId: params.candidate.agentId,
    auxiliaryTargets: params.auxiliaryRelativePaths,
  })}\n`;
  await appendFileWithinRoot({
    rootDir: params.workspaceDir,
    relativePath: ledgerRelativePath,
    data: line,
    encoding: "utf-8",
  });
  return ledgerRelativePath;
}

export async function persistMemoryLifecycleCandidateToTarget(params: {
  workspaceDir: string;
  candidate: MemoryLifecycleCandidate;
  target: MemoryLifecycleWriteTarget;
}): Promise<PersistedMemoryLifecycleCandidateResult> {
  let action: "append" | "write";
  let auxiliaryRelativePaths: string[] = [];
  if (params.target.mode === "candidate_note") {
    action = await persistCandidateNote({
      workspaceDir: params.workspaceDir,
      candidate: params.candidate,
      target: params.target,
    });
  } else if (params.target.mode === "structured_jsonl") {
    const result = await persistStructuredJsonLineCandidate({
      workspaceDir: params.workspaceDir,
      candidate: params.candidate,
      target: params.target,
    });
    action = result.action;
    auxiliaryRelativePaths = result.auxiliaryRelativePaths;
  } else if (params.target.mode === "structured_corpus") {
    const result = await persistStructuredCorpusCandidate({
      workspaceDir: params.workspaceDir,
      candidate: params.candidate,
      target: params.target,
    });
    action = result.action;
    auxiliaryRelativePaths = result.auxiliaryRelativePaths;
  } else if (params.target.mode === "structured_json") {
    const result = await persistStructuredJsonCandidate({
      workspaceDir: params.workspaceDir,
      candidate: params.candidate,
      target: params.target,
    });
    action = result.action;
    auxiliaryRelativePaths = result.auxiliaryRelativePaths;
  } else {
    action = await persistNarrativeCandidate({
      workspaceDir: params.workspaceDir,
      candidate: params.candidate,
      target: params.target,
    });
  }
  const ledgerRelativePath = await appendMemoryLifecycleLedger({
    workspaceDir: params.workspaceDir,
    candidate: params.candidate,
    target: params.target,
    action,
    auxiliaryRelativePaths,
  });
  return {
    target: params.target,
    action,
    absolutePath: path.join(params.workspaceDir, params.target.relativePath),
    ledgerRelativePath,
    auxiliaryRelativePaths,
  };
}

export async function persistMemoryLifecycleCandidate(params: {
  workspaceDir: string;
  candidate: MemoryLifecycleCandidate;
}): Promise<PersistedMemoryLifecycleCandidateResult> {
  const target = resolveMemoryLifecycleWriteTarget(params.candidate);
  return await persistMemoryLifecycleCandidateToTarget({
    workspaceDir: params.workspaceDir,
    candidate: params.candidate,
    target,
  });
}

export async function persistMemoryLifecycleCandidates(params: {
  workspaceDir: string;
  candidates: MemoryLifecycleCandidate[];
}): Promise<PersistedMemoryLifecycleCandidateResult[]> {
  const results: PersistedMemoryLifecycleCandidateResult[] = [];
  for (const candidate of params.candidates) {
    results.push(
      await persistMemoryLifecycleCandidate({
        workspaceDir: params.workspaceDir,
        candidate,
      }),
    );
  }
  return results;
}
