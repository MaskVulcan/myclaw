import type { TemplateContext } from "../auto-reply/templating.js";
import { normalizeChatType } from "../channels/chat-type.js";
import type {
  MemoryLifecycleCandidateScope,
  MemoryLifecycleVisibility,
} from "../plugins/memory-state.js";
import {
  deriveSessionChatType,
  parseAgentSessionKey,
  resolveThreadParentSessionKey,
} from "../sessions/session-key-utils.js";

type ParsedSessionScope = {
  channelId?: string;
  peerKind?: "direct" | "group" | "channel";
  peerId?: string;
};

function trimToUndefined(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function parseScopedSessionKey(sessionKey: string | undefined): ParsedSessionScope | null {
  const parentSessionKey = resolveThreadParentSessionKey(sessionKey) ?? sessionKey;
  const rest = parseAgentSessionKey(parentSessionKey)?.rest;
  if (!rest) {
    return null;
  }
  const tokens = rest.split(":").filter(Boolean);
  if (tokens.length === 0) {
    return null;
  }

  const directIndex = tokens.findIndex((token) => token === "direct" || token === "dm");
  const groupIndex = tokens.findIndex((token) => token === "group" || token === "channel");
  const kindIndex = directIndex >= 0 ? directIndex : groupIndex;
  if (kindIndex < 0) {
    return null;
  }

  const peerKind = normalizeChatType(tokens[kindIndex]) ?? undefined;
  const peerId = trimToUndefined(tokens.slice(kindIndex + 1).join(":"));
  const channelId = kindIndex >= 1 ? trimToUndefined(tokens[0]) : undefined;
  return {
    channelId,
    peerKind,
    peerId,
  };
}

function resolveProviderId(
  sessionKey: string | undefined,
  sessionCtx?: Partial<TemplateContext>,
  parsed?: ParsedSessionScope | null,
): string | undefined {
  return (
    trimToUndefined(sessionCtx?.OriginatingChannel) ??
    trimToUndefined(sessionCtx?.Surface) ??
    trimToUndefined(sessionCtx?.Provider) ??
    parsed?.channelId ??
    trimToUndefined(parseAgentSessionKey(sessionKey)?.rest?.split(":")[0])
  );
}

function resolveSessionVisibility(params: {
  sessionKey?: string;
  sessionCtx?: Partial<TemplateContext>;
  projectId?: string;
  parsed?: ParsedSessionScope | null;
}): MemoryLifecycleVisibility {
  if (trimToUndefined(params.projectId)) {
    return "project";
  }
  const explicitChatType = normalizeChatType(params.sessionCtx?.ChatType);
  const parsedChatType = params.parsed?.peerKind;
  const derivedChatType =
    explicitChatType ??
    parsedChatType ??
    normalizeChatType(deriveSessionChatType(params.sessionKey) ?? undefined);
  if (derivedChatType === "direct") {
    return "private";
  }
  if (derivedChatType === "group" || derivedChatType === "channel") {
    return "group";
  }
  return "shared";
}

export function resolveMemoryLifecycleScope(params: {
  sessionKey?: string;
  sessionCtx?: Partial<TemplateContext>;
  projectId?: string;
}): MemoryLifecycleCandidateScope {
  const parsed = parseScopedSessionKey(params.sessionKey);
  const visibility = resolveSessionVisibility({
    sessionKey: params.sessionKey,
    sessionCtx: params.sessionCtx,
    projectId: params.projectId,
    parsed,
  });
  const channelId = resolveProviderId(params.sessionKey, params.sessionCtx, parsed);
  const peerId =
    trimToUndefined(params.sessionCtx?.OriginatingTo) ??
    trimToUndefined(params.sessionCtx?.NativeChannelId) ??
    trimToUndefined(params.sessionCtx?.SenderId) ??
    trimToUndefined(params.sessionCtx?.From) ??
    parsed?.peerId;

  const scope: MemoryLifecycleCandidateScope = {
    visibility,
    sessionKey: trimToUndefined(params.sessionKey),
  };
  if (channelId) {
    scope.channelId = channelId;
  }
  if (visibility === "private" && peerId) {
    scope.userId = peerId;
    scope.chatId = peerId;
  }
  if (visibility === "group" && peerId) {
    scope.chatId = peerId;
  }
  if (visibility === "project") {
    scope.projectId = trimToUndefined(params.projectId);
  }
  return scope;
}
