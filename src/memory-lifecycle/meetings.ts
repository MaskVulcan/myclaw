import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { parseWeixinDirectSessionScope } from "../agents/weixin-dm-scoped-memory.js";
import type {
  MemoryLifecycleCandidate,
  MemoryLifecycleCandidateScope,
} from "../plugins/memory-state.js";
import { normalizeHyphenSlug } from "../shared/string-normalization.js";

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

function resolveMeetingDateStamp(createdAt: string): string {
  const iso = createdAt.trim();
  const match = iso.match(/^(\d{4}-\d{2}-\d{2})/u);
  return match?.[1] ?? new Date(createdAt).toISOString().slice(0, 10);
}

function firstNonEmptyLine(text: string): string | undefined {
  for (const line of text.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (trimmed) {
      return trimmed;
    }
  }
  return undefined;
}

function getCandidateMetadataString(
  candidate: MemoryLifecycleCandidate,
  key: string,
): string | undefined {
  const value = candidate.metadata?.[key];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

export function resolveScopedMeetingRootRelativePath(scope: MemoryLifecycleCandidateScope): string {
  if (scope.visibility === "project" && scope.projectId) {
    return `memory/meetings/projects/${normalizePathToken(scope.projectId, "project")}`;
  }
  if (scope.visibility === "private") {
    const provider = normalizePathToken(scope.channelId, "default");
    const weixinNamespace =
      scope.channelId === "openclaw-weixin"
        ? normalizePathToken(parseWeixinDirectSessionScope(scope.sessionKey)?.accountId, "default")
        : undefined;
    const subject = normalizePathToken(
      scope.userId ?? scope.chatId ?? scope.sessionKey,
      "unknown-user",
    );
    return `memory/meetings/users/${provider}${weixinNamespace ? `/${weixinNamespace}` : ""}/${subject}`;
  }
  if (scope.visibility === "group") {
    const provider = normalizePathToken(scope.channelId, "default");
    const subject = normalizePathToken(scope.chatId ?? scope.sessionKey, "shared-chat");
    return `memory/meetings/channels/${provider}/${subject}`;
  }
  return "memory/meetings";
}

export function buildMeetingActionLogRelativePath(scope: MemoryLifecycleCandidateScope): string {
  return `${resolveScopedMeetingRootRelativePath(scope)}/action-items.jsonl`;
}

export function buildMeetingNoteRelativePath(candidate: MemoryLifecycleCandidate): string {
  const root = resolveScopedMeetingRootRelativePath(candidate.scope);
  const title =
    getCandidateMetadataString(candidate, "title") ??
    firstNonEmptyLine(candidate.text) ??
    candidate.source;
  const slug = normalizePathToken(title, "meeting");
  const suffix = buildShortHash(`${candidate.id}:${candidate.createdAt}:${candidate.source}`);
  return `${root}/${resolveMeetingDateStamp(candidate.createdAt)}-${slug.slice(0, 64)}-${suffix}.md`;
}

export function isMeetingActionLogRelativePath(relativePath: string): boolean {
  const normalized = path.posix.normalize(relativePath.trim().replace(/\\/g, "/"));
  return /^memory\/meetings(?:\/(?:projects\/[^/]+|users\/[^/]+(?:\/[^/]+)?\/[^/]+|channels\/[^/]+\/[^/]+))?\/action-items\.jsonl$/u.test(
    normalized,
  );
}

export function isMeetingNoteRelativePath(relativePath: string): boolean {
  const normalized = path.posix.normalize(relativePath.trim().replace(/\\/g, "/"));
  return (
    normalized.startsWith("memory/meetings/") &&
    normalized.toLowerCase().endsWith(".md") &&
    !normalized.toLowerCase().endsWith("/action-items.jsonl")
  );
}

function collectMeetingActionLogRelativePathsInternal(params: {
  workspaceDir: string;
  currentAbsoluteDir: string;
  out: string[];
}): void {
  if (!fs.existsSync(params.currentAbsoluteDir)) {
    return;
  }
  for (const entry of fs.readdirSync(params.currentAbsoluteDir, { withFileTypes: true })) {
    const absolutePath = path.join(params.currentAbsoluteDir, entry.name);
    if (entry.isDirectory()) {
      collectMeetingActionLogRelativePathsInternal({
        workspaceDir: params.workspaceDir,
        currentAbsoluteDir: absolutePath,
        out: params.out,
      });
      continue;
    }
    if (!entry.isFile() || entry.name !== "action-items.jsonl") {
      continue;
    }
    const relativePath = path.relative(params.workspaceDir, absolutePath).replace(/\\/g, "/");
    if (isMeetingActionLogRelativePath(relativePath)) {
      params.out.push(relativePath);
    }
  }
}

export function listMeetingActionLogRelativePathsSync(workspaceDir: string): string[] {
  const meetingsDir = path.join(workspaceDir, "memory", "meetings");
  const out: string[] = [];
  collectMeetingActionLogRelativePathsInternal({
    workspaceDir,
    currentAbsoluteDir: meetingsDir,
    out,
  });
  return out.toSorted((left, right) => left.localeCompare(right));
}

async function collectMeetingActionLogRelativePathsAsync(params: {
  workspaceDir: string;
  currentAbsoluteDir: string;
  out: string[];
}): Promise<void> {
  try {
    const entries = await fs.promises.readdir(params.currentAbsoluteDir, { withFileTypes: true });
    for (const entry of entries) {
      const absolutePath = path.join(params.currentAbsoluteDir, entry.name);
      if (entry.isDirectory()) {
        await collectMeetingActionLogRelativePathsAsync({
          workspaceDir: params.workspaceDir,
          currentAbsoluteDir: absolutePath,
          out: params.out,
        });
        continue;
      }
      if (!entry.isFile() || entry.name !== "action-items.jsonl") {
        continue;
      }
      const relativePath = path.relative(params.workspaceDir, absolutePath).replace(/\\/g, "/");
      if (isMeetingActionLogRelativePath(relativePath)) {
        params.out.push(relativePath);
      }
    }
  } catch {
    return;
  }
}

export async function listMeetingActionLogRelativePaths(workspaceDir: string): Promise<string[]> {
  const meetingsDir = path.join(workspaceDir, "memory", "meetings");
  const out: string[] = [];
  await collectMeetingActionLogRelativePathsAsync({
    workspaceDir,
    currentAbsoluteDir: meetingsDir,
    out,
  });
  return out.toSorted((left, right) => left.localeCompare(right));
}
