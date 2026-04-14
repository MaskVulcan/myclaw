import type { AssistantMessage } from "@mariozechner/pi-ai";
import { extractAssistantText } from "../../pi-embedded-utils.js";
import { isLikelyMutatingToolName } from "../../tool-mutation.js";
import type { EmbeddedRunAttemptResult } from "./types.js";

type IncompleteTurnAttempt = Pick<
  EmbeddedRunAttemptResult,
  | "assistantTexts"
  | "clientToolCall"
  | "didSendDeterministicApprovalPrompt"
  | "didSendViaMessagingTool"
  | "lastAssistant"
  | "lastToolError"
  | "successfulCronAdds"
  | "toolMetas"
  | "yieldDetected"
>;

type ReplayableReasoningSignature = {
  id: string;
  type: string;
};

type OpenAIThinkingBlock = {
  type?: unknown;
  thinkingSignature?: unknown;
};

// Allow one immediate continuation plus one follow-up continuation before we
// surface the existing incomplete-turn error path.
export const DEFAULT_REASONING_ONLY_RETRY_LIMIT = 2;
export const DEFAULT_EMPTY_RESPONSE_RETRY_LIMIT = 1;

export const REASONING_ONLY_RETRY_INSTRUCTION =
  "The previous assistant turn recorded reasoning but did not produce a user-visible answer. Continue from that partial turn and produce the visible answer now. Do not restate the reasoning or restart from scratch.";
export const EMPTY_RESPONSE_RETRY_INSTRUCTION =
  "The previous attempt did not produce a user-visible answer. Continue from the current state and produce the visible answer now. Do not restart from scratch.";

function parseReplayableReasoningSignature(
  value: unknown,
): ReplayableReasoningSignature | null {
  if (!value) {
    return null;
  }
  let candidate: { id?: unknown; type?: unknown } | null = null;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) {
      return null;
    }
    try {
      candidate = JSON.parse(trimmed) as { id?: unknown; type?: unknown };
    } catch {
      return null;
    }
  } else if (typeof value === "object") {
    candidate = value as { id?: unknown; type?: unknown };
  }
  if (!candidate) {
    return null;
  }
  const id = typeof candidate.id === "string" ? candidate.id : "";
  const type = typeof candidate.type === "string" ? candidate.type : "";
  if (!id.startsWith("rs_")) {
    return null;
  }
  if (type === "reasoning" || type.startsWith("reasoning.")) {
    return { id, type };
  }
  return null;
}

function hasVisibleAssistantAnswer(
  attempt: Pick<IncompleteTurnAttempt, "assistantTexts" | "lastAssistant">,
): boolean {
  if (attempt.assistantTexts.join("\n\n").trim().length > 0) {
    return true;
  }
  return attempt.lastAssistant
    ? extractAssistantText(attempt.lastAssistant).trim().length > 0
    : false;
}

function hasReplayableReasoningBlock(message: AssistantMessage | undefined): boolean {
  if (!message || !Array.isArray(message.content)) {
    return false;
  }
  return message.content.some((block) => {
    if (!block || typeof block !== "object") {
      return false;
    }
    const record = block as OpenAIThinkingBlock;
    return (
      record.type === "thinking" &&
      parseReplayableReasoningSignature(record.thinkingSignature) !== null
    );
  });
}

function isSafeTerminalAssistantStopReason(
  stopReason: AssistantMessage["stopReason"] | undefined,
): boolean {
  return stopReason === undefined || stopReason === "stop" || stopReason === "end_turn";
}

function isOpenAiContinuationCandidate(params: {
  provider?: string;
  modelId?: string;
}): boolean {
  const provider = params.provider?.trim().toLowerCase();
  return provider === "openai" || provider === "openai-codex";
}

function hasPotentialSideEffects(
  attempt: Pick<
    IncompleteTurnAttempt,
    "didSendViaMessagingTool" | "successfulCronAdds" | "toolMetas"
  >,
): boolean {
  return (
    attempt.didSendViaMessagingTool ||
    (attempt.successfulCronAdds ?? 0) > 0 ||
    attempt.toolMetas.some((entry) => isLikelyMutatingToolName(entry.toolName))
  );
}

function isIncompleteTerminalAssistantTurn(
  assistant: AssistantMessage | undefined,
  hasVisibleAssistantAnswerText: boolean,
): boolean {
  if (!assistant || hasVisibleAssistantAnswerText) {
    return false;
  }
  return assistant.stopReason === "toolUse" || assistant.stopReason === "error";
}

export function isReasoningOnlyAssistantTurn(message: AssistantMessage | undefined): boolean {
  if (!message || !isSafeTerminalAssistantStopReason(message.stopReason)) {
    return false;
  }
  if (extractAssistantText(message).trim().length > 0) {
    return false;
  }
  return hasReplayableReasoningBlock(message);
}

function isEmptyResponseAssistantTurn(params: {
  payloadCount: number;
  attempt: Pick<IncompleteTurnAttempt, "assistantTexts" | "lastAssistant">;
}): boolean {
  if (params.payloadCount !== 0 || hasVisibleAssistantAnswer(params.attempt)) {
    return false;
  }
  const assistant = params.attempt.lastAssistant;
  if (!assistant) {
    return true;
  }
  if (!isSafeTerminalAssistantStopReason(assistant.stopReason)) {
    return false;
  }
  if (isReasoningOnlyAssistantTurn(assistant)) {
    return false;
  }
  return true;
}

export function resolveReasoningOnlyRetryInstruction(params: {
  provider?: string;
  modelId?: string;
  aborted: boolean;
  timedOut: boolean;
  attempt: IncompleteTurnAttempt;
}): string | null {
  if (
    params.aborted ||
    params.timedOut ||
    params.attempt.clientToolCall ||
    params.attempt.yieldDetected ||
    params.attempt.didSendDeterministicApprovalPrompt ||
    params.attempt.lastToolError ||
    hasPotentialSideEffects(params.attempt)
  ) {
    return null;
  }
  if (
    !isOpenAiContinuationCandidate({
      provider: params.provider,
      modelId: params.modelId,
    })
  ) {
    return null;
  }
  if (hasVisibleAssistantAnswer(params.attempt)) {
    return null;
  }
  const assistant = params.attempt.lastAssistant;
  if (assistant?.stopReason === "error") {
    return null;
  }
  return isReasoningOnlyAssistantTurn(assistant) ? REASONING_ONLY_RETRY_INSTRUCTION : null;
}

export function resolveEmptyResponseRetryInstruction(params: {
  provider?: string;
  modelId?: string;
  payloadCount: number;
  aborted: boolean;
  timedOut: boolean;
  attempt: IncompleteTurnAttempt;
}): string | null {
  if (
    params.aborted ||
    params.timedOut ||
    params.attempt.clientToolCall ||
    params.attempt.yieldDetected ||
    params.attempt.didSendDeterministicApprovalPrompt ||
    params.attempt.lastToolError ||
    hasPotentialSideEffects(params.attempt)
  ) {
    return null;
  }
  if (
    !isOpenAiContinuationCandidate({
      provider: params.provider,
      modelId: params.modelId,
    })
  ) {
    return null;
  }
  return isEmptyResponseAssistantTurn({
    payloadCount: params.payloadCount,
    attempt: params.attempt,
  })
    ? EMPTY_RESPONSE_RETRY_INSTRUCTION
    : null;
}

export function resolveIncompleteTurnErrorText(params: {
  payloadCount: number;
  aborted: boolean;
  timedOut: boolean;
  attempt: IncompleteTurnAttempt;
}): string | null {
  if (
    params.aborted ||
    params.timedOut ||
    params.attempt.clientToolCall ||
    params.attempt.yieldDetected ||
    params.attempt.didSendDeterministicApprovalPrompt ||
    params.attempt.lastToolError
  ) {
    return null;
  }

  const hasVisibleAssistantAnswerText = hasVisibleAssistantAnswer(params.attempt);
  if (
    !isIncompleteTerminalAssistantTurn(
      params.attempt.lastAssistant,
      hasVisibleAssistantAnswerText,
    ) &&
    !isReasoningOnlyAssistantTurn(params.attempt.lastAssistant) &&
    !isEmptyResponseAssistantTurn({
      payloadCount: params.payloadCount,
      attempt: params.attempt,
    })
  ) {
    return null;
  }

  return hasPotentialSideEffects(params.attempt)
    ? "⚠️ Agent couldn't generate a response. Note: some tool actions may have already been executed — please verify before retrying."
    : "⚠️ Agent couldn't generate a response. Please try again.";
}
