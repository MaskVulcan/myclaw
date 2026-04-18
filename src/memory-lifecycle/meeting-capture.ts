import crypto from "node:crypto";
import type { OpenClawConfig } from "../config/config.js";
import type {
  MemoryLifecycleCandidate,
  MemoryLifecycleCandidateScope,
} from "../plugins/memory-state.js";
import {
  buildMeetingActionItemCaptureCandidate,
  buildMeetingNarrativeCaptureCandidate,
  buildProjectEventCaptureCandidate,
  MEETING_CAPTURE_SOURCE,
} from "./capture-candidates.js";
import { captureAndStageMemoryLifecycleCandidates } from "./capture.js";
import { resolveMemoryLifecycleScope } from "./scope.js";

export type MeetingActionItemInput = {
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

export type CaptureMeetingNotesToMemoryResult = {
  captured: boolean;
  skippedReason?: string;
  candidateCount: number;
  targetPaths: string[];
  actionItemCount: number;
};

function trimToUndefined(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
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

function resolveMeetingScope(params: {
  scope?: MemoryLifecycleCandidateScope;
  sessionKey?: string;
  activeProjectId?: string;
}): MemoryLifecycleCandidateScope {
  if (params.scope) {
    return params.scope;
  }
  if (params.activeProjectId?.trim()) {
    return resolveMemoryLifecycleScope({
      sessionKey: params.sessionKey,
      projectId: params.activeProjectId,
    });
  }
  return resolveMemoryLifecycleScope({
    sessionKey: params.sessionKey,
  });
}

function renderMeetingNarrativeText(params: {
  title: string;
  notes?: string;
  attendees?: string[];
  decisions?: string[];
  actionItems?: MeetingActionItemInput[];
}): string {
  return [
    `Meeting captured: ${params.title}`,
    params.attendees && params.attendees.length > 0
      ? `Attendees: ${params.attendees.join(", ")}`
      : undefined,
    params.decisions && params.decisions.length > 0 ? "" : undefined,
    params.decisions && params.decisions.length > 0 ? "Decisions:" : undefined,
    ...(params.decisions ?? []).map((decision) => `- ${decision}`),
    params.actionItems && params.actionItems.length > 0 ? "" : undefined,
    params.actionItems && params.actionItems.length > 0 ? "Action Items:" : undefined,
    ...(params.actionItems ?? []).map((item) => `- ${item.title}`),
    params.notes?.trim() ? "" : undefined,
    params.notes?.trim() ? "Notes:" : undefined,
    params.notes?.trim() ? params.notes.trim() : undefined,
  ]
    .filter((line): line is string => line !== undefined)
    .join("\n");
}

function renderProjectMeetingEventText(params: {
  title: string;
  notes?: string;
  decisions?: string[];
  actionItems?: MeetingActionItemInput[];
}): string {
  return [
    `Meeting update for "${params.title}".`,
    params.decisions && params.decisions.length > 0 ? "" : undefined,
    params.decisions && params.decisions.length > 0 ? "Decisions:" : undefined,
    ...(params.decisions ?? []).map((decision) => `- ${decision}`),
    params.actionItems && params.actionItems.length > 0 ? "" : undefined,
    params.actionItems && params.actionItems.length > 0 ? "Follow-up actions:" : undefined,
    ...(params.actionItems ?? []).map((item) => `- ${item.title}`),
    params.notes?.trim() ? "" : undefined,
    params.notes?.trim() ? params.notes.trim() : undefined,
  ]
    .filter((line): line is string => line !== undefined)
    .join("\n");
}

function resolveMeetingId(params: {
  sourceRef?: string;
  createdAt: string;
  title: string;
  sessionKey?: string;
}): string {
  if (params.sourceRef?.trim()) {
    return params.sourceRef.trim();
  }
  return `meeting-${crypto
    .createHash("sha1")
    .update(
      [params.createdAt, params.title, params.sessionKey ?? ""]
        .map((value) => value.trim())
        .join("\n"),
    )
    .digest("hex")
    .slice(0, 12)}`;
}

function normalizeActionItems(items?: MeetingActionItemInput[]): MeetingActionItemInput[] {
  return (items ?? [])
    .map((item) => ({
      ...item,
      title: item.title.trim(),
      summary: trimToUndefined(item.summary),
      owner: trimToUndefined(item.owner),
      assignee: trimToUndefined(item.assignee),
      status: trimToUndefined(item.status),
      dueAt: trimToUndefined(item.dueAt),
      due: trimToUndefined(item.due),
      projectId: trimToUndefined(item.projectId),
      tags: dedupeDefinedStrings(item.tags ?? []),
      metadata: item.metadata,
    }))
    .filter((item) => item.title);
}

function buildFallbackMeetingCandidates(params: {
  meetingId: string;
  title: string;
  narrativeText: string;
  createdAt: string;
  sourceRef?: string;
  sessionKey?: string;
  agentId?: string;
  workspaceDir?: string;
  scope: MemoryLifecycleCandidateScope;
  attendees?: string[];
  decisions?: string[];
  actionItems: MeetingActionItemInput[];
  tags?: string[];
  metadata?: Record<string, unknown>;
  projectState?: Record<string, unknown>;
}): MemoryLifecycleCandidate[] {
  const evidence = dedupeDefinedStrings([
    params.attendees && params.attendees.length > 0
      ? `Attendees: ${params.attendees.join(", ")}`
      : undefined,
    params.decisions && params.decisions.length > 0
      ? `Decisions captured: ${String(params.decisions.length)}`
      : undefined,
    params.actionItems.length > 0
      ? `Action items captured: ${String(params.actionItems.length)}`
      : undefined,
  ]);
  const tags = dedupeDefinedStrings(["meeting", ...(params.tags ?? [])]);
  const candidates: MemoryLifecycleCandidate[] = [];
  const narrativeCandidate = buildMeetingNarrativeCaptureCandidate({
    id: params.meetingId,
    sourceRef: params.sourceRef,
    sessionKey: params.sessionKey,
    agentId: params.agentId,
    workspaceDir: params.workspaceDir,
    createdAt: params.createdAt,
    captureText: params.narrativeText,
    scope: params.scope,
    title: params.title,
    evidence,
    tags,
    metadata: {
      meetingId: params.meetingId,
      attendees: params.attendees,
      decisions: params.decisions,
      ...params.metadata,
    },
  });
  if (narrativeCandidate) {
    candidates.push(narrativeCandidate);
  }

  for (let index = 0; index < params.actionItems.length; index += 1) {
    const actionItem = params.actionItems[index]!;
    const actionItemCandidate = buildMeetingActionItemCaptureCandidate({
      id: `${params.meetingId}:action-item:${String(index + 1)}`,
      sourceRef: params.sourceRef,
      sessionKey: params.sessionKey,
      agentId: params.agentId,
      workspaceDir: params.workspaceDir,
      createdAt: params.createdAt,
      captureText: actionItem.summary ?? actionItem.title,
      scope:
        actionItem.projectId && params.scope.visibility !== "project"
          ? {
              visibility: "project",
              projectId: actionItem.projectId,
              sessionKey: params.scope.sessionKey ?? params.sessionKey,
            }
          : params.scope,
      title: actionItem.title,
      evidence: dedupeDefinedStrings([
        `Meeting: ${params.title}`,
        actionItem.owner ? `Owner: ${actionItem.owner}` : undefined,
        actionItem.assignee ? `Assignee: ${actionItem.assignee}` : undefined,
        actionItem.status ? `Status: ${actionItem.status}` : undefined,
        (actionItem.dueAt ?? actionItem.due)
          ? `Due: ${actionItem.dueAt ?? actionItem.due}`
          : undefined,
      ]),
      tags: dedupeDefinedStrings(["meeting-action-item", ...(actionItem.tags ?? []), ...tags]),
      metadata: {
        meetingId: params.meetingId,
        meetingTitle: params.title,
        owner: actionItem.owner,
        assignee: actionItem.assignee,
        status: actionItem.status,
        dueAt: actionItem.dueAt,
        due: actionItem.due,
        projectId: actionItem.projectId ?? params.scope.projectId,
        ...actionItem.metadata,
      },
    });
    if (actionItemCandidate) {
      candidates.push(actionItemCandidate);
    }
  }

  if (params.scope.visibility === "project" && params.scope.projectId) {
    const projectEventCandidate = buildProjectEventCaptureCandidate({
      id: `${params.meetingId}:project-event`,
      source: MEETING_CAPTURE_SOURCE,
      sourceRef: params.sourceRef,
      sessionKey: params.sessionKey,
      agentId: params.agentId,
      workspaceDir: params.workspaceDir,
      createdAt: params.createdAt,
      captureText: renderProjectMeetingEventText({
        title: params.title,
        notes: params.metadata?.notes as string | undefined,
        decisions: params.decisions,
        actionItems: params.actionItems,
      }),
      projectId: params.scope.projectId,
      title: `Meeting Update: ${params.title}`,
      evidence,
      tags,
      metadata: {
        meetingId: params.meetingId,
        meetingTitle: params.title,
        decisions: params.decisions,
        projectState: params.projectState,
        ...params.metadata,
      },
    });
    if (projectEventCandidate) {
      candidates.push(projectEventCandidate);
    }
  }

  return candidates;
}

export async function captureMeetingNotesToMemory(params: {
  workspaceDir: string;
  cfg?: OpenClawConfig;
  agentId?: string;
  sessionKey?: string;
  activeProjectId?: string;
  nowMs?: number;
  title: string;
  notes?: string;
  attendees?: string[];
  decisions?: string[];
  actionItems?: MeetingActionItemInput[];
  sourceRef?: string;
  scope?: MemoryLifecycleCandidateScope;
  tags?: string[];
  metadata?: Record<string, unknown>;
  projectState?: Record<string, unknown>;
}): Promise<CaptureMeetingNotesToMemoryResult> {
  const title = params.title.trim();
  const notes = trimToUndefined(params.notes);
  const attendees = dedupeDefinedStrings(params.attendees ?? []);
  const decisions = dedupeDefinedStrings(params.decisions ?? []);
  const actionItems = normalizeActionItems(params.actionItems);
  if (!title || (!notes && decisions.length === 0 && actionItems.length === 0)) {
    return {
      captured: false,
      skippedReason: "empty-meeting-capture",
      candidateCount: 0,
      targetPaths: [],
      actionItemCount: 0,
    };
  }

  const nowMs = Number.isFinite(params.nowMs) ? (params.nowMs as number) : Date.now();
  const createdAt = new Date(nowMs).toISOString();
  const scope = resolveMeetingScope({
    scope: params.scope,
    sessionKey: params.sessionKey,
    activeProjectId: params.activeProjectId,
  });
  const meetingId = resolveMeetingId({
    sourceRef: params.sourceRef,
    createdAt,
    title,
    sessionKey: params.sessionKey,
  });
  const narrativeText = renderMeetingNarrativeText({
    title,
    notes,
    attendees,
    decisions,
    actionItems,
  });
  const serializedActionItems = actionItems.map((actionItem) => ({
    title: actionItem.title,
    ...(actionItem.summary ? { summary: actionItem.summary } : {}),
    ...(actionItem.owner ? { owner: actionItem.owner } : {}),
    ...(actionItem.assignee ? { assignee: actionItem.assignee } : {}),
    ...(actionItem.status ? { status: actionItem.status } : {}),
    ...(actionItem.dueAt ? { dueAt: actionItem.dueAt } : {}),
    ...(actionItem.due ? { due: actionItem.due } : {}),
    ...(actionItem.projectId ? { projectId: actionItem.projectId } : {}),
    ...(actionItem.tags && actionItem.tags.length > 0 ? { tags: actionItem.tags } : {}),
    ...(actionItem.metadata ? { metadata: actionItem.metadata } : {}),
  }));
  const fallbackCandidates = buildFallbackMeetingCandidates({
    meetingId,
    title,
    narrativeText,
    createdAt,
    sourceRef: params.sourceRef,
    sessionKey: params.sessionKey,
    agentId: params.agentId,
    workspaceDir: params.workspaceDir,
    scope,
    attendees,
    decisions,
    actionItems,
    tags: params.tags,
    metadata: {
      ...params.metadata,
      ...(notes ? { notes } : {}),
    },
    projectState: params.projectState,
  });
  const result = await captureAndStageMemoryLifecycleCandidates({
    cfg: params.cfg,
    agentId: params.agentId,
    workspaceDir: params.workspaceDir,
    sessionKey: params.sessionKey,
    source: MEETING_CAPTURE_SOURCE,
    reason: "meeting-capture",
    nowMs,
    metadata: {
      candidateId: meetingId,
      createdAt,
      sourceRef: params.sourceRef,
      title,
      captureText: narrativeText,
      scope,
      attendees,
      decisions,
      actionItems: serializedActionItems,
      tags: params.tags,
      ...(notes ? { notes } : {}),
      ...(params.projectState ? { projectState: params.projectState } : {}),
      ...params.metadata,
    },
    fallbackCandidates,
  });
  return {
    captured: result.staged.length > 0,
    skippedReason: result.staged.length === 0 ? "no-candidates-staged" : undefined,
    candidateCount: result.candidates.length,
    targetPaths: result.staged.map(
      (entry) => entry.persisted?.target.relativePath ?? entry.target.relativePath,
    ),
    actionItemCount: actionItems.length,
  };
}
