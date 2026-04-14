import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { extractReadableContent, htmlToMarkdown } from "../../tools/web-fetch-utils.js";
import { readResponseText } from "../../tools/web-shared.js";
import { expandHomePrefix } from "../../../infra/home-dir.js";
import { fetchWithSsrFGuard } from "../../../infra/net/fetch-guard.js";
import { runCommandWithTimeout } from "../../../process/exec.js";
import { isPathInside, isPathInsideWithRealpath } from "../../../security/scan-paths.js";
import { estimateStringChars, estimateTokensFromChars } from "../../../utils/cjk-chars.js";

const QUOTED_REFERENCE_VALUE = "(?:`[^`\\n]+`|\"[^\"\\n]+\"|'[^'\\n]+')";
const REFERENCE_PATTERN = new RegExp(
  String.raw`(?<![\w/])@(?:(?<simple>diff|staged)\b|(?<kind>file|folder|git|url):(?<value>${QUOTED_REFERENCE_VALUE}(?::\d+(?:-\d+)?)?|\S+))`,
  "gu",
);
const TRAILING_PUNCTUATION = ",.;!?";
const DEFAULT_SOFT_LIMIT_RATIO = 0.25;
const DEFAULT_HARD_LIMIT_RATIO = 0.5;
const DEFAULT_GIT_TIMEOUT_MS = 30_000;
const DEFAULT_URL_TIMEOUT_MS = 10_000;
const DEFAULT_URL_MAX_BYTES = 256 * 1024;
const DEFAULT_FILE_MAX_BYTES = 512 * 1024;
const DEFAULT_FOLDER_ENTRY_LIMIT = 200;
const DEFAULT_URL_MAX_CHARS = 16_000;
const DEFAULT_GIT_HISTORY_COUNT = 1;
const MAX_GIT_HISTORY_COUNT = 10;

const SENSITIVE_HOME_DIRS = [
  ".ssh",
  ".aws",
  ".gnupg",
  ".kube",
  ".docker",
  ".azure",
  path.join(".config", "gh"),
] as const;
const SENSITIVE_HOME_FILES = [
  path.join(".ssh", "authorized_keys"),
  path.join(".ssh", "id_rsa"),
  path.join(".ssh", "id_ed25519"),
  path.join(".ssh", "config"),
  ".bashrc",
  ".zshrc",
  ".profile",
  ".bash_profile",
  ".zprofile",
  ".netrc",
  ".pgpass",
  ".npmrc",
  ".pypirc",
] as const;

export type PromptContextReferenceKind = "file" | "folder" | "diff" | "staged" | "git" | "url";

export type PromptContextReference = {
  raw: string;
  kind: PromptContextReferenceKind;
  target: string;
  start: number;
  end: number;
  lineStart?: number;
  lineEnd?: number;
};

export type PromptContextReferenceResult = {
  prompt: string;
  originalPrompt: string;
  references: PromptContextReference[];
  warnings: string[];
  injectedTokens: number;
  expanded: boolean;
  blocked: boolean;
};

type FileContentResult = {
  text: string;
  truncated: boolean;
};

type PromptContextCommandResult = {
  code: number | null;
  stdout: string;
  stderr: string;
  termination: "exit" | "timeout" | "no-output-timeout" | "signal";
};

function estimateTextTokens(text: string): number {
  return estimateTokensFromChars(estimateStringChars(text));
}

function truncate(value: string, maxChars: number): string {
  if (value.length <= maxChars) {
    return value;
  }
  return `${value.slice(0, Math.max(1, maxChars - 1)).trimEnd()}...`;
}

function stripTrailingPunctuation(value: string): string {
  let stripped = value.trimEnd();
  stripped = stripped.replace(
    new RegExp(
      `[${TRAILING_PUNCTUATION.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}]+$`,
      "u",
    ),
    "",
  );
  while (stripped.endsWith(")") || stripped.endsWith("]") || stripped.endsWith("}")) {
    const closer = stripped.at(-1);
    if (!closer) {
      break;
    }
    const opener = closer === ")" ? "(" : closer === "]" ? "[" : "{";
    const openerCount = stripped.split(opener).length - 1;
    const closerCount = stripped.split(closer).length - 1;
    if (closerCount > openerCount) {
      stripped = stripped.slice(0, -1);
      continue;
    }
    break;
  }
  return stripped;
}

function stripReferenceWrappers(value: string): string {
  if (
    value.length >= 2 &&
    value[0] === value[value.length - 1] &&
    [`"`, "'", "`"].includes(value[0] ?? "")
  ) {
    return value.slice(1, -1);
  }
  return value;
}

function parseFileReferenceValue(value: string): {
  target: string;
  lineStart?: number;
  lineEnd?: number;
} {
  const quotedMatch = value.match(
    /^(?<quote>`|"|')(?<path>.+?)(?:\k<quote>)(?::(?<start>\d+)(?:-(?<end>\d+))?)?$/u,
  );
  if (quotedMatch?.groups?.path) {
    const lineStart = quotedMatch.groups.start
      ? Number.parseInt(quotedMatch.groups.start, 10)
      : undefined;
    const lineEnd = quotedMatch.groups.end
      ? Number.parseInt(quotedMatch.groups.end, 10)
      : lineStart;
    return {
      target: quotedMatch.groups.path,
      ...(lineStart ? { lineStart } : {}),
      ...(lineEnd ? { lineEnd } : {}),
    };
  }

  const rangeMatch = value.match(/^(?<path>.+?):(?<start>\d+)(?:-(?<end>\d+))?$/u);
  if (rangeMatch?.groups?.path && rangeMatch.groups.start) {
    const lineStart = Number.parseInt(rangeMatch.groups.start, 10);
    const lineEnd = rangeMatch.groups.end
      ? Number.parseInt(rangeMatch.groups.end, 10)
      : lineStart;
    return {
      target: stripReferenceWrappers(rangeMatch.groups.path),
      lineStart,
      lineEnd,
    };
  }

  return { target: stripReferenceWrappers(value) };
}

export function parsePromptContextReferences(prompt: string): PromptContextReference[] {
  const references: PromptContextReference[] = [];
  if (!prompt) {
    return references;
  }

  for (const match of prompt.matchAll(REFERENCE_PATTERN)) {
    const simple = match.groups?.simple;
    if (simple === "diff" || simple === "staged") {
      references.push({
        raw: match[0],
        kind: simple,
        target: "",
        start: match.index ?? 0,
        end: (match.index ?? 0) + match[0].length,
      });
      continue;
    }

    const kind = match.groups?.kind as PromptContextReferenceKind | undefined;
    const rawValue = stripTrailingPunctuation(match.groups?.value ?? "");
    if (!kind) {
      continue;
    }
    if (kind === "file") {
      const parsed = parseFileReferenceValue(rawValue);
      references.push({
        raw: match[0],
        kind,
        target: parsed.target,
        start: match.index ?? 0,
        end: (match.index ?? 0) + match[0].length,
        ...(parsed.lineStart ? { lineStart: parsed.lineStart } : {}),
        ...(parsed.lineEnd ? { lineEnd: parsed.lineEnd } : {}),
      });
      continue;
    }
    references.push({
      raw: match[0],
      kind,
      target: stripReferenceWrappers(rawValue),
      start: match.index ?? 0,
      end: (match.index ?? 0) + match[0].length,
    });
  }

  return references;
}

function removeReferenceTokens(prompt: string, references: PromptContextReference[]): string {
  if (references.length === 0) {
    return prompt;
  }
  const pieces: string[] = [];
  let cursor = 0;
  for (const reference of references) {
    pieces.push(prompt.slice(cursor, reference.start));
    cursor = reference.end;
  }
  pieces.push(prompt.slice(cursor));
  return pieces
    .join("")
    .replace(/\s{2,}/gu, " ")
    .replace(/\s+([,.;:!?])/gu, "$1")
    .trim();
}

function formatReferenceLabel(reference: PromptContextReference): string {
  if (reference.kind === "file" && reference.lineStart) {
    const lineEnd = reference.lineEnd ?? reference.lineStart;
    if (lineEnd === reference.lineStart) {
      return `${reference.target}:${reference.lineStart}`;
    }
    return `${reference.target}:${reference.lineStart}-${lineEnd}`;
  }
  return reference.target;
}

function buildAttachedContextBlock(label: string, body: string, language?: string): string {
  const tokens = estimateTextTokens(body);
  if (language) {
    return `${label} (${tokens} tokens)\n\`\`\`${language}\n${body}\n\`\`\``;
  }
  return `${label} (${tokens} tokens)\n${body}`;
}

function resolveCodeFenceLanguage(filePath: string): string {
  const suffix = path.extname(filePath).toLowerCase();
  switch (suffix) {
    case ".ts":
      return "typescript";
    case ".tsx":
      return "tsx";
    case ".js":
      return "javascript";
    case ".jsx":
      return "jsx";
    case ".json":
      return "json";
    case ".md":
      return "markdown";
    case ".sh":
      return "bash";
    case ".yml":
    case ".yaml":
      return "yaml";
    case ".toml":
      return "toml";
    case ".py":
      return "python";
    default:
      return "";
  }
}

async function resolveReferencePath(params: {
  cwd: string;
  target: string;
  allowedRoot?: string;
}): Promise<string> {
  const resolvedCwd = path.resolve(expandHomePrefix(params.cwd));
  const resolvedAllowedRoot = params.allowedRoot
    ? path.resolve(expandHomePrefix(params.allowedRoot))
    : undefined;
  const expanded = expandHomePrefix(params.target);
  const resolved = path.isAbsolute(expanded)
    ? path.resolve(expanded)
    : path.resolve(resolvedCwd, expanded);
  if (resolvedAllowedRoot && !isPathInside(resolvedAllowedRoot, resolved)) {
    throw new Error("path is outside the allowed workspace");
  }
  try {
    await fs.access(resolved);
    if (
      resolvedAllowedRoot &&
      !isPathInsideWithRealpath(resolvedAllowedRoot, resolved, { requireRealpath: true })
    ) {
      throw new Error("path escapes the allowed workspace");
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes("workspace")) {
      throw err;
    }
  }
  return resolved;
}

function ensureReferencePathAllowed(resolvedPath: string): void {
  const homeDir = path.resolve(os.homedir());
  const blockedExact = new Set(
    SENSITIVE_HOME_FILES.map((entry) => path.resolve(homeDir, entry)),
  );
  if (blockedExact.has(resolvedPath)) {
    throw new Error("path is a sensitive credential file and cannot be attached");
  }

  for (const blockedDir of SENSITIVE_HOME_DIRS.map((entry) => path.resolve(homeDir, entry))) {
    if (isPathInside(blockedDir, resolvedPath)) {
      throw new Error("path is a sensitive credential directory and cannot be attached");
    }
  }
}

async function isBinaryFile(filePath: string): Promise<boolean> {
  const handle = await fs.open(filePath, "r");
  try {
    const buffer = Buffer.alloc(4096);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return buffer.subarray(0, bytesRead).includes(0);
  } finally {
    await handle.close();
  }
}

async function readFileTextWithLimit(filePath: string, maxBytes: number): Promise<FileContentResult> {
  const handle = await fs.open(filePath, "r");
  try {
    const stat = await handle.stat();
    const bytesToRead = Math.min(stat.size, maxBytes);
    const buffer = Buffer.alloc(bytesToRead);
    const { bytesRead } = await handle.read(buffer, 0, bytesToRead, 0);
    return {
      text: buffer.toString("utf8", 0, bytesRead),
      truncated: stat.size > maxBytes,
    };
  } finally {
    await handle.close();
  }
}

function sliceFileLines(params: {
  text: string;
  lineStart?: number;
  lineEnd?: number;
}): string {
  if (!params.lineStart) {
    return params.text;
  }
  const lines = params.text.split(/\r?\n/u);
  const startIndex = Math.max(0, params.lineStart - 1);
  const endIndex = Math.max(startIndex + 1, params.lineEnd ?? params.lineStart);
  return lines.slice(startIndex, endIndex).join("\n");
}

async function expandFileReference(params: {
  reference: PromptContextReference;
  cwd: string;
  allowedRoot?: string;
}): Promise<{ warning?: string; attachment?: string }> {
  const resolvedPath = await resolveReferencePath({
    cwd: params.cwd,
    target: params.reference.target,
    allowedRoot: params.allowedRoot,
  });
  if (!params.allowedRoot) {
    ensureReferencePathAllowed(resolvedPath);
  }

  const stat = await fs.stat(resolvedPath);
  if (!stat.isFile()) {
    return { warning: `${params.reference.raw}: path is not a file` };
  }
  if (await isBinaryFile(resolvedPath)) {
    return { warning: `${params.reference.raw}: binary files are not supported` };
  }

  const fileContent = await readFileTextWithLimit(resolvedPath, DEFAULT_FILE_MAX_BYTES);
  let text = sliceFileLines({
    text: fileContent.text,
    lineStart: params.reference.lineStart,
    lineEnd: params.reference.lineEnd,
  });
  if (fileContent.truncated) {
    text = `${text}\n\n[truncated after ${DEFAULT_FILE_MAX_BYTES} bytes]`.trim();
  }
  const language = resolveCodeFenceLanguage(resolvedPath);
  return {
    attachment: buildAttachedContextBlock(
      `FILE ${formatReferenceLabel(params.reference)}`,
      text,
      language,
    ),
  };
}

async function buildFolderListing(dirPath: string, limit: number): Promise<string> {
  const lines = [`${path.basename(dirPath)}/`];
  const queue: Array<{ dirPath: string; depth: number }> = [{ dirPath, depth: 0 }];
  let emitted = 0;

  while (queue.length > 0 && emitted < limit) {
    const current = queue.shift();
    if (!current) {
      break;
    }
    const entries = await fs.readdir(current.dirPath, { withFileTypes: true });
    const sorted = entries
      .filter(
        (entry) =>
          !entry.name.startsWith(".") && entry.name !== "node_modules" && entry.name !== "__pycache__",
      )
      .toSorted((a, b) => a.name.localeCompare(b.name));
    for (const entry of sorted) {
      if (emitted >= limit) {
        break;
      }
      const fullPath = path.join(current.dirPath, entry.name);
      const indent = "  ".repeat(current.depth);
      if (entry.isDirectory()) {
        lines.push(`${indent}- ${entry.name}/`);
        queue.push({ dirPath: fullPath, depth: current.depth + 1 });
      } else if (entry.isFile()) {
        const stat = await fs.stat(fullPath);
        lines.push(`${indent}- ${entry.name} (${stat.size} bytes)`);
      }
      emitted += 1;
    }
  }

  if (emitted >= limit) {
    lines.push("- ...");
  }
  return lines.join("\n");
}

async function expandFolderReference(params: {
  reference: PromptContextReference;
  cwd: string;
  allowedRoot?: string;
}): Promise<{ warning?: string; attachment?: string }> {
  const resolvedPath = await resolveReferencePath({
    cwd: params.cwd,
    target: params.reference.target,
    allowedRoot: params.allowedRoot,
  });
  if (!params.allowedRoot) {
    ensureReferencePathAllowed(resolvedPath);
  }

  const stat = await fs.stat(resolvedPath);
  if (!stat.isDirectory()) {
    return { warning: `${params.reference.raw}: path is not a folder` };
  }
  const listing = await buildFolderListing(resolvedPath, DEFAULT_FOLDER_ENTRY_LIMIT);
  return {
    attachment: buildAttachedContextBlock(
      `FOLDER ${formatReferenceLabel(params.reference)}`,
      listing,
    ),
  };
}

async function expandGitReference(params: {
  reference: PromptContextReference;
  cwd: string;
  args: string[];
  label: string;
  commandRunner?: (
    argv: string[],
    options: { cwd: string; timeoutMs: number },
  ) => Promise<PromptContextCommandResult>;
}): Promise<{ warning?: string; attachment?: string }> {
  const result = await (params.commandRunner ?? runCommandWithTimeout)(["git", ...params.args], {
    cwd: params.cwd,
    timeoutMs: DEFAULT_GIT_TIMEOUT_MS,
  });
  if (result.termination === "timeout") {
    return { warning: `${params.reference.raw}: git command timed out` };
  }
  if (result.code !== 0) {
    const stderr = result.stderr.trim() || "git command failed";
    return { warning: `${params.reference.raw}: ${stderr}` };
  }
  const output = result.stdout.trim() || "(no output)";
  return {
    attachment: buildAttachedContextBlock(`GIT ${params.label}`, output, "diff"),
  };
}

async function fetchUrlContext(url: string): Promise<string> {
  const { response, release, finalUrl } = await fetchWithSsrFGuard({
    url,
    maxRedirects: 3,
    timeoutMs: DEFAULT_URL_TIMEOUT_MS,
    auditContext: "prompt-context-reference",
  });
  try {
    if (!response.ok) {
      throw new Error(`fetch failed (${response.status})`);
    }
    const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
    const body = await readResponseText(response, { maxBytes: DEFAULT_URL_MAX_BYTES });
    let text = body.text;
    if (contentType.includes("text/html")) {
      const readable = await extractReadableContent({
        html: body.text,
        url: finalUrl,
        extractMode: "markdown",
      });
      text = readable?.text ?? htmlToMarkdown(body.text).text;
    } else if (contentType.includes("application/json")) {
      try {
        text = JSON.stringify(JSON.parse(body.text), null, 2);
      } catch {
        text = body.text;
      }
    }
    if (body.truncated) {
      text = `${text}\n\n[truncated after ${DEFAULT_URL_MAX_BYTES} bytes]`.trim();
    }
    return truncate(text.trim(), DEFAULT_URL_MAX_CHARS);
  } finally {
    await release();
  }
}

async function expandUrlReference(params: {
  reference: PromptContextReference;
  urlFetcher?: (url: string) => Promise<string> | string;
}): Promise<{ warning?: string; attachment?: string }> {
  const fetcher = params.urlFetcher ?? fetchUrlContext;
  const text = String((await fetcher(params.reference.target)) || "").trim();
  if (!text) {
    return { warning: `${params.reference.raw}: no content extracted` };
  }
  return {
    attachment: buildAttachedContextBlock(`URL ${formatReferenceLabel(params.reference)}`, text),
  };
}

async function expandReference(params: {
  reference: PromptContextReference;
  cwd: string;
  allowedRoot?: string;
  urlFetcher?: (url: string) => Promise<string> | string;
  commandRunner?: (
    argv: string[],
    options: { cwd: string; timeoutMs: number },
  ) => Promise<PromptContextCommandResult>;
}): Promise<{ warning?: string; attachment?: string }> {
  try {
    switch (params.reference.kind) {
      case "file":
        return await expandFileReference(params);
      case "folder":
        return await expandFolderReference(params);
      case "diff":
        return await expandGitReference({
          reference: params.reference,
          cwd: params.cwd,
          args: ["diff"],
          label: "git diff",
          commandRunner: params.commandRunner,
        });
      case "staged":
        return await expandGitReference({
          reference: params.reference,
          cwd: params.cwd,
          args: ["diff", "--staged"],
          label: "git diff --staged",
          commandRunner: params.commandRunner,
        });
      case "git": {
        const count = Math.max(
          DEFAULT_GIT_HISTORY_COUNT,
          Math.min(MAX_GIT_HISTORY_COUNT, Number.parseInt(params.reference.target || "1", 10) || 1),
        );
        return await expandGitReference({
          reference: params.reference,
          cwd: params.cwd,
          args: ["log", `-${count}`, "-p"],
          label: `git log -${count} -p`,
          commandRunner: params.commandRunner,
        });
      }
      case "url":
        return await expandUrlReference({
          reference: params.reference,
          urlFetcher: params.urlFetcher,
        });
      default:
        return { warning: `${params.reference.raw}: unsupported reference type` };
    }
  } catch (err) {
    return {
      warning: `${params.reference.raw}: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

export async function preprocessPromptContextReferences(params: {
  prompt: string;
  cwd: string;
  allowedRoot?: string;
  tokenBudget?: number;
  urlFetcher?: (url: string) => Promise<string> | string;
  commandRunner?: (
    argv: string[],
    options: { cwd: string; timeoutMs: number },
  ) => Promise<PromptContextCommandResult>;
}): Promise<PromptContextReferenceResult> {
  const references = parsePromptContextReferences(params.prompt);
  if (references.length === 0) {
    return {
      prompt: params.prompt,
      originalPrompt: params.prompt,
      references,
      warnings: [],
      injectedTokens: 0,
      expanded: false,
      blocked: false,
    };
  }

  const warnings: string[] = [];
  const attachments: string[] = [];
  let injectedTokens = 0;

  for (const reference of references) {
    const expanded = await expandReference({
      reference,
      cwd: params.cwd,
      allowedRoot: params.allowedRoot,
      urlFetcher: params.urlFetcher,
      commandRunner: params.commandRunner,
    });
    if (expanded.warning) {
      warnings.push(expanded.warning);
    }
    if (expanded.attachment) {
      attachments.push(expanded.attachment);
      injectedTokens += estimateTextTokens(expanded.attachment);
    }
  }

  const strippedPrompt = removeReferenceTokens(params.prompt, references);
  const tokenBudget =
    typeof params.tokenBudget === "number" && Number.isFinite(params.tokenBudget) && params.tokenBudget > 0
      ? params.tokenBudget
      : undefined;
  if (tokenBudget) {
    const hardLimit = Math.max(1, Math.floor(tokenBudget * DEFAULT_HARD_LIMIT_RATIO));
    const softLimit = Math.max(1, Math.floor(tokenBudget * DEFAULT_SOFT_LIMIT_RATIO));
    if (injectedTokens > hardLimit) {
      warnings.push(
        `@ context injection refused: ${injectedTokens} tokens exceeds the 50% hard limit (${hardLimit}).`,
      );
      let prompt = strippedPrompt;
      if (warnings.length > 0) {
        prompt = `${prompt}\n\n--- Context Warnings ---\n${warnings.map((warning) => `- ${warning}`).join("\n")}`;
      }
      return {
        prompt: prompt.trim(),
        originalPrompt: params.prompt,
        references,
        warnings,
        injectedTokens,
        expanded: warnings.length > 0,
        blocked: true,
      };
    }
    if (injectedTokens > softLimit) {
      warnings.push(
        `@ context injection warning: ${injectedTokens} tokens exceeds the 25% soft limit (${softLimit}).`,
      );
    }
  }

  let prompt = strippedPrompt;
  if (warnings.length > 0) {
    prompt = `${prompt}\n\n--- Context Warnings ---\n${warnings.map((warning) => `- ${warning}`).join("\n")}`;
  }
  if (attachments.length > 0) {
    prompt = `${prompt}\n\n--- Attached Context ---\n\n${attachments.join("\n\n")}`;
  }

  return {
    prompt: prompt.trim(),
    originalPrompt: params.prompt,
    references,
    warnings,
    injectedTokens,
    expanded: warnings.length > 0 || attachments.length > 0,
    blocked: false,
  };
}
