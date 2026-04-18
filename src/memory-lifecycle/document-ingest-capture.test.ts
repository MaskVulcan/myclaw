import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clearMemoryPluginState } from "../plugins/memory-state.js";
import { captureDocpipeDocumentIngestToMemory } from "./document-ingest-capture.js";

const tempDirs: string[] = [];

async function createTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function writeJson(filePath: string, value: unknown): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf-8");
}

beforeEach(() => {
  clearMemoryPluginState();
});

afterEach(async () => {
  clearMemoryPluginState();
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe("captureDocpipeDocumentIngestToMemory", () => {
  it("writes ingested documents into scoped corpus memory", async () => {
    const workspaceDir = await createTempDir("doc-ingest-ws-");
    const runDir = path.join(workspaceDir, "work", "apollo");
    await writeJson(path.join(runDir, "manifest.json"), {
      source_path: "docs/apollo/spec.md",
      backend: "unstructured",
      mime_type: "text/markdown",
    });
    await writeJson(path.join(runDir, "rich_ir.json"), {
      document: {
        title: "Apollo Spec",
        source_path: "docs/apollo/spec.md",
        backend: "unstructured",
        mime_type: "text/markdown",
      },
      pages: [{ page_number: 1 }],
      blocks: [
        {
          block_id: "b1",
          page_number: 1,
          reading_order: 1,
          block_type: "title",
          text: "Apollo Spec",
          metadata: { heading_level: 1 },
        },
        {
          block_id: "b2",
          page_number: 1,
          reading_order: 2,
          block_type: "paragraph",
          text: "Migration review gates the rollout.",
          metadata: {},
        },
      ],
    });

    const result = await captureDocpipeDocumentIngestToMemory({
      sourcePath: path.join(workspaceDir, "docs", "apollo", "spec.md"),
      runDir,
      env: {
        OPENCLAW_WORKSPACE_DIR: workspaceDir,
        OPENCLAW_SESSION_KEY: "agent:main:main",
        OPENCLAW_AGENT_ID: "main",
        OPENCLAW_ACTIVE_PROJECT_ID: "apollo",
      },
      nowMs: Date.parse("2026-04-17T10:00:00.000Z"),
    });

    expect(result.captured).toBe(true);
    expect(result.targetPaths).toContain(
      "memory/corpus/project--apollo--knowledge-base/manifest.jsonl",
    );

    const manifest = await fs.readFile(
      path.join(workspaceDir, "memory/corpus/project--apollo--knowledge-base/manifest.jsonl"),
      "utf-8",
    );
    expect(manifest).toContain('"title":"Apollo Spec"');
    expect(manifest).toContain('"sourcePath":"docs/apollo/spec.md"');

    const docsDir = path.join(workspaceDir, "memory/corpus/project--apollo--knowledge-base/docs");
    const docFiles = await fs.readdir(docsDir);
    expect(docFiles).toHaveLength(1);
    const doc = await fs.readFile(path.join(docsDir, docFiles[0] ?? ""), "utf-8");
    expect(doc).toContain("# Apollo Spec");
    expect(doc).toContain("Migration review gates the rollout.");
  });

  it("skips dry-run ingests", async () => {
    const workspaceDir = await createTempDir("doc-ingest-dry-");
    const result = await captureDocpipeDocumentIngestToMemory({
      sourcePath: path.join(workspaceDir, "docs", "sample.md"),
      runDir: path.join(workspaceDir, "work", "sample"),
      dryRun: true,
      env: {
        OPENCLAW_WORKSPACE_DIR: workspaceDir,
      },
    });

    expect(result).toEqual({
      captured: false,
      skippedReason: "dry-run",
      targetPaths: [],
    });
  });
});
