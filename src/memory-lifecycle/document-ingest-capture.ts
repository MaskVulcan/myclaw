import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { normalizeHyphenSlug } from "../shared/string-normalization.js";
import {
  buildDocumentIngestCaptureCandidate,
  DOCUMENT_INGEST_CAPTURE_SOURCE,
} from "./capture-candidates.js";
import { captureAndStageMemoryLifecycleCandidates } from "./capture.js";
import { normalizeMemoryCorpusBaseId } from "./corpus.js";
import { resolveMemoryLifecycleRuntimeContextFromEnv } from "./runtime-env.js";
import { resolveMemoryLifecycleScope } from "./scope.js";

type RichIrBlock = {
  block_id?: string;
  page_number?: number;
  reading_order?: number;
  block_type?: string;
  text?: string;
  metadata?: Record<string, unknown>;
};

type RichIrDocument = {
  document?: {
    title?: string;
    source_path?: string;
    backend?: string;
    mime_type?: string;
  };
  blocks?: RichIrBlock[];
  pages?: unknown[];
};

export type DocumentIngestMemoryCaptureResult = {
  captured: boolean;
  skippedReason?: string;
  targetPaths: string[];
};

function trimToUndefined(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function collapseWhitespace(value: string): string {
  return value.replace(/\s+/gu, " ").trim();
}

function truncateText(value: string, maxLength: number): string {
  if (value.length <= maxLength) {
    return value;
  }
  return `${value.slice(0, Math.max(1, maxLength - 1)).trimEnd()}...`;
}

function tryJsonParse(value: string): unknown | null {
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return null;
  }
}

async function readTextIfExists(filePath: string): Promise<string | null> {
  try {
    return await fs.readFile(filePath, "utf-8");
  } catch {
    return null;
  }
}

function renderBlockMarkdown(block: RichIrBlock): string {
  const text = trimToUndefined(block.text) ?? "";
  const metadata =
    block.metadata && typeof block.metadata === "object" && !Array.isArray(block.metadata)
      ? block.metadata
      : {};
  if (
    !text &&
    block.block_type !== "table" &&
    block.block_type !== "image" &&
    block.block_type !== "figure"
  ) {
    return "";
  }
  if (block.block_type === "title") {
    const level = Number.parseInt(String(metadata.heading_level ?? "1"), 10);
    return `${"#".repeat(Math.max(1, Math.min(Number.isFinite(level) ? level : 1, 6)))} ${text}`.trim();
  }
  if (block.block_type === "heading") {
    const level = Number.parseInt(String(metadata.heading_level ?? "2"), 10);
    return `${"#".repeat(Math.max(1, Math.min(Number.isFinite(level) ? level : 2, 6)))} ${text}`.trim();
  }
  if (block.block_type === "list_item") {
    return `- ${text}`.trim();
  }
  if (block.block_type === "table" && trimToUndefined(metadata.table_html)) {
    return String(metadata.table_html).trim();
  }
  if (block.block_type === "image" || block.block_type === "figure") {
    const caption =
      trimToUndefined(metadata.caption) ?? text ?? trimToUndefined(block.block_id) ?? "Image";
    const imagePath = trimToUndefined(metadata.image_path) ?? trimToUndefined(metadata.source_path);
    return imagePath ? `![${caption}](${imagePath})` : `[Image: ${caption}]`;
  }
  return text;
}

function renderMarkdownFromRichIr(richIr: RichIrDocument): string {
  const blocks = Array.isArray(richIr.blocks) ? [...richIr.blocks] : [];
  blocks.sort((left, right) => {
    const leftPage = Number(left.page_number ?? 0);
    const rightPage = Number(right.page_number ?? 0);
    if (leftPage !== rightPage) {
      return leftPage - rightPage;
    }
    const leftOrder = Number(left.reading_order ?? 0);
    const rightOrder = Number(right.reading_order ?? 0);
    if (leftOrder !== rightOrder) {
      return leftOrder - rightOrder;
    }
    return String(left.block_id ?? "").localeCompare(String(right.block_id ?? ""));
  });
  const lines = blocks
    .map((block) => renderBlockMarkdown(block))
    .map((line) => line.trim())
    .filter(Boolean);
  return lines.length > 0 ? `${lines.join("\n\n")}\n` : "";
}

async function loadDocumentMarkdown(runDir: string): Promise<string> {
  const preferredFiles = ["output.md", "clean_text.md"];
  for (const relativePath of preferredFiles) {
    const text = await readTextIfExists(path.join(runDir, relativePath));
    if (text?.trim()) {
      return text.trimEnd() + "\n";
    }
  }
  const richIrRaw = await readTextIfExists(path.join(runDir, "rich_ir.json"));
  if (!richIrRaw) {
    return "";
  }
  const parsed = tryJsonParse(richIrRaw) as RichIrDocument | null;
  if (!parsed || typeof parsed !== "object") {
    return "";
  }
  return renderMarkdownFromRichIr(parsed);
}

async function loadRichIrManifest(runDir: string): Promise<{
  richIr: RichIrDocument | null;
  manifest: Record<string, unknown> | null;
}> {
  const [richIrRaw, manifestRaw] = await Promise.all([
    readTextIfExists(path.join(runDir, "rich_ir.json")),
    readTextIfExists(path.join(runDir, "manifest.json")),
  ]);
  const richIrParsed = richIrRaw ? tryJsonParse(richIrRaw) : null;
  const manifestParsed = manifestRaw ? tryJsonParse(manifestRaw) : null;
  return {
    richIr:
      richIrParsed && typeof richIrParsed === "object" && !Array.isArray(richIrParsed)
        ? (richIrParsed as RichIrDocument)
        : null,
    manifest:
      manifestParsed && typeof manifestParsed === "object" && !Array.isArray(manifestParsed)
        ? (manifestParsed as Record<string, unknown>)
        : null,
  };
}

function maybeWorkspaceRelativePath(workspaceDir: string, targetPath: string): string {
  const normalizedTarget = path.resolve(targetPath);
  const normalizedWorkspace = path.resolve(workspaceDir);
  const relative = path.relative(normalizedWorkspace, normalizedTarget);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
    return normalizedTarget;
  }
  return relative.replace(/\\/g, "/");
}

function resolveDocumentSummary(params: { title: string; markdown: string }): string {
  const body = collapseWhitespace(params.markdown);
  if (!body) {
    return `Document ingested: ${params.title}`;
  }
  return truncateText(body, 320);
}

function resolveDocumentExcerpt(markdown: string): string | undefined {
  const body = collapseWhitespace(markdown);
  return body ? truncateText(body, 2_000) : undefined;
}

function buildDocIdSeed(params: {
  title: string;
  sourcePath?: string;
  runDir: string;
  createdAt: string;
}): string {
  return `${params.title}\n${params.sourcePath ?? ""}\n${params.runDir}\n${params.createdAt}`;
}

export async function captureDocpipeDocumentIngestToMemory(params: {
  sourcePath: string;
  runDir: string;
  backend?: string;
  dryRun?: boolean;
  env?: NodeJS.ProcessEnv;
  nowMs?: number;
}): Promise<DocumentIngestMemoryCaptureResult> {
  try {
    if (params.dryRun) {
      return {
        captured: false,
        skippedReason: "dry-run",
        targetPaths: [],
      };
    }

    const runtimeContext = resolveMemoryLifecycleRuntimeContextFromEnv(params.env ?? process.env);
    const workspaceDir = runtimeContext.workspaceDir?.trim();
    if (!workspaceDir) {
      return {
        captured: false,
        skippedReason: "workspace-unavailable",
        targetPaths: [],
      };
    }

    const nowMs = Number.isFinite(params.nowMs) ? (params.nowMs as number) : Date.now();
    const createdAt = new Date(nowMs).toISOString();
    const scope = runtimeContext.activeProjectId
      ? resolveMemoryLifecycleScope({
          sessionKey: runtimeContext.sessionKey,
          projectId: runtimeContext.activeProjectId,
        })
      : resolveMemoryLifecycleScope({
          sessionKey: runtimeContext.sessionKey,
        });
    const corpusBaseId = normalizeMemoryCorpusBaseId(runtimeContext.corpusBaseId);
    const sourcePath = path.resolve(params.sourcePath);
    const runDir = path.resolve(params.runDir);
    const [{ richIr, manifest }, markdown] = await Promise.all([
      loadRichIrManifest(runDir),
      loadDocumentMarkdown(runDir),
    ]);
    const title =
      trimToUndefined(richIr?.document?.title) ??
      path.basename(trimToUndefined(richIr?.document?.source_path) ?? sourcePath) ??
      path.basename(sourcePath);
    const summary = resolveDocumentSummary({
      title,
      markdown,
    });
    const sourcePathForMetadata = maybeWorkspaceRelativePath(workspaceDir, sourcePath);
    const runDirForMetadata = maybeWorkspaceRelativePath(workspaceDir, runDir);
    const documentIdBase =
      normalizeHyphenSlug(path.basename(title, path.extname(title))) || "document";
    const documentIdHash = crypto
      .createHash("sha1")
      .update(
        buildDocIdSeed({
          title,
          sourcePath: sourcePathForMetadata,
          runDir: runDirForMetadata,
          createdAt,
        }),
      )
      .digest("hex")
      .slice(0, 10);
    const documentId = `${documentIdBase.slice(0, 48)}-${documentIdHash}`;
    const excerpt = resolveDocumentExcerpt(markdown);
    const sourceMimeType =
      trimToUndefined(manifest?.mime_type) ?? trimToUndefined(richIr?.document?.mime_type);
    const sourceBackend =
      trimToUndefined(params.backend) ??
      trimToUndefined(manifest?.backend) ??
      trimToUndefined(richIr?.document?.backend);

    const fallbackCandidate = buildDocumentIngestCaptureCandidate({
      sourceRef: runDirForMetadata,
      sessionKey: runtimeContext.sessionKey,
      agentId: runtimeContext.agentId,
      workspaceDir,
      createdAt,
      captureText: summary,
      scope,
      corpusId: corpusBaseId,
      documentId,
      title,
      evidence: [`Source path: ${sourcePathForMetadata}`, `Run dir: ${runDirForMetadata}`],
      tags: [
        "document-ingest",
        "corpus",
        sourceBackend ? `backend/${sourceBackend}` : undefined,
        sourceMimeType ? `mime/${normalizeHyphenSlug(sourceMimeType)}` : undefined,
      ].filter((value): value is string => Boolean(value)),
      metadata: {
        sourcePath: sourcePathForMetadata,
        runDir: runDirForMetadata,
        backend: sourceBackend,
        mimeType: sourceMimeType,
        title,
        docContent: markdown,
        documentId,
        corpusId: corpusBaseId,
        excerpt,
        pageCount: Array.isArray(richIr?.pages) ? richIr?.pages.length : undefined,
        blockCount: Array.isArray(richIr?.blocks) ? richIr?.blocks.length : undefined,
        provenanceLabel: "docpipe-ingest",
        sourceType: "structured-corpus-document",
      },
    });

    const result = await captureAndStageMemoryLifecycleCandidates({
      workspaceDir,
      agentId: runtimeContext.agentId,
      sessionKey: runtimeContext.sessionKey,
      source: DOCUMENT_INGEST_CAPTURE_SOURCE,
      reason: "document-ingest",
      nowMs,
      metadata: {
        candidateId: `document-ingest:${documentId}`,
        createdAt,
        sourceRef: runDirForMetadata,
        captureText: summary,
        scope,
        corpusId: corpusBaseId,
        documentId,
        title,
        sourcePath: sourcePathForMetadata,
        runDir: runDirForMetadata,
        backend: sourceBackend,
        mimeType: sourceMimeType,
        docContent: markdown,
        excerpt,
        pageCount: Array.isArray(richIr?.pages) ? richIr?.pages.length : undefined,
        blockCount: Array.isArray(richIr?.blocks) ? richIr?.blocks.length : undefined,
        provenanceLabel: "docpipe-ingest",
        sourceType: "structured-corpus-document",
      },
      fallbackCandidates: fallbackCandidate ? [fallbackCandidate] : [],
    });

    return {
      captured: result.staged.length > 0,
      skippedReason:
        result.staged.length > 0
          ? undefined
          : fallbackCandidate
            ? "capture-empty"
            : "candidate-empty",
      targetPaths: result.staged
        .flatMap((entry) => [
          entry.persisted?.target.relativePath,
          ...(entry.persisted?.auxiliaryRelativePaths ?? []),
        ])
        .filter((value): value is string => Boolean(value)),
    };
  } catch (error) {
    return {
      captured: false,
      skippedReason: error instanceof Error ? error.message : String(error),
      targetPaths: [],
    };
  }
}
