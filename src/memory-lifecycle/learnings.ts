import fs from "node:fs";
import path from "node:path";
import { parseWeixinDirectSessionScope } from "../agents/weixin-dm-scoped-memory.js";
import type {
  MemoryLifecycleCandidateScope,
  MemoryLifecycleCandidateType,
} from "../plugins/memory-state.js";
import { normalizeHyphenSlug } from "../shared/string-normalization.js";

export type MemoryLearningFileKind = "learning" | "error" | "feature_request";

function normalizePathToken(value: string | undefined, fallback: string): string {
  const slug = normalizeHyphenSlug(value);
  if (slug) {
    return slug.slice(0, 72);
  }
  return fallback;
}

export function resolveMemoryLearningFileKind(
  memoryType: MemoryLifecycleCandidateType,
): MemoryLearningFileKind {
  if (memoryType === "error") {
    return "error";
  }
  if (memoryType === "feature_request") {
    return "feature_request";
  }
  return "learning";
}

export function resolveMemoryLearningFileName(kind: MemoryLearningFileKind): string {
  switch (kind) {
    case "error":
      return "ERRORS.md";
    case "feature_request":
      return "FEATURE_REQUESTS.md";
    default:
      return "LEARNINGS.md";
  }
}

export function resolveScopedLearningsRootRelativePath(
  scope: MemoryLifecycleCandidateScope,
): string {
  if (scope.visibility === "project" && scope.projectId) {
    return `.learnings/projects/${normalizePathToken(scope.projectId, "project")}`;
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
    return `.learnings/users/${provider}${weixinNamespace ? `/${weixinNamespace}` : ""}/${subject}`;
  }
  if (scope.visibility === "group") {
    const provider = normalizePathToken(scope.channelId, "default");
    const subject = normalizePathToken(scope.chatId ?? scope.sessionKey, "shared-chat");
    return `.learnings/channels/${provider}/${subject}`;
  }
  return ".learnings";
}

export function buildScopedLearningsRelativePath(params: {
  scope: MemoryLifecycleCandidateScope;
  memoryType: MemoryLifecycleCandidateType;
}): string {
  const root = resolveScopedLearningsRootRelativePath(params.scope);
  const kind = resolveMemoryLearningFileKind(params.memoryType);
  return `${root}/${resolveMemoryLearningFileName(kind)}`;
}

export function isLearningsRelativePath(relativePath: string): boolean {
  const normalized = path.posix.normalize(relativePath.trim().replace(/\\/g, "/"));
  return /^\.learnings(?:\/(?:projects\/[^/]+|users\/[^/]+(?:\/[^/]+)?\/[^/]+|channels\/[^/]+\/[^/]+))?\/(?:LEARNINGS|ERRORS|FEATURE_REQUESTS)\.md$/u.test(
    normalized,
  );
}

function collectLearningRelativePathsInternal(params: {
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
      collectLearningRelativePathsInternal({
        workspaceDir: params.workspaceDir,
        currentAbsoluteDir: absolutePath,
        out: params.out,
      });
      continue;
    }
    if (!entry.isFile()) {
      continue;
    }
    const relativePath = path.relative(params.workspaceDir, absolutePath).replace(/\\/g, "/");
    if (isLearningsRelativePath(relativePath)) {
      params.out.push(relativePath);
    }
  }
}

export function listLearningsRelativePathsSync(workspaceDir: string): string[] {
  const rootDir = path.join(workspaceDir, ".learnings");
  const out: string[] = [];
  collectLearningRelativePathsInternal({
    workspaceDir,
    currentAbsoluteDir: rootDir,
    out,
  });
  return out.toSorted((left, right) => left.localeCompare(right));
}
