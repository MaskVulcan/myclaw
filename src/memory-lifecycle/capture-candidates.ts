import crypto from "node:crypto";
import { parseWeixinDirectSessionScope } from "../agents/weixin-dm-scoped-memory.js";
import type {
  MemoryLifecycleCandidate,
  MemoryLifecycleCandidateScope,
} from "../plugins/memory-state.js";
import { resolveMemoryLifecycleScope } from "./scope.js";

const WEIXIN_PROVIDER_ID = "openclaw-weixin";
const SESSION_BOUNDARY_SOURCE = "openclaw-session-boundary-archive";
const WEIXIN_SCOPED_CAPTURE_SOURCE = "openclaw-weixin-scoped-capture";
const PRE_COMPACTION_FLUSH_SOURCE = "openclaw-pre-compaction-flush";
const DELEGATION_CAPTURE_SOURCE = "openclaw-delegation-capture";
const DOCUMENT_INGEST_CAPTURE_SOURCE = "openclaw-document-ingest-capture";
const MEETING_CAPTURE_SOURCE = "openclaw-meeting-capture";
const LEARNING_CAPTURE_SOURCE = "openclaw-learning-capture";
const CRON_CAPTURE_SOURCE = "openclaw-cron-capture";
const TURN_CAPTURE_SOURCE = "openclaw-turn-capture";
const TOOL_CAPTURE_SOURCE = "openclaw-tool-capture";

function trimToFallback(value: string | undefined, fallback: string): string {
  const trimmed = value?.trim();
  return trimmed ? trimmed : fallback;
}

function buildUtcSessionTitle(createdAt: string): string {
  const iso = createdAt.trim();
  const dateStr = iso.slice(0, 10) || new Date(createdAt).toISOString().slice(0, 10);
  const timeStr = iso.split("T")[1]?.split(".")[0] ?? "00:00:00";
  return `Session: ${dateStr} ${timeStr} UTC`;
}

export function buildSessionBoundaryCaptureCandidate(params: {
  id: string;
  sessionId: string;
  sessionKey?: string;
  agentId?: string;
  workspaceDir?: string;
  createdAt: string;
  sessionContent?: string;
  commandSource?: string;
  relativePath: string;
  title?: string;
}): MemoryLifecycleCandidate {
  const commandSource = trimToFallback(params.commandSource, "unknown");
  return {
    id: params.id,
    source: SESSION_BOUNDARY_SOURCE,
    sourceRef: params.sessionId,
    agentId: params.agentId,
    workspaceDir: params.workspaceDir,
    sessionKey: params.sessionKey,
    scope: resolveMemoryLifecycleScope({
      sessionKey: params.sessionKey,
    }),
    memoryType: "daily_note",
    durability: "session",
    sensitivity: "normal",
    confidence: 0.9,
    text: trimToFallback(params.sessionContent, "No conversation summary captured."),
    tags: ["session-memory", "session-boundary", `command/${commandSource}`],
    createdAt: params.createdAt,
    metadata: {
      relativePath: params.relativePath,
      title: trimToFallback(params.title, buildUtcSessionTitle(params.createdAt)),
      sessionId: params.sessionId,
      commandSource,
    },
  };
}

export function buildWeixinScopedCaptureCandidate(params: {
  id?: string;
  sourceRef?: string;
  sessionKey: string;
  agentId?: string;
  workspaceDir?: string;
  createdAt: string;
  captureText: string;
  relativePath: string;
  title?: string;
}): MemoryLifecycleCandidate | null {
  const scope = parseWeixinDirectSessionScope(params.sessionKey);
  const captureText = params.captureText.trim();
  if (!scope || !captureText) {
    return null;
  }
  return {
    id: params.id ?? crypto.randomUUID(),
    source: WEIXIN_SCOPED_CAPTURE_SOURCE,
    sourceRef: params.sourceRef,
    agentId: params.agentId,
    workspaceDir: params.workspaceDir,
    sessionKey: params.sessionKey,
    scope: {
      visibility: "private",
      userId: scope.peerId,
      channelId: WEIXIN_PROVIDER_ID,
      chatId: scope.peerId,
      sessionKey: params.sessionKey,
    },
    memoryType: "preference",
    durability: "durable",
    sensitivity: "private",
    confidence: 0.82,
    text: captureText,
    tags: ["weixin", "user-scope", "memory-capture"],
    createdAt: params.createdAt,
    metadata: {
      relativePath: params.relativePath,
      title: trimToFallback(params.title, "Weixin Durable User Memory"),
    },
  };
}

export function buildPreCompactionFlushCandidate(params: {
  id?: string;
  sourceRef?: string;
  sessionKey?: string;
  agentId?: string;
  workspaceDir?: string;
  createdAt: string;
  captureText: string;
  flushPlanRelativePath: string;
  scope: MemoryLifecycleCandidateScope;
  title?: string;
}): MemoryLifecycleCandidate | null {
  const captureText = params.captureText.trim();
  if (!captureText) {
    return null;
  }
  return {
    id: params.id ?? crypto.randomUUID(),
    source: PRE_COMPACTION_FLUSH_SOURCE,
    sourceRef: params.sourceRef,
    agentId: params.agentId,
    workspaceDir: params.workspaceDir,
    sessionKey: params.sessionKey,
    scope: params.scope,
    memoryType: "daily_note",
    durability: "durable",
    sensitivity: "normal",
    confidence: 0.78,
    text: captureText,
    evidence: [
      "Captured immediately before auto-compaction.",
      `Target daily note: ${params.flushPlanRelativePath}`,
    ],
    tags: ["memory-flush", "pre-compaction", "daily-note"],
    createdAt: params.createdAt,
    metadata: {
      title: trimToFallback(params.title, `Pre-Compaction Flush ${params.createdAt}`),
      flushPlanRelativePath: params.flushPlanRelativePath,
    },
  };
}

export function buildProjectEventCaptureCandidate(params: {
  id?: string;
  source: string;
  sourceRef?: string;
  sessionKey?: string;
  agentId?: string;
  workspaceDir?: string;
  createdAt: string;
  captureText: string;
  projectId: string;
  title?: string;
  evidence?: string[];
  tags?: string[];
  metadata?: Record<string, unknown>;
}): MemoryLifecycleCandidate | null {
  const captureText = params.captureText.trim();
  const projectId = params.projectId.trim();
  if (!captureText || !projectId) {
    return null;
  }
  return {
    id: params.id ?? crypto.randomUUID(),
    source: params.source,
    sourceRef: params.sourceRef,
    agentId: params.agentId,
    workspaceDir: params.workspaceDir,
    sessionKey: params.sessionKey,
    scope: {
      visibility: "project",
      projectId,
      sessionKey: params.sessionKey,
    },
    memoryType: "project_event",
    durability: "durable",
    sensitivity: "normal",
    confidence: 0.76,
    text: captureText,
    evidence: ["Captured as a project-scoped structured event.", ...(params.evidence ?? [])],
    tags: ["project-event", "structured-memory", ...(params.tags ?? [])],
    createdAt: params.createdAt,
    metadata: {
      title: trimToFallback(params.title, `Project Event: ${projectId}`),
      projectId,
      ...params.metadata,
    },
  };
}

export function buildDocumentIngestCaptureCandidate(params: {
  id?: string;
  sourceRef?: string;
  sessionKey?: string;
  agentId?: string;
  workspaceDir?: string;
  createdAt: string;
  captureText: string;
  scope: MemoryLifecycleCandidateScope;
  corpusId: string;
  documentId: string;
  title?: string;
  evidence?: string[];
  tags?: string[];
  metadata?: Record<string, unknown>;
  confidence?: number;
}): MemoryLifecycleCandidate | null {
  const captureText = params.captureText.trim();
  const corpusId = params.corpusId.trim();
  const documentId = params.documentId.trim();
  if (!captureText || !corpusId || !documentId) {
    return null;
  }
  return {
    id: params.id ?? crypto.randomUUID(),
    source: DOCUMENT_INGEST_CAPTURE_SOURCE,
    sourceRef: params.sourceRef,
    agentId: params.agentId,
    workspaceDir: params.workspaceDir,
    sessionKey: params.sessionKey,
    scope: params.scope,
    memoryType: "corpus_document",
    durability: "durable",
    sensitivity: params.scope.visibility === "private" ? "private" : "normal",
    confidence: params.confidence ?? 0.86,
    text: captureText,
    evidence: dedupeDefinedStrings([
      "Captured from a completed document ingest run.",
      ...(params.evidence ?? []),
    ]),
    tags: dedupeDefinedStrings(["document-ingest", "corpus", ...(params.tags ?? [])]),
    createdAt: params.createdAt,
    metadata: {
      title: trimToFallback(params.title, "Document Ingest"),
      corpusId,
      documentId,
      ...params.metadata,
    },
  };
}

export function buildMeetingNarrativeCaptureCandidate(params: {
  id?: string;
  sourceRef?: string;
  sessionKey?: string;
  agentId?: string;
  workspaceDir?: string;
  createdAt: string;
  captureText: string;
  scope: MemoryLifecycleCandidateScope;
  title?: string;
  evidence?: string[];
  tags?: string[];
  metadata?: Record<string, unknown>;
  confidence?: number;
}): MemoryLifecycleCandidate | null {
  const captureText = params.captureText.trim();
  if (!captureText) {
    return null;
  }
  const sensitivity = params.scope.visibility === "private" ? "private" : "normal";
  return {
    id: params.id ?? crypto.randomUUID(),
    source: MEETING_CAPTURE_SOURCE,
    sourceRef: params.sourceRef,
    agentId: params.agentId,
    workspaceDir: params.workspaceDir,
    sessionKey: params.sessionKey,
    scope: params.scope,
    memoryType: "meeting",
    durability: "durable",
    sensitivity,
    confidence: params.confidence ?? 0.86,
    text: captureText,
    evidence: dedupeDefinedStrings([
      "Captured from structured meeting notes.",
      ...(params.evidence ?? []),
    ]),
    tags: dedupeDefinedStrings(["meeting", "meeting-notes", ...(params.tags ?? [])]),
    createdAt: params.createdAt,
    metadata: {
      title: trimToFallback(params.title, "Meeting Notes"),
      ...params.metadata,
    },
  };
}

export function buildMeetingActionItemCaptureCandidate(params: {
  id?: string;
  sourceRef?: string;
  sessionKey?: string;
  agentId?: string;
  workspaceDir?: string;
  createdAt: string;
  captureText: string;
  scope: MemoryLifecycleCandidateScope;
  title?: string;
  evidence?: string[];
  tags?: string[];
  metadata?: Record<string, unknown>;
  confidence?: number;
}): MemoryLifecycleCandidate | null {
  const captureText = params.captureText.trim();
  if (!captureText) {
    return null;
  }
  const sensitivity = params.scope.visibility === "private" ? "private" : "normal";
  return {
    id: params.id ?? crypto.randomUUID(),
    source: MEETING_CAPTURE_SOURCE,
    sourceRef: params.sourceRef,
    agentId: params.agentId,
    workspaceDir: params.workspaceDir,
    sessionKey: params.sessionKey,
    scope: params.scope,
    memoryType: "action_item",
    durability: "durable",
    sensitivity,
    confidence: params.confidence ?? 0.83,
    text: captureText,
    evidence: dedupeDefinedStrings([
      "Extracted as a meeting follow-up action item.",
      ...(params.evidence ?? []),
    ]),
    tags: dedupeDefinedStrings(["meeting", "action-item", ...(params.tags ?? [])]),
    createdAt: params.createdAt,
    metadata: {
      title: trimToFallback(params.title, "Meeting Action Item"),
      ...params.metadata,
    },
  };
}

export function buildLearningCaptureCandidate(params: {
  id?: string;
  source: string;
  sourceRef?: string;
  sessionKey?: string;
  agentId?: string;
  workspaceDir?: string;
  createdAt: string;
  captureText: string;
  scope: MemoryLifecycleCandidateScope;
  memoryType: "learning" | "error" | "feature_request";
  title?: string;
  evidence?: string[];
  tags?: string[];
  metadata?: Record<string, unknown>;
  confidence?: number;
}): MemoryLifecycleCandidate | null {
  const captureText = params.captureText.trim();
  if (!captureText) {
    return null;
  }
  const sensitivity = params.scope.visibility === "private" ? "private" : "normal";
  return {
    id: params.id ?? crypto.randomUUID(),
    source: params.source,
    sourceRef: params.sourceRef,
    agentId: params.agentId,
    workspaceDir: params.workspaceDir,
    sessionKey: params.sessionKey,
    scope: params.scope,
    memoryType: params.memoryType,
    durability: "durable",
    sensitivity,
    confidence:
      params.confidence ??
      (params.memoryType === "error" ? 0.86 : params.memoryType === "feature_request" ? 0.8 : 0.82),
    text: captureText,
    evidence: dedupeDefinedStrings(params.evidence ?? []),
    tags: dedupeDefinedStrings([params.memoryType, "self-improvement", ...(params.tags ?? [])]),
    createdAt: params.createdAt,
    metadata: {
      title: trimToFallback(
        params.title,
        params.memoryType === "error"
          ? "Error Learning"
          : params.memoryType === "feature_request"
            ? "Feature Request"
            : "Learning",
      ),
      ...params.metadata,
    },
  };
}

export function buildLearningPromotableCaptureCandidate(params: {
  id?: string;
  source: string;
  sourceRef?: string;
  sessionKey?: string;
  agentId?: string;
  workspaceDir?: string;
  createdAt: string;
  captureText: string;
  scope: MemoryLifecycleCandidateScope;
  title?: string;
  evidence?: string[];
  tags?: string[];
  metadata?: Record<string, unknown>;
  confidence?: number;
}): MemoryLifecycleCandidate | null {
  const captureText = params.captureText.trim();
  if (!captureText) {
    return null;
  }
  return {
    id: params.id ?? crypto.randomUUID(),
    source: params.source,
    sourceRef: params.sourceRef,
    agentId: params.agentId,
    workspaceDir: params.workspaceDir,
    sessionKey: params.sessionKey,
    scope: params.scope,
    memoryType: "long_term_fact",
    durability: "promotable",
    sensitivity: params.scope.visibility === "private" ? "private" : "normal",
    confidence: params.confidence ?? 0.72,
    text: captureText,
    evidence: dedupeDefinedStrings([
      "Promotable learning extracted from a self-improvement capture.",
      ...(params.evidence ?? []),
    ]),
    tags: dedupeDefinedStrings(["learning-promotion", "self-improvement", ...(params.tags ?? [])]),
    createdAt: params.createdAt,
    metadata: {
      title: trimToFallback(params.title, "Promotable Learning"),
      ...params.metadata,
    },
  };
}

export function buildTurnNarrativeCaptureCandidate(params: {
  id?: string;
  sourceRef?: string;
  sessionKey?: string;
  agentId?: string;
  workspaceDir?: string;
  createdAt: string;
  captureText: string;
  scope: MemoryLifecycleCandidateScope;
  memoryType: "preference" | "constraint" | "persona";
  title?: string;
  evidence?: string[];
  tags?: string[];
  metadata?: Record<string, unknown>;
  confidence?: number;
}): MemoryLifecycleCandidate | null {
  const captureText = params.captureText.trim();
  if (!captureText) {
    return null;
  }
  const sensitivity = params.scope.visibility === "private" ? "private" : "normal";
  return {
    id: params.id ?? crypto.randomUUID(),
    source: TURN_CAPTURE_SOURCE,
    sourceRef: params.sourceRef,
    agentId: params.agentId,
    workspaceDir: params.workspaceDir,
    sessionKey: params.sessionKey,
    scope: params.scope,
    memoryType: params.memoryType,
    durability: "durable",
    sensitivity,
    confidence:
      params.confidence ??
      (params.memoryType === "constraint" ? 0.86 : params.memoryType === "persona" ? 0.8 : 0.83),
    text: captureText,
    evidence: dedupeDefinedStrings(params.evidence ?? []),
    tags: dedupeDefinedStrings(["turn-capture", ...(params.tags ?? [])]),
    createdAt: params.createdAt,
    metadata: {
      title: trimToFallback(
        params.title,
        params.memoryType === "constraint"
          ? "Turn Constraint Memory"
          : params.memoryType === "persona"
            ? "Turn Persona Memory"
            : "Turn Preference Memory",
      ),
      ...params.metadata,
    },
  };
}

export function buildToolOperationCaptureCandidate(params: {
  id?: string;
  sourceRef?: string;
  sessionKey?: string;
  agentId?: string;
  workspaceDir?: string;
  createdAt: string;
  captureText: string;
  scope: MemoryLifecycleCandidateScope;
  title?: string;
  evidence?: string[];
  tags?: string[];
  metadata?: Record<string, unknown>;
  confidence?: number;
}): MemoryLifecycleCandidate | null {
  const captureText = params.captureText.trim();
  if (!captureText) {
    return null;
  }
  const sensitivity = params.scope.visibility === "private" ? "private" : "normal";
  return {
    id: params.id ?? crypto.randomUUID(),
    source: TOOL_CAPTURE_SOURCE,
    sourceRef: params.sourceRef,
    agentId: params.agentId,
    workspaceDir: params.workspaceDir,
    sessionKey: params.sessionKey,
    scope: params.scope,
    memoryType: "safe_ops_event",
    durability: "durable",
    sensitivity,
    confidence: params.confidence ?? 0.78,
    text: captureText,
    evidence: dedupeDefinedStrings([
      "Captured from a successful tool result writeback.",
      ...(params.evidence ?? []),
    ]),
    tags: dedupeDefinedStrings(["tool-capture", ...(params.tags ?? [])]),
    createdAt: params.createdAt,
    metadata: {
      title: trimToFallback(params.title, "Tool Operation"),
      ...params.metadata,
    },
  };
}

export function buildCronNarrativeCaptureCandidate(params: {
  id?: string;
  sourceRef?: string;
  sessionKey?: string;
  agentId?: string;
  workspaceDir?: string;
  createdAt: string;
  captureText: string;
  scope: MemoryLifecycleCandidateScope;
  title?: string;
  evidence?: string[];
  tags?: string[];
  metadata?: Record<string, unknown>;
  confidence?: number;
}): MemoryLifecycleCandidate | null {
  const captureText = params.captureText.trim();
  if (!captureText) {
    return null;
  }
  const sensitivity = params.scope.visibility === "private" ? "private" : "normal";
  return {
    id: params.id ?? crypto.randomUUID(),
    source: CRON_CAPTURE_SOURCE,
    sourceRef: params.sourceRef,
    agentId: params.agentId,
    workspaceDir: params.workspaceDir,
    sessionKey: params.sessionKey,
    scope: params.scope,
    memoryType: "daily_note",
    durability: "durable",
    sensitivity,
    confidence: params.confidence ?? 0.78,
    text: captureText,
    evidence: dedupeDefinedStrings([
      "Captured from a completed cron job run.",
      ...(params.evidence ?? []),
    ]),
    tags: dedupeDefinedStrings(["cron", "automation", ...(params.tags ?? [])]),
    createdAt: params.createdAt,
    metadata: {
      title: trimToFallback(params.title, "Cron Run"),
      ...params.metadata,
    },
  };
}

export function buildDelegationNarrativeCaptureCandidate(params: {
  id?: string;
  sourceRef?: string;
  sessionKey?: string;
  agentId?: string;
  workspaceDir?: string;
  createdAt: string;
  captureText: string;
  scope: MemoryLifecycleCandidateScope;
  title?: string;
  evidence?: string[];
  tags?: string[];
  metadata?: Record<string, unknown>;
  confidence?: number;
}): MemoryLifecycleCandidate | null {
  const captureText = params.captureText.trim();
  if (!captureText) {
    return null;
  }
  return {
    id: params.id ?? crypto.randomUUID(),
    source: DELEGATION_CAPTURE_SOURCE,
    sourceRef: params.sourceRef,
    agentId: params.agentId,
    workspaceDir: params.workspaceDir,
    sessionKey: params.sessionKey,
    scope: params.scope,
    memoryType: "daily_note",
    durability: "durable",
    sensitivity: "normal",
    confidence: params.confidence ?? 0.84,
    text: captureText,
    evidence: dedupeDefinedStrings([
      "Captured from a completed delegated subagent run.",
      ...(params.evidence ?? []),
    ]),
    tags: dedupeDefinedStrings(["delegation", "subagent", ...(params.tags ?? [])]),
    createdAt: params.createdAt,
    metadata: {
      title: trimToFallback(params.title, "Delegation Result"),
      ...params.metadata,
    },
  };
}

export function buildDelegationPromotableCaptureCandidate(params: {
  id?: string;
  sourceRef?: string;
  sessionKey?: string;
  agentId?: string;
  workspaceDir?: string;
  createdAt: string;
  captureText: string;
  scope: MemoryLifecycleCandidateScope;
  title?: string;
  evidence?: string[];
  tags?: string[];
  metadata?: Record<string, unknown>;
  confidence?: number;
}): MemoryLifecycleCandidate | null {
  const captureText = params.captureText.trim();
  if (!captureText) {
    return null;
  }
  return {
    id: params.id ?? crypto.randomUUID(),
    source: DELEGATION_CAPTURE_SOURCE,
    sourceRef: params.sourceRef,
    agentId: params.agentId,
    workspaceDir: params.workspaceDir,
    sessionKey: params.sessionKey,
    scope: params.scope,
    memoryType: "long_term_fact",
    durability: "promotable",
    sensitivity: "normal",
    confidence: params.confidence ?? 0.68,
    text: captureText,
    evidence: dedupeDefinedStrings([
      "Promotable learning extracted from delegated subagent output.",
      ...(params.evidence ?? []),
    ]),
    tags: dedupeDefinedStrings([
      "delegation",
      "subagent",
      "workflow",
      "agent",
      ...(params.tags ?? []),
    ]),
    createdAt: params.createdAt,
    metadata: {
      title: trimToFallback(params.title, "Delegation Learning"),
      ...params.metadata,
    },
  };
}

function dedupeDefinedStrings(values: Array<string | undefined>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    const trimmed = value?.trim();
    if (!trimmed || seen.has(trimmed)) {
      continue;
    }
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

export {
  CRON_CAPTURE_SOURCE,
  DELEGATION_CAPTURE_SOURCE,
  DOCUMENT_INGEST_CAPTURE_SOURCE,
  LEARNING_CAPTURE_SOURCE,
  MEETING_CAPTURE_SOURCE,
  PRE_COMPACTION_FLUSH_SOURCE,
  SESSION_BOUNDARY_SOURCE,
  TOOL_CAPTURE_SOURCE,
  TURN_CAPTURE_SOURCE,
  WEIXIN_SCOPED_CAPTURE_SOURCE,
};
