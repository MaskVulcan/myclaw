import {
  buildCronNarrativeCaptureCandidate,
  buildDocumentIngestCaptureCandidate,
  buildDelegationNarrativeCaptureCandidate,
  buildDelegationPromotableCaptureCandidate,
  buildLearningCaptureCandidate,
  buildLearningPromotableCaptureCandidate,
  buildMeetingActionItemCaptureCandidate,
  buildMeetingNarrativeCaptureCandidate,
  buildPreCompactionFlushCandidate,
  buildProjectEventCaptureCandidate,
  buildToolOperationCaptureCandidate,
  buildSessionBoundaryCaptureCandidate,
  buildTurnNarrativeCaptureCandidate,
  buildWeixinScopedCaptureCandidate,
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
} from "../../../src/memory-lifecycle/capture-candidates.js";
import type {
  MemoryCaptureContext,
  MemoryLifecycleCandidate,
  MemoryCaptureProvider,
  MemoryLifecycleCandidateScope,
} from "../../../src/plugins/memory-state.js";

function readString(
  metadata: Record<string, unknown> | undefined,
  key: string,
): string | undefined {
  const value = metadata?.[key];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function readScope(
  metadata: Record<string, unknown> | undefined,
  key: string,
): MemoryLifecycleCandidateScope | null {
  const raw = metadata?.[key];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const record = raw as Record<string, unknown>;
  const visibility = record.visibility;
  if (
    visibility !== "private" &&
    visibility !== "shared" &&
    visibility !== "group" &&
    visibility !== "project"
  ) {
    return null;
  }
  const scope: MemoryLifecycleCandidateScope = {
    visibility,
  };
  if (typeof record.userId === "string" && record.userId.trim()) {
    scope.userId = record.userId.trim();
  }
  if (typeof record.channelId === "string" && record.channelId.trim()) {
    scope.channelId = record.channelId.trim();
  }
  if (typeof record.chatId === "string" && record.chatId.trim()) {
    scope.chatId = record.chatId.trim();
  }
  if (typeof record.projectId === "string" && record.projectId.trim()) {
    scope.projectId = record.projectId.trim();
  }
  if (typeof record.sessionKey === "string" && record.sessionKey.trim()) {
    scope.sessionKey = record.sessionKey.trim();
  }
  return scope;
}

function readStringList(metadata: Record<string, unknown> | undefined, key: string): string[] {
  const raw = metadata?.[key];
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw.map((value) => (typeof value === "string" ? value.trim() : "")).filter(Boolean);
}

function readLearningCategory(
  metadata: Record<string, unknown> | undefined,
): "learning" | "error" | "feature_request" | undefined {
  const raw = readString(metadata, "category");
  if (raw === "learning" || raw === "error" || raw === "feature_request") {
    return raw;
  }
  return undefined;
}

function readTurnNarrativeMemoryType(
  metadata: Record<string, unknown> | undefined,
): "preference" | "constraint" | "persona" | undefined {
  const raw = readString(metadata, "memoryType");
  if (raw === "preference" || raw === "constraint" || raw === "persona") {
    return raw;
  }
  return undefined;
}

type MeetingActionItemMetadata = {
  title: string;
  summary?: string;
  owner?: string;
  assignee?: string;
  status?: string;
  dueAt?: string;
  due?: string;
  projectId?: string;
  tags?: string[];
  metadata?: Record<string, unknown>;
};

function readMeetingActionItems(
  metadata: Record<string, unknown> | undefined,
): MeetingActionItemMetadata[] {
  const raw = metadata?.actionItems;
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw
    .map((entry) => {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
        return null;
      }
      const record = entry as Record<string, unknown>;
      const title = readString(record, "title");
      if (!title) {
        return null;
      }
      const tags = Array.isArray(record.tags)
        ? record.tags
            .map((value) => (typeof value === "string" ? value.trim() : ""))
            .filter(Boolean)
        : undefined;
      return {
        title,
        summary: readString(record, "summary"),
        owner: readString(record, "owner"),
        assignee: readString(record, "assignee"),
        status: readString(record, "status"),
        dueAt: readString(record, "dueAt"),
        due: readString(record, "due"),
        projectId: readString(record, "projectId"),
        tags,
        metadata:
          record.metadata && typeof record.metadata === "object" && !Array.isArray(record.metadata)
            ? (record.metadata as Record<string, unknown>)
            : undefined,
      } satisfies MeetingActionItemMetadata;
    })
    .filter((entry): entry is MeetingActionItemMetadata => entry !== null);
}

function captureSessionBoundaryCandidate(
  params: MemoryCaptureContext,
): ReturnType<typeof buildSessionBoundaryCaptureCandidate> | null {
  const sessionId = readString(params.metadata, "sessionId");
  const relativePath = readString(params.metadata, "relativePath");
  if (!sessionId || !relativePath) {
    return null;
  }
  return buildSessionBoundaryCaptureCandidate({
    id:
      readString(params.metadata, "candidateId") ??
      `${sessionId}:${(readString(params.metadata, "dateStamp") ?? params.nowMs ?? Date.now()).toString()}`,
    sessionId,
    sessionKey: params.sessionKey,
    agentId: params.agentId,
    workspaceDir: params.workspaceDir,
    createdAt:
      readString(params.metadata, "createdAt") ??
      new Date(params.nowMs ?? Date.now()).toISOString(),
    sessionContent: readString(params.metadata, "captureText"),
    commandSource: readString(params.metadata, "commandSource"),
    relativePath,
    title: readString(params.metadata, "title"),
  });
}

function captureWeixinScopedCandidate(params: MemoryCaptureContext) {
  const relativePath = readString(params.metadata, "relativePath");
  const captureText = readString(params.metadata, "captureText");
  if (!params.sessionKey || !relativePath || !captureText) {
    return null;
  }
  return buildWeixinScopedCaptureCandidate({
    id: readString(params.metadata, "candidateId"),
    sourceRef: readString(params.metadata, "sourceRef"),
    sessionKey: params.sessionKey,
    agentId: params.agentId,
    workspaceDir: params.workspaceDir,
    createdAt:
      readString(params.metadata, "createdAt") ??
      new Date(params.nowMs ?? Date.now()).toISOString(),
    captureText,
    relativePath,
    title: readString(params.metadata, "title"),
  });
}

function capturePreCompactionCandidates(params: MemoryCaptureContext) {
  const captureText = readString(params.metadata, "captureText");
  const flushPlanRelativePath = readString(params.metadata, "flushPlanRelativePath");
  const scope = readScope(params.metadata, "scope");
  if (!captureText || !flushPlanRelativePath || !scope) {
    return [];
  }
  const createdAt =
    readString(params.metadata, "createdAt") ?? new Date(params.nowMs ?? Date.now()).toISOString();
  const candidateId = readString(params.metadata, "candidateId");
  const sourceRef = readString(params.metadata, "sourceRef");
  const candidates: MemoryLifecycleCandidate[] = [];
  const narrativeCandidate = buildPreCompactionFlushCandidate({
    id: candidateId,
    sourceRef,
    sessionKey: params.sessionKey,
    agentId: params.agentId,
    workspaceDir: params.workspaceDir,
    createdAt,
    captureText,
    flushPlanRelativePath,
    scope,
    title: readString(params.metadata, "title"),
  });
  if (narrativeCandidate) {
    candidates.push(narrativeCandidate);
  }
  if (scope.visibility === "project" && scope.projectId) {
    const projectEventCandidate = buildProjectEventCaptureCandidate({
      id: candidateId ? `${candidateId}:project-event` : undefined,
      source: PRE_COMPACTION_FLUSH_SOURCE,
      sourceRef,
      sessionKey: params.sessionKey,
      agentId: params.agentId,
      workspaceDir: params.workspaceDir,
      createdAt,
      captureText,
      projectId: scope.projectId,
      title:
        readString(params.metadata, "projectEventTitle") ?? readString(params.metadata, "title"),
      evidence: [`Derived from pre-compaction project-bound capture for ${scope.projectId}.`],
      tags: ["pre-compaction"],
      metadata: {
        flushPlanRelativePath,
      },
    });
    if (projectEventCandidate) {
      candidates.push(projectEventCandidate);
    }
  }
  return candidates;
}

function pickDelegationMetadata(
  metadata: Record<string, unknown> | undefined,
  excludedKeys: string[],
): Record<string, unknown> {
  const excluded = new Set(excludedKeys);
  const picked: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(metadata ?? {})) {
    if (excluded.has(key)) {
      continue;
    }
    picked[key] = value;
  }
  return picked;
}

function captureDelegationCandidates(params: MemoryCaptureContext) {
  const scope = readScope(params.metadata, "scope");
  const captureText = readString(params.metadata, "captureText");
  if (!scope || !captureText) {
    return [];
  }

  const createdAt =
    readString(params.metadata, "createdAt") ?? new Date(params.nowMs ?? Date.now()).toISOString();
  const candidateId = readString(params.metadata, "candidateId");
  const sourceRef = readString(params.metadata, "sourceRef");
  const metadata = pickDelegationMetadata(params.metadata, [
    "candidateId",
    "captureText",
    "createdAt",
    "promotableText",
    "projectEventText",
    "projectEventTitle",
    "promotableTitle",
    "scope",
    "sourceRef",
    "title",
  ]);

  const evidence = [
    readString(params.metadata, "task")
      ? `Delegated task: ${readString(params.metadata, "task")}`
      : undefined,
    readString(params.metadata, "childSessionKey")
      ? `Child session: ${readString(params.metadata, "childSessionKey")}`
      : undefined,
    readString(params.metadata, "runId")
      ? `Run id: ${readString(params.metadata, "runId")}`
      : undefined,
    readString(params.metadata, "model")
      ? `Model: ${readString(params.metadata, "model")}`
      : undefined,
    readString(params.metadata, "outcome")
      ? `Outcome: ${readString(params.metadata, "outcome")}`
      : undefined,
  ].filter((value): value is string => Boolean(value));

  const tags = [
    readString(params.metadata, "outcome")
      ? `subagent-outcome/${readString(params.metadata, "outcome")}`
      : undefined,
    readString(params.metadata, "activeProjectId")
      ? `project/${readString(params.metadata, "activeProjectId")}`
      : undefined,
  ].filter((value): value is string => Boolean(value));

  const candidates: MemoryLifecycleCandidate[] = [];
  const narrativeCandidate = buildDelegationNarrativeCaptureCandidate({
    id: candidateId,
    sourceRef,
    sessionKey: params.sessionKey,
    agentId: params.agentId,
    workspaceDir: params.workspaceDir,
    createdAt,
    captureText,
    scope,
    title: readString(params.metadata, "title"),
    evidence,
    tags,
    metadata,
    confidence:
      readString(params.metadata, "outcome") === "ok"
        ? 0.84
        : readString(params.metadata, "outcome") === "error"
          ? 0.74
          : 0.72,
  });
  if (narrativeCandidate) {
    candidates.push(narrativeCandidate);
  }

  const promotableText = readString(params.metadata, "promotableText");
  if (promotableText) {
    const promotableCandidate = buildDelegationPromotableCaptureCandidate({
      id: candidateId ? `${candidateId}:promotable` : undefined,
      sourceRef,
      sessionKey: params.sessionKey,
      agentId: params.agentId,
      workspaceDir: params.workspaceDir,
      createdAt,
      captureText: promotableText,
      scope,
      title: readString(params.metadata, "promotableTitle") ?? readString(params.metadata, "title"),
      evidence,
      tags,
      metadata,
    });
    if (promotableCandidate) {
      candidates.push(promotableCandidate);
    }
  }

  if (scope.visibility === "project" && scope.projectId) {
    const projectEventCandidate = buildProjectEventCaptureCandidate({
      id: candidateId ? `${candidateId}:project-event` : undefined,
      source: DELEGATION_CAPTURE_SOURCE,
      sourceRef,
      sessionKey: params.sessionKey,
      agentId: params.agentId,
      workspaceDir: params.workspaceDir,
      createdAt,
      captureText:
        readString(params.metadata, "projectEventText") ??
        readString(params.metadata, "promotableText") ??
        captureText,
      projectId: scope.projectId,
      title:
        readString(params.metadata, "projectEventTitle") ?? readString(params.metadata, "title"),
      evidence,
      tags,
      metadata,
    });
    if (projectEventCandidate) {
      candidates.push(projectEventCandidate);
    }
  }

  return candidates;
}

function captureDocumentIngestCandidates(params: MemoryCaptureContext) {
  const scope = readScope(params.metadata, "scope");
  const captureText = readString(params.metadata, "captureText");
  const corpusId = readString(params.metadata, "corpusId");
  const documentId = readString(params.metadata, "documentId");
  if (!scope || !captureText || !corpusId || !documentId) {
    return [];
  }
  const createdAt =
    readString(params.metadata, "createdAt") ?? new Date(params.nowMs ?? Date.now()).toISOString();
  const candidateId = readString(params.metadata, "candidateId");
  const sourceRef = readString(params.metadata, "sourceRef");
  const metadata = pickDelegationMetadata(params.metadata, [
    "candidateId",
    "captureText",
    "corpusId",
    "createdAt",
    "documentId",
    "scope",
    "sourceRef",
    "title",
  ]);
  const evidence = [
    readString(params.metadata, "sourcePath")
      ? `Source path: ${readString(params.metadata, "sourcePath")}`
      : undefined,
    readString(params.metadata, "runDir")
      ? `Run dir: ${readString(params.metadata, "runDir")}`
      : undefined,
    readString(params.metadata, "backend")
      ? `Backend: ${readString(params.metadata, "backend")}`
      : undefined,
    readString(params.metadata, "mimeType")
      ? `MIME type: ${readString(params.metadata, "mimeType")}`
      : undefined,
  ].filter((value): value is string => Boolean(value));
  const tags = [
    readString(params.metadata, "backend")
      ? `backend/${readString(params.metadata, "backend")}`
      : undefined,
    readString(params.metadata, "mimeType")
      ? `mime/${readString(params.metadata, "mimeType")}`
      : undefined,
  ].filter((value): value is string => Boolean(value));

  const candidate = buildDocumentIngestCaptureCandidate({
    id: candidateId,
    sourceRef,
    sessionKey: params.sessionKey,
    agentId: params.agentId,
    workspaceDir: params.workspaceDir,
    createdAt,
    captureText,
    scope,
    corpusId,
    documentId,
    title: readString(params.metadata, "title"),
    evidence,
    tags,
    metadata,
  });
  return candidate ? [candidate] : [];
}

function captureMeetingCandidates(params: MemoryCaptureContext) {
  const scope = readScope(params.metadata, "scope");
  const captureText = readString(params.metadata, "captureText");
  if (!scope || !captureText) {
    return [];
  }
  const createdAt =
    readString(params.metadata, "createdAt") ?? new Date(params.nowMs ?? Date.now()).toISOString();
  const candidateId = readString(params.metadata, "candidateId");
  const sourceRef = readString(params.metadata, "sourceRef");
  const attendees = readStringList(params.metadata, "attendees");
  const decisions = readStringList(params.metadata, "decisions");
  const actionItems = readMeetingActionItems(params.metadata);
  const metadata = pickDelegationMetadata(params.metadata, [
    "actionItems",
    "attendees",
    "candidateId",
    "captureText",
    "createdAt",
    "decisions",
    "scope",
    "sourceRef",
    "title",
  ]);
  const tags = [
    ...(readStringList(params.metadata, "tags") ?? []),
    scope.projectId ? `project/${scope.projectId}` : undefined,
  ].filter((value): value is string => Boolean(value));
  const evidence = [
    attendees.length > 0 ? `Attendees: ${attendees.join(", ")}` : undefined,
    decisions.length > 0 ? `Decisions captured: ${String(decisions.length)}` : undefined,
    actionItems.length > 0 ? `Action items captured: ${String(actionItems.length)}` : undefined,
  ].filter((value): value is string => Boolean(value));

  const candidates: MemoryLifecycleCandidate[] = [];
  const narrativeCandidate = buildMeetingNarrativeCaptureCandidate({
    id: candidateId,
    sourceRef,
    sessionKey: params.sessionKey,
    agentId: params.agentId,
    workspaceDir: params.workspaceDir,
    createdAt,
    captureText,
    scope,
    title: readString(params.metadata, "title"),
    evidence,
    tags,
    metadata: {
      attendees,
      decisions,
      ...(metadata ?? {}),
    },
  });
  if (narrativeCandidate) {
    candidates.push(narrativeCandidate);
  }

  for (let index = 0; index < actionItems.length; index += 1) {
    const actionItem = actionItems[index]!;
    const actionItemScope =
      actionItem.projectId && scope.visibility !== "project"
        ? {
            visibility: "project" as const,
            projectId: actionItem.projectId,
            sessionKey: scope.sessionKey ?? params.sessionKey,
          }
        : scope;
    const actionItemCandidate = buildMeetingActionItemCaptureCandidate({
      id: `${candidateId ?? sourceRef ?? "meeting"}:action-item:${String(index + 1)}`,
      sourceRef,
      sessionKey: params.sessionKey,
      agentId: params.agentId,
      workspaceDir: params.workspaceDir,
      createdAt,
      captureText: actionItem.summary ?? actionItem.title,
      scope: actionItemScope,
      title: actionItem.title,
      evidence: [
        readString(params.metadata, "title")
          ? `Meeting: ${readString(params.metadata, "title")}`
          : undefined,
        actionItem.owner ? `Owner: ${actionItem.owner}` : undefined,
        actionItem.assignee ? `Assignee: ${actionItem.assignee}` : undefined,
        actionItem.status ? `Status: ${actionItem.status}` : undefined,
        (actionItem.dueAt ?? actionItem.due)
          ? `Due: ${actionItem.dueAt ?? actionItem.due}`
          : undefined,
      ].filter((value): value is string => Boolean(value)),
      tags: [...tags, ...(actionItem.tags ?? [])],
      metadata: {
        meetingId: candidateId,
        meetingTitle: readString(params.metadata, "title"),
        owner: actionItem.owner,
        assignee: actionItem.assignee,
        status: actionItem.status,
        dueAt: actionItem.dueAt,
        due: actionItem.due,
        projectId: actionItem.projectId ?? scope.projectId,
        ...(actionItem.metadata ?? {}),
      },
    });
    if (actionItemCandidate) {
      candidates.push(actionItemCandidate);
    }
  }

  if (scope.visibility === "project" && scope.projectId) {
    const projectEventCandidate = buildProjectEventCaptureCandidate({
      id: `${candidateId ?? sourceRef ?? "meeting"}:project-event`,
      source: MEETING_CAPTURE_SOURCE,
      sourceRef,
      sessionKey: params.sessionKey,
      agentId: params.agentId,
      workspaceDir: params.workspaceDir,
      createdAt,
      captureText,
      projectId: scope.projectId,
      title:
        readString(params.metadata, "projectEventTitle") ??
        `Meeting Update: ${readString(params.metadata, "title") ?? scope.projectId}`,
      evidence,
      tags,
      metadata,
    });
    if (projectEventCandidate) {
      candidates.push(projectEventCandidate);
    }
  }

  return candidates;
}

function captureLearningCandidates(params: MemoryCaptureContext) {
  const scope = readScope(params.metadata, "scope");
  const captureText = readString(params.metadata, "captureText");
  const category = readLearningCategory(params.metadata);
  if (!scope || !captureText || !category) {
    return [];
  }
  const createdAt =
    readString(params.metadata, "createdAt") ?? new Date(params.nowMs ?? Date.now()).toISOString();
  const candidateId = readString(params.metadata, "candidateId");
  const sourceRef = readString(params.metadata, "sourceRef");
  const tags = readStringList(params.metadata, "tags");
  const evidence = readStringList(params.metadata, "evidence");
  const metadata = pickDelegationMetadata(params.metadata, [
    "candidateId",
    "captureText",
    "category",
    "createdAt",
    "evidence",
    "promotableText",
    "scope",
    "sourceRef",
    "tags",
    "title",
  ]);
  const candidates: MemoryLifecycleCandidate[] = [];
  const learningCandidate = buildLearningCaptureCandidate({
    id: candidateId,
    source: LEARNING_CAPTURE_SOURCE,
    sourceRef,
    sessionKey: params.sessionKey,
    agentId: params.agentId,
    workspaceDir: params.workspaceDir,
    createdAt,
    captureText,
    scope,
    memoryType: category,
    title: readString(params.metadata, "title"),
    evidence,
    tags,
    metadata,
  });
  if (learningCandidate) {
    candidates.push(learningCandidate);
  }

  const promotableText = readString(params.metadata, "promotableText");
  if (promotableText) {
    const promotableCandidate = buildLearningPromotableCaptureCandidate({
      id: candidateId ? `${candidateId}:promotable` : undefined,
      source: LEARNING_CAPTURE_SOURCE,
      sourceRef,
      sessionKey: params.sessionKey,
      agentId: params.agentId,
      workspaceDir: params.workspaceDir,
      createdAt,
      captureText: promotableText,
      scope,
      title: readString(params.metadata, "title")
        ? `Promotable Learning: ${readString(params.metadata, "title")}`
        : "Promotable Learning",
      evidence,
      tags,
      metadata,
    });
    if (promotableCandidate) {
      candidates.push(promotableCandidate);
    }
  }

  if (scope.visibility === "project" && scope.projectId) {
    const projectEventCandidate = buildProjectEventCaptureCandidate({
      id: candidateId ? `${candidateId}:project-event` : undefined,
      source: LEARNING_CAPTURE_SOURCE,
      sourceRef,
      sessionKey: params.sessionKey,
      agentId: params.agentId,
      workspaceDir: params.workspaceDir,
      createdAt,
      captureText,
      projectId: scope.projectId,
      title:
        readString(params.metadata, "title") ??
        (category === "error"
          ? "Project Error Learning"
          : category === "feature_request"
            ? "Project Feature Request"
            : "Project Learning"),
      evidence,
      tags,
      metadata,
    });
    if (projectEventCandidate) {
      candidates.push(projectEventCandidate);
    }
  }

  return candidates;
}

function captureCronCandidates(params: MemoryCaptureContext) {
  const scope = readScope(params.metadata, "scope");
  const captureText = readString(params.metadata, "captureText");
  const status = readString(params.metadata, "status");
  if (!scope || !captureText || (status !== "ok" && status !== "error" && status !== "skipped")) {
    return [];
  }
  const createdAt =
    readString(params.metadata, "createdAt") ?? new Date(params.nowMs ?? Date.now()).toISOString();
  const candidateId = readString(params.metadata, "candidateId");
  const sourceRef = readString(params.metadata, "sourceRef");
  const tags = readStringList(params.metadata, "tags");
  const evidence = readStringList(params.metadata, "evidence");
  const metadata = pickDelegationMetadata(params.metadata, [
    "candidateId",
    "captureText",
    "createdAt",
    "evidence",
    "scope",
    "sourceRef",
    "status",
    "tags",
    "title",
  ]);
  const candidates: MemoryLifecycleCandidate[] = [];
  const narrativeCandidate = buildCronNarrativeCaptureCandidate({
    id: candidateId,
    sourceRef,
    sessionKey: params.sessionKey,
    agentId: params.agentId,
    workspaceDir: params.workspaceDir,
    createdAt,
    captureText,
    scope,
    title: readString(params.metadata, "title"),
    evidence,
    tags,
    metadata,
  });
  if (narrativeCandidate) {
    candidates.push(narrativeCandidate);
  }

  const errorText = readString(params.metadata, "error");
  if (errorText) {
    const errorCandidate = buildLearningCaptureCandidate({
      id: candidateId ? `${candidateId}:error` : undefined,
      source: CRON_CAPTURE_SOURCE,
      sourceRef,
      sessionKey: params.sessionKey,
      agentId: params.agentId,
      workspaceDir: params.workspaceDir,
      createdAt,
      captureText: readString(params.metadata, "errorCaptureText") ?? errorText,
      scope,
      memoryType: "error",
      title: readString(params.metadata, "title")
        ? `Cron Failure: ${readString(params.metadata, "title")}`
        : "Cron Failure",
      evidence,
      tags,
      metadata,
    });
    if (errorCandidate) {
      candidates.push(errorCandidate);
    }
  }

  if (scope.visibility === "project" && scope.projectId) {
    const projectEventCandidate = buildProjectEventCaptureCandidate({
      id: candidateId ? `${candidateId}:project-event` : undefined,
      source: CRON_CAPTURE_SOURCE,
      sourceRef,
      sessionKey: params.sessionKey,
      agentId: params.agentId,
      workspaceDir: params.workspaceDir,
      createdAt,
      captureText,
      projectId: scope.projectId,
      title:
        readString(params.metadata, "title") ??
        `Cron Update: ${readString(params.metadata, "jobId") ?? scope.projectId}`,
      evidence,
      tags,
      metadata,
    });
    if (projectEventCandidate) {
      candidates.push(projectEventCandidate);
    }
  }

  return candidates;
}

function captureTurnCandidates(params: MemoryCaptureContext) {
  const scope = readScope(params.metadata, "scope");
  if (!scope) {
    return [];
  }
  const createdAt =
    readString(params.metadata, "createdAt") ?? new Date(params.nowMs ?? Date.now()).toISOString();
  const candidateId = readString(params.metadata, "candidateId");
  const sourceRef = readString(params.metadata, "sourceRef");
  const tags = readStringList(params.metadata, "tags");
  const evidence = readStringList(params.metadata, "evidence");
  const metadata = pickDelegationMetadata(params.metadata, [
    "candidateId",
    "captureText",
    "category",
    "createdAt",
    "evidence",
    "learningText",
    "learningTitle",
    "memoryType",
    "projectEventText",
    "projectEventTitle",
    "promotableText",
    "promotableTitle",
    "scope",
    "sourceRef",
    "tags",
    "title",
  ]);

  const candidates: MemoryLifecycleCandidate[] = [];
  const captureText = readString(params.metadata, "captureText");
  const narrativeMemoryType = readTurnNarrativeMemoryType(params.metadata);
  if (captureText && narrativeMemoryType) {
    const narrativeCandidate = buildTurnNarrativeCaptureCandidate({
      id: candidateId,
      sourceRef,
      sessionKey: params.sessionKey,
      agentId: params.agentId,
      workspaceDir: params.workspaceDir,
      createdAt,
      captureText,
      scope,
      memoryType: narrativeMemoryType,
      title: readString(params.metadata, "title"),
      evidence,
      tags,
      metadata,
    });
    if (narrativeCandidate) {
      candidates.push(narrativeCandidate);
    }
  }

  const learningText = readString(params.metadata, "learningText");
  const category = readLearningCategory(params.metadata);
  if (learningText && category) {
    const learningCandidate = buildLearningCaptureCandidate({
      id: candidateId ? `${candidateId}:learning` : undefined,
      source: TURN_CAPTURE_SOURCE,
      sourceRef,
      sessionKey: params.sessionKey,
      agentId: params.agentId,
      workspaceDir: params.workspaceDir,
      createdAt,
      captureText: learningText,
      scope,
      memoryType: category,
      title: readString(params.metadata, "learningTitle"),
      evidence,
      tags,
      metadata,
    });
    if (learningCandidate) {
      candidates.push(learningCandidate);
    }
  }

  const promotableText = readString(params.metadata, "promotableText");
  if (promotableText) {
    const promotableCandidate = buildLearningPromotableCaptureCandidate({
      id: candidateId ? `${candidateId}:promotable` : undefined,
      source: TURN_CAPTURE_SOURCE,
      sourceRef,
      sessionKey: params.sessionKey,
      agentId: params.agentId,
      workspaceDir: params.workspaceDir,
      createdAt,
      captureText: promotableText,
      scope,
      title: readString(params.metadata, "promotableTitle"),
      evidence,
      tags,
      metadata,
    });
    if (promotableCandidate) {
      candidates.push(promotableCandidate);
    }
  }

  if (scope.visibility === "project" && scope.projectId) {
    const projectEventText =
      readString(params.metadata, "projectEventText") ??
      learningText ??
      promotableText ??
      captureText;
    if (projectEventText) {
      const projectEventCandidate = buildProjectEventCaptureCandidate({
        id: candidateId ? `${candidateId}:project-event` : undefined,
        source: TURN_CAPTURE_SOURCE,
        sourceRef,
        sessionKey: params.sessionKey,
        agentId: params.agentId,
        workspaceDir: params.workspaceDir,
        createdAt,
        captureText: projectEventText,
        projectId: scope.projectId,
        title:
          readString(params.metadata, "projectEventTitle") ?? readString(params.metadata, "title"),
        evidence,
        tags,
        metadata,
      });
      if (projectEventCandidate) {
        candidates.push(projectEventCandidate);
      }
    }
  }

  return candidates;
}

function captureToolCandidates(params: MemoryCaptureContext) {
  const scope = readScope(params.metadata, "scope");
  const captureText = readString(params.metadata, "captureText");
  if (!scope || !captureText) {
    return [];
  }
  const createdAt =
    readString(params.metadata, "createdAt") ?? new Date(params.nowMs ?? Date.now()).toISOString();
  const candidateId = readString(params.metadata, "candidateId");
  const sourceRef = readString(params.metadata, "sourceRef");
  const tags = readStringList(params.metadata, "tags");
  const evidence = readStringList(params.metadata, "evidence");
  const metadata = pickDelegationMetadata(params.metadata, [
    "candidateId",
    "captureText",
    "confidence",
    "createdAt",
    "evidence",
    "projectEventText",
    "projectEventTitle",
    "scope",
    "sourceRef",
    "tags",
    "title",
  ]);
  const candidates: MemoryLifecycleCandidate[] = [];
  const narrativeCandidate = buildToolOperationCaptureCandidate({
    id: candidateId,
    sourceRef,
    sessionKey: params.sessionKey,
    agentId: params.agentId,
    workspaceDir: params.workspaceDir,
    createdAt,
    captureText,
    scope,
    title: readString(params.metadata, "title"),
    evidence,
    tags,
    metadata,
    confidence:
      typeof params.metadata?.confidence === "number" ? params.metadata.confidence : undefined,
  });
  if (narrativeCandidate) {
    candidates.push(narrativeCandidate);
  }

  if (scope.visibility === "project" && scope.projectId) {
    const projectEventText = readString(params.metadata, "projectEventText") ?? captureText;
    const projectEventCandidate = buildProjectEventCaptureCandidate({
      id: candidateId ? `${candidateId}:project-event` : undefined,
      source: TOOL_CAPTURE_SOURCE,
      sourceRef,
      sessionKey: params.sessionKey,
      agentId: params.agentId,
      workspaceDir: params.workspaceDir,
      createdAt,
      captureText: projectEventText,
      projectId: scope.projectId,
      title:
        readString(params.metadata, "projectEventTitle") ?? readString(params.metadata, "title"),
      evidence,
      tags,
      metadata,
    });
    if (projectEventCandidate) {
      candidates.push(projectEventCandidate);
    }
  }
  return candidates;
}

export const builtInLifecycleCaptureProvider: MemoryCaptureProvider = {
  async capture(params) {
    switch (params.source) {
      case SESSION_BOUNDARY_SOURCE: {
        const candidate = captureSessionBoundaryCandidate(params);
        return candidate ? [candidate] : [];
      }
      case WEIXIN_SCOPED_CAPTURE_SOURCE: {
        const candidate = captureWeixinScopedCandidate(params);
        return candidate ? [candidate] : [];
      }
      case PRE_COMPACTION_FLUSH_SOURCE: {
        return capturePreCompactionCandidates(params);
      }
      case DELEGATION_CAPTURE_SOURCE: {
        return captureDelegationCandidates(params);
      }
      case DOCUMENT_INGEST_CAPTURE_SOURCE: {
        return captureDocumentIngestCandidates(params);
      }
      case MEETING_CAPTURE_SOURCE: {
        return captureMeetingCandidates(params);
      }
      case LEARNING_CAPTURE_SOURCE: {
        return captureLearningCandidates(params);
      }
      case CRON_CAPTURE_SOURCE: {
        return captureCronCandidates(params);
      }
      case TOOL_CAPTURE_SOURCE: {
        return captureToolCandidates(params);
      }
      case TURN_CAPTURE_SOURCE: {
        return captureTurnCandidates(params);
      }
      default:
        return [];
    }
  },
};
