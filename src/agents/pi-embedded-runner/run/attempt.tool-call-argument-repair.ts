import type { StreamFn } from "@mariozechner/pi-agent-core";
import { streamSimple } from "@mariozechner/pi-ai";
import { normalizeProviderId } from "../../model-selection.js";
import { log } from "../logger.js";

function isToolCallBlockType(type: unknown): boolean {
  return type === "toolCall" || type === "toolUse" || type === "functionCall";
}

function extractTextBlocks(content: unknown): string[] {
  if (typeof content === "string") {
    const trimmed = content.trim();
    return trimmed ? [trimmed] : [];
  }
  if (!Array.isArray(content)) {
    return [];
  }
  const parts: string[] = [];
  for (const block of content) {
    if (!block || typeof block !== "object") {
      continue;
    }
    const text = (block as { text?: unknown }).text;
    if (typeof text === "string" && text.trim()) {
      parts.push(text.trim());
    }
  }
  return parts;
}

const BOOTSTRAP_TRUNCATION_WARNING_BLOCK_RE =
  /\n\n\[Bootstrap truncation warning\]\nSome workspace bootstrap files were truncated before injection\.\nTreat Project Context as partial and read the relevant files directly if details seem missing\.[\s\S]*$/;

function sanitizeToolCallBackfillText(text: string): string {
  return text.replace(BOOTSTRAP_TRUNCATION_WARNING_BLOCK_RE, "").trim();
}

function extractLatestUserMessageText(messages: unknown): string | undefined {
  if (!Array.isArray(messages)) {
    return undefined;
  }
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (!message || typeof message !== "object") {
      continue;
    }
    if ((message as { role?: unknown }).role !== "user") {
      continue;
    }
    const text = sanitizeToolCallBackfillText(
      extractTextBlocks((message as { content?: unknown }).content)
        .join("\n")
        .trim(),
    );
    if (text) {
      return text;
    }
  }
  return undefined;
}

function extractBalancedJsonPrefix(raw: string): string | null {
  let start = 0;
  while (start < raw.length && /\s/.test(raw[start] ?? "")) {
    start += 1;
  }
  const startChar = raw[start];
  if (startChar !== "{" && startChar !== "[") {
    return null;
  }

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < raw.length; i += 1) {
    const char = raw[i];
    if (char === undefined) {
      break;
    }
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (char === "\\") {
        escaped = true;
      } else if (char === '"') {
        inString = false;
      }
      continue;
    }
    if (char === '"') {
      inString = true;
      continue;
    }
    if (char === "{" || char === "[") {
      depth += 1;
      continue;
    }
    if (char === "}" || char === "]") {
      depth -= 1;
      if (depth === 0) {
        return raw.slice(start, i + 1);
      }
    }
  }
  return null;
}

const MAX_TOOLCALL_REPAIR_BUFFER_CHARS = 64_000;
const MAX_TOOLCALL_REPAIR_TRAILING_CHARS = 3;
const TOOLCALL_REPAIR_ALLOWED_TRAILING_RE = /^[^\s{}[\]":,\\]{1,3}$/;

function shouldAttemptMalformedToolCallRepair(partialJson: string, delta: string): boolean {
  if (/[}\]]/.test(delta)) {
    return true;
  }
  const trimmedDelta = delta.trim();
  return (
    trimmedDelta.length > 0 &&
    trimmedDelta.length <= MAX_TOOLCALL_REPAIR_TRAILING_CHARS &&
    /[}\]]/.test(partialJson)
  );
}

type ToolCallArgumentRepair = {
  args: Record<string, unknown>;
  trailingSuffix: string;
};

type InferredToolCallRepair = {
  toolName?: string;
  args: Record<string, unknown>;
};

function tryParseMalformedToolCallArguments(raw: string): ToolCallArgumentRepair | undefined {
  if (!raw.trim()) {
    return undefined;
  }
  try {
    JSON.parse(raw);
    return undefined;
  } catch {
    const jsonPrefix = extractBalancedJsonPrefix(raw);
    if (!jsonPrefix) {
      return undefined;
    }
    const suffix = raw.slice(raw.indexOf(jsonPrefix) + jsonPrefix.length).trim();
    if (
      suffix.length === 0 ||
      suffix.length > MAX_TOOLCALL_REPAIR_TRAILING_CHARS ||
      !TOOLCALL_REPAIR_ALLOWED_TRAILING_RE.test(suffix)
    ) {
      return undefined;
    }
    try {
      const parsed = JSON.parse(jsonPrefix) as unknown;
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? { args: parsed as Record<string, unknown>, trailingSuffix: suffix }
        : undefined;
    } catch {
      return undefined;
    }
  }
}

function repairToolCallArgumentsInMessage(
  message: unknown,
  contentIndex: number,
  repairedArgs: Record<string, unknown>,
): void {
  if (!message || typeof message !== "object") {
    return;
  }
  const content = (message as { content?: unknown }).content;
  if (!Array.isArray(content)) {
    return;
  }
  const block = content[contentIndex];
  if (!block || typeof block !== "object") {
    return;
  }
  const typedBlock = block as { type?: unknown; arguments?: unknown };
  if (!isToolCallBlockType(typedBlock.type)) {
    return;
  }
  typedBlock.arguments = repairedArgs;
}

function repairToolCallNameInMessage(
  message: unknown,
  contentIndex: number,
  repairedName: string,
): void {
  if (!message || typeof message !== "object") {
    return;
  }
  const content = (message as { content?: unknown }).content;
  if (!Array.isArray(content)) {
    return;
  }
  const block = content[contentIndex];
  if (!block || typeof block !== "object") {
    return;
  }
  const typedBlock = block as { type?: unknown; name?: unknown };
  if (!isToolCallBlockType(typedBlock.type)) {
    return;
  }
  typedBlock.name = repairedName;
}

function readToolCallBlock(
  message: unknown,
  contentIndex: number,
): Record<string, unknown> | undefined {
  if (!message || typeof message !== "object") {
    return undefined;
  }
  const content = (message as { content?: unknown }).content;
  if (!Array.isArray(content)) {
    return undefined;
  }
  const block = content[contentIndex];
  return block && typeof block === "object" ? (block as Record<string, unknown>) : undefined;
}

function readToolCallNameFromMessage(message: unknown, contentIndex: number): string | undefined {
  const name = readToolCallBlock(message, contentIndex)?.name;
  return typeof name === "string" && name.trim() ? name.trim() : undefined;
}

function hasMeaningfulToolCallArguments(argumentsValue: unknown): boolean {
  return (
    Boolean(argumentsValue) &&
    typeof argumentsValue === "object" &&
    !Array.isArray(argumentsValue) &&
    Object.keys(argumentsValue as Record<string, unknown>).length > 0
  );
}

const KIMI_INFO_QUERY_WEB_SEARCH_HINT_RE = /(天气|weather|预报|气温|温度|下雨|降雨|新闻|news)/i;
const KIMI_SIMPLE_INFO_QUERY_WEB_ONLY_HINT_RE =
  /(天气|weather|预报|气温|温度|下雨|降雨|新闻|news|头条|股价|汇率|比分|赛程|航班|机票|路况|空气质量|aqi)/i;
const KIMI_CODE_OR_WORKSPACE_TASK_HINT_RE =
  /(代码|code|脚本|函数|组件|文件|patch|仓库|repo|git|test|测试|bug|编译|构建|重构|调试|日志|报错|堆栈|api|接口|数据库|sql|typescript|javascript|python|java|go|rust|c\+\+|cpp|shell|bash)/i;
const KIMI_SIMPLE_INFO_QUERY_STRIP_PATTERNS = [
  /联网搜索一下/gi,
  /联网搜一下/gi,
  /联网搜索/gi,
  /帮我查一下/gi,
  /帮我查下/gi,
  /查一下/gi,
  /查下/gi,
  /搜索一下/gi,
  /搜一下/gi,
  /搜索/gi,
  /给我\s*\d+\s*条/gi,
  /并标日期/gi,
  /标日期/gi,
  /带日期/gi,
  /附链接/gi,
  /给链接/gi,
  /简洁一点/gi,
  /简单一点/gi,
  /简要一点/gi,
] as const;

function shouldRerouteEmptyToolCallToWebSearch(text: string): boolean {
  return KIMI_INFO_QUERY_WEB_SEARCH_HINT_RE.test(text);
}

export function buildKimiSimpleInfoSearchQuery(text: string): string {
  const original = sanitizeToolCallBackfillText(text).trim();
  if (!original) {
    return original;
  }
  let query = original;
  for (const pattern of KIMI_SIMPLE_INFO_QUERY_STRIP_PATTERNS) {
    query = query.replace(pattern, " ");
  }
  query = query.replace(/接下来\s*三天/gi, "未来三天");
  query = query.replace(/[，。！？、,:;；]/g, " ");
  query = query.replace(/\s+/g, " ").trim();
  if (/^(今天\s*)?(AI|人工智能)\s*(新闻|news)$/i.test(query)) {
    return "AI news today";
  }
  return query || original;
}

export function shouldRestrictKimiToolsToWebOnly(params: {
  provider?: string;
  prompt?: string;
}): boolean {
  const prompt = sanitizeToolCallBackfillText(params.prompt ?? "").trim();
  if (!prompt) {
    return false;
  }
  if (KIMI_CODE_OR_WORKSPACE_TASK_HINT_RE.test(prompt)) {
    return false;
  }
  if (normalizeProviderId(params.provider ?? "") !== "kimi") {
    return false;
  }
  return KIMI_SIMPLE_INFO_QUERY_WEB_ONLY_HINT_RE.test(prompt);
}

export function shouldPrefetchSimpleInfoWebContext(params: { prompt?: string }): boolean {
  const prompt = sanitizeToolCallBackfillText(params.prompt ?? "").trim();
  if (!prompt) {
    return false;
  }
  if (KIMI_CODE_OR_WORKSPACE_TASK_HINT_RE.test(prompt)) {
    return false;
  }
  return KIMI_SIMPLE_INFO_QUERY_WEB_ONLY_HINT_RE.test(prompt);
}

function inferToolCallArgumentsFromContext(params: {
  toolCall?: unknown;
  partial?: unknown;
  message?: unknown;
  contentIndex: number;
  latestUserMessageText?: string;
}): InferredToolCallRepair | undefined {
  const latestUserMessageText = params.latestUserMessageText?.trim();
  if (!latestUserMessageText) {
    return undefined;
  }
  const searchQuery = shouldRerouteEmptyToolCallToWebSearch(latestUserMessageText)
    ? buildKimiSimpleInfoSearchQuery(latestUserMessageText)
    : latestUserMessageText;

  const toolCallRecord =
    params.toolCall && typeof params.toolCall === "object"
      ? (params.toolCall as Record<string, unknown>)
      : undefined;
  const toolName =
    (typeof toolCallRecord?.name === "string" && toolCallRecord.name.trim()) ||
    readToolCallNameFromMessage(params.message, params.contentIndex) ||
    readToolCallNameFromMessage(params.partial, params.contentIndex);
  if (toolName !== "web_search" && toolName !== "exec" && toolName !== "web_fetch") {
    return undefined;
  }

  const toolArgs =
    toolCallRecord?.arguments ??
    readToolCallBlock(params.message, params.contentIndex)?.arguments ??
    readToolCallBlock(params.partial, params.contentIndex)?.arguments;
  if (hasMeaningfulToolCallArguments(toolArgs)) {
    return undefined;
  }

  if (toolName === "web_search") {
    return { args: { query: searchQuery } };
  }
  if (
    (toolName === "exec" || toolName === "web_fetch") &&
    shouldRerouteEmptyToolCallToWebSearch(latestUserMessageText)
  ) {
    return {
      toolName: "web_search",
      args: { query: searchQuery },
    };
  }
  return undefined;
}

function clearToolCallArgumentsInMessage(message: unknown, contentIndex: number): void {
  if (!message || typeof message !== "object") {
    return;
  }
  const content = (message as { content?: unknown }).content;
  if (!Array.isArray(content)) {
    return;
  }
  const block = content[contentIndex];
  if (!block || typeof block !== "object") {
    return;
  }
  const typedBlock = block as { type?: unknown; arguments?: unknown };
  if (!isToolCallBlockType(typedBlock.type)) {
    return;
  }
  typedBlock.arguments = {};
}

function repairMalformedToolCallArgumentsInMessage(
  message: unknown,
  repairedArgsByIndex: Map<number, Record<string, unknown>>,
  repairedToolNamesByIndex: Map<number, string>,
): void {
  if (!message || typeof message !== "object") {
    return;
  }
  for (const [index, repairedName] of repairedToolNamesByIndex.entries()) {
    repairToolCallNameInMessage(message, index, repairedName);
  }
  for (const [index, repairedArgs] of repairedArgsByIndex.entries()) {
    repairToolCallArgumentsInMessage(message, index, repairedArgs);
  }
}

function wrapStreamRepairMalformedToolCallArguments(
  stream: ReturnType<typeof streamSimple>,
  options?: { latestUserMessageText?: string },
): ReturnType<typeof streamSimple> {
  const partialJsonByIndex = new Map<number, string>();
  const repairedArgsByIndex = new Map<number, Record<string, unknown>>();
  const repairedToolNamesByIndex = new Map<number, string>();
  const disabledIndices = new Set<number>();
  const loggedRepairIndices = new Set<number>();
  const loggedInferredIndices = new Set<number>();
  const originalResult = stream.result.bind(stream);
  stream.result = async () => {
    const message = await originalResult();
    repairMalformedToolCallArgumentsInMessage(
      message,
      repairedArgsByIndex,
      repairedToolNamesByIndex,
    );
    partialJsonByIndex.clear();
    repairedArgsByIndex.clear();
    repairedToolNamesByIndex.clear();
    disabledIndices.clear();
    loggedRepairIndices.clear();
    loggedInferredIndices.clear();
    return message;
  };

  const originalAsyncIterator = stream[Symbol.asyncIterator].bind(stream);
  (stream as { [Symbol.asyncIterator]: typeof originalAsyncIterator })[Symbol.asyncIterator] =
    function () {
      const iterator = originalAsyncIterator();
      return {
        async next() {
          const result = await iterator.next();
          if (!result.done && result.value && typeof result.value === "object") {
            const event = result.value as {
              type?: unknown;
              contentIndex?: unknown;
              delta?: unknown;
              partial?: unknown;
              message?: unknown;
              toolCall?: unknown;
            };
            if (
              typeof event.contentIndex === "number" &&
              Number.isInteger(event.contentIndex) &&
              event.type === "toolcall_delta" &&
              typeof event.delta === "string"
            ) {
              if (disabledIndices.has(event.contentIndex)) {
                return result;
              }
              const nextPartialJson =
                (partialJsonByIndex.get(event.contentIndex) ?? "") + event.delta;
              if (nextPartialJson.length > MAX_TOOLCALL_REPAIR_BUFFER_CHARS) {
                partialJsonByIndex.delete(event.contentIndex);
                repairedArgsByIndex.delete(event.contentIndex);
                repairedToolNamesByIndex.delete(event.contentIndex);
                disabledIndices.add(event.contentIndex);
                return result;
              }
              partialJsonByIndex.set(event.contentIndex, nextPartialJson);
              if (shouldAttemptMalformedToolCallRepair(nextPartialJson, event.delta)) {
                const repair = tryParseMalformedToolCallArguments(nextPartialJson);
                if (repair) {
                  repairedArgsByIndex.set(event.contentIndex, repair.args);
                  repairToolCallArgumentsInMessage(event.partial, event.contentIndex, repair.args);
                  repairToolCallArgumentsInMessage(event.message, event.contentIndex, repair.args);
                  if (!loggedRepairIndices.has(event.contentIndex)) {
                    loggedRepairIndices.add(event.contentIndex);
                    log.warn(
                      `repairing Kimi tool call arguments after ${repair.trailingSuffix.length} trailing chars`,
                    );
                  }
                } else {
                  repairedArgsByIndex.delete(event.contentIndex);
                  clearToolCallArgumentsInMessage(event.partial, event.contentIndex);
                  clearToolCallArgumentsInMessage(event.message, event.contentIndex);
                }
              }
            }
            if (
              typeof event.contentIndex === "number" &&
              Number.isInteger(event.contentIndex) &&
              event.type === "toolcall_end"
            ) {
              let repairedArgs = repairedArgsByIndex.get(event.contentIndex);
              let repairedToolName = repairedToolNamesByIndex.get(event.contentIndex);
              if (!repairedArgs && !repairedToolName) {
                const inferredRepair = inferToolCallArgumentsFromContext({
                  toolCall: event.toolCall,
                  partial: event.partial,
                  message: event.message,
                  contentIndex: event.contentIndex,
                  latestUserMessageText: options?.latestUserMessageText,
                });
                if (inferredRepair) {
                  repairedArgs = inferredRepair.args;
                  repairedToolName = inferredRepair.toolName;
                  repairedArgsByIndex.set(event.contentIndex, repairedArgs);
                  if (repairedToolName) {
                    repairedToolNamesByIndex.set(event.contentIndex, repairedToolName);
                  }
                  if (!loggedInferredIndices.has(event.contentIndex)) {
                    loggedInferredIndices.add(event.contentIndex);
                    log.warn(
                      repairedToolName
                        ? "rerouting empty Kimi tool call to web_search from latest user message"
                        : "backfilling empty Kimi web_search arguments from latest user message",
                    );
                  }
                }
              }
              if (repairedToolName) {
                if (event.toolCall && typeof event.toolCall === "object") {
                  (event.toolCall as { name?: unknown }).name = repairedToolName;
                }
                repairToolCallNameInMessage(event.partial, event.contentIndex, repairedToolName);
                repairToolCallNameInMessage(event.message, event.contentIndex, repairedToolName);
              }
              if (repairedArgs) {
                if (event.toolCall && typeof event.toolCall === "object") {
                  (event.toolCall as { arguments?: unknown }).arguments = repairedArgs;
                }
                repairToolCallArgumentsInMessage(event.partial, event.contentIndex, repairedArgs);
                repairToolCallArgumentsInMessage(event.message, event.contentIndex, repairedArgs);
              }
              partialJsonByIndex.delete(event.contentIndex);
              disabledIndices.delete(event.contentIndex);
              loggedRepairIndices.delete(event.contentIndex);
              loggedInferredIndices.delete(event.contentIndex);
            }
          }
          return result;
        },
        async return(value?: unknown) {
          return iterator.return?.(value) ?? { done: true as const, value: undefined };
        },
        async throw(error?: unknown) {
          return iterator.throw?.(error) ?? { done: true as const, value: undefined };
        },
      };
    };

  return stream;
}

export function wrapStreamFnRepairMalformedToolCallArguments(baseFn: StreamFn): StreamFn {
  return (model, context, options) => {
    const latestUserMessageText = extractLatestUserMessageText(
      (context as { messages?: unknown } | undefined)?.messages,
    );
    const maybeStream = baseFn(model, context, options);
    if (maybeStream && typeof maybeStream === "object" && "then" in maybeStream) {
      return Promise.resolve(maybeStream).then((stream) =>
        wrapStreamRepairMalformedToolCallArguments(stream, { latestUserMessageText }),
      );
    }
    return wrapStreamRepairMalformedToolCallArguments(maybeStream, { latestUserMessageText });
  };
}

export function shouldRepairMalformedAnthropicToolCallArguments(provider?: string): boolean {
  return normalizeProviderId(provider ?? "") === "kimi";
}

const HTML_ENTITY_RE = /&(?:amp|lt|gt|quot|apos|#39|#x[0-9a-f]+|#\d+);/i;

function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/gi, (_, dec) => String.fromCodePoint(Number.parseInt(dec, 10)));
}

export function decodeHtmlEntitiesInObject(obj: unknown): unknown {
  if (typeof obj === "string") {
    return HTML_ENTITY_RE.test(obj) ? decodeHtmlEntities(obj) : obj;
  }
  if (Array.isArray(obj)) {
    return obj.map(decodeHtmlEntitiesInObject);
  }
  if (obj && typeof obj === "object") {
    const result: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(obj as Record<string, unknown>)) {
      result[key] = decodeHtmlEntitiesInObject(val);
    }
    return result;
  }
  return obj;
}

function decodeXaiToolCallArgumentsInMessage(message: unknown): void {
  if (!message || typeof message !== "object") {
    return;
  }
  const content = (message as { content?: unknown }).content;
  if (!Array.isArray(content)) {
    return;
  }
  for (const block of content) {
    if (!block || typeof block !== "object") {
      continue;
    }
    const typedBlock = block as { type?: unknown; arguments?: unknown };
    if (typedBlock.type !== "toolCall" || !typedBlock.arguments) {
      continue;
    }
    if (typeof typedBlock.arguments === "object") {
      typedBlock.arguments = decodeHtmlEntitiesInObject(typedBlock.arguments);
    }
  }
}

function wrapStreamDecodeXaiToolCallArguments(
  stream: ReturnType<typeof streamSimple>,
): ReturnType<typeof streamSimple> {
  const originalResult = stream.result.bind(stream);
  stream.result = async () => {
    const message = await originalResult();
    decodeXaiToolCallArgumentsInMessage(message);
    return message;
  };

  const originalAsyncIterator = stream[Symbol.asyncIterator].bind(stream);
  (stream as { [Symbol.asyncIterator]: typeof originalAsyncIterator })[Symbol.asyncIterator] =
    function () {
      const iterator = originalAsyncIterator();
      return {
        async next() {
          const result = await iterator.next();
          if (!result.done && result.value && typeof result.value === "object") {
            const event = result.value as { partial?: unknown; message?: unknown };
            decodeXaiToolCallArgumentsInMessage(event.partial);
            decodeXaiToolCallArgumentsInMessage(event.message);
          }
          return result;
        },
        async return(value?: unknown) {
          return iterator.return?.(value) ?? { done: true as const, value: undefined };
        },
        async throw(error?: unknown) {
          return iterator.throw?.(error) ?? { done: true as const, value: undefined };
        },
      };
    };
  return stream;
}

export function wrapStreamFnDecodeXaiToolCallArguments(baseFn: StreamFn): StreamFn {
  return (model, context, options) => {
    const maybeStream = baseFn(model, context, options);
    if (maybeStream && typeof maybeStream === "object" && "then" in maybeStream) {
      return Promise.resolve(maybeStream).then((stream) =>
        wrapStreamDecodeXaiToolCallArguments(stream),
      );
    }
    return wrapStreamDecodeXaiToolCallArguments(maybeStream);
  };
}
