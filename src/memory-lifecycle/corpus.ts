import { parseWeixinDirectSessionScope } from "../agents/weixin-dm-scoped-memory.js";
import type { MemoryLifecycleCandidateScope } from "../plugins/memory-state.js";
import { normalizeHyphenSlug } from "../shared/string-normalization.js";

const DEFAULT_CORPUS_BASE_ID = "knowledge-base";

export type ParsedScopedMemoryCorpusId =
  | {
      kind: "shared";
      corpusId: string;
      baseId: string;
    }
  | {
      kind: "project";
      corpusId: string;
      baseId: string;
      projectId: string;
    }
  | {
      kind: "user";
      corpusId: string;
      baseId: string;
      provider: string;
      subject: string;
      namespace?: string;
    }
  | {
      kind: "channel";
      corpusId: string;
      baseId: string;
      provider: string;
      subject: string;
    };

function normalizeCorpusToken(value: string | undefined, fallback: string): string {
  return (normalizeHyphenSlug(value) || fallback).slice(0, 72);
}

export function normalizeMemoryCorpusBaseId(value?: string): string {
  return normalizeCorpusToken(value, DEFAULT_CORPUS_BASE_ID);
}

function normalizeScopedCorpusId(value?: string): string {
  const trimmed = value?.trim().toLowerCase() ?? "";
  if (!trimmed) {
    return DEFAULT_CORPUS_BASE_ID;
  }
  if (!trimmed.includes("--")) {
    return normalizeMemoryCorpusBaseId(trimmed);
  }
  return trimmed
    .split("--")
    .filter(Boolean)
    .map((segment, index) => normalizeCorpusToken(segment, index === 0 ? "scope" : "segment"))
    .join("--");
}

export function buildScopedMemoryCorpusId(params: {
  baseId?: string;
  scope: MemoryLifecycleCandidateScope;
}): string {
  const baseId = normalizeMemoryCorpusBaseId(params.baseId);
  if (params.scope.visibility === "project" && params.scope.projectId) {
    return `project--${normalizeCorpusToken(params.scope.projectId, "project")}--${baseId}`;
  }
  if (
    params.scope.visibility === "private" &&
    (params.scope.userId || params.scope.chatId || params.scope.sessionKey)
  ) {
    const provider = normalizeCorpusToken(params.scope.channelId, "private");
    const weixinScope = parseWeixinDirectSessionScope(params.scope.sessionKey);
    const namespace = normalizeCorpusToken(weixinScope?.accountId, "none");
    const subject = normalizeCorpusToken(
      params.scope.userId ?? params.scope.chatId ?? weixinScope?.peerId ?? params.scope.sessionKey,
      "user",
    );
    return `user--${provider}--${namespace}--${subject}--${baseId}`;
  }
  if (
    params.scope.visibility === "group" &&
    (params.scope.chatId || params.scope.sessionKey || params.scope.channelId)
  ) {
    const provider = normalizeCorpusToken(params.scope.channelId, "group");
    const subject = normalizeCorpusToken(params.scope.chatId ?? params.scope.sessionKey, "channel");
    return `channel--${provider}--${subject}--${baseId}`;
  }
  return baseId;
}

export function parseScopedMemoryCorpusId(corpusId: string): ParsedScopedMemoryCorpusId {
  const normalizedCorpusId = normalizeScopedCorpusId(corpusId);
  const segments = normalizedCorpusId.split("--").filter(Boolean);
  if (segments[0] === "project" && segments.length >= 3) {
    return {
      kind: "project",
      corpusId: normalizedCorpusId,
      projectId: segments[1] ?? "project",
      baseId: segments.slice(2).join("--") || DEFAULT_CORPUS_BASE_ID,
    };
  }
  if (segments[0] === "user" && segments.length >= 5) {
    const namespace = segments[2] === "none" ? undefined : segments[2];
    return {
      kind: "user",
      corpusId: normalizedCorpusId,
      provider: segments[1] ?? "private",
      namespace,
      subject: segments[3] ?? "user",
      baseId: segments.slice(4).join("--") || DEFAULT_CORPUS_BASE_ID,
    };
  }
  if (segments[0] === "channel" && segments.length >= 4) {
    return {
      kind: "channel",
      corpusId: normalizedCorpusId,
      provider: segments[1] ?? "group",
      subject: segments[2] ?? "channel",
      baseId: segments.slice(3).join("--") || DEFAULT_CORPUS_BASE_ID,
    };
  }
  return {
    kind: "shared",
    corpusId: normalizedCorpusId,
    baseId: normalizedCorpusId,
  };
}
