import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  parsePromptContextReferences,
  preprocessPromptContextReferences,
} from "./prompt-context-references.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "openclaw-prompt-context-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map(async (dir) => await fs.rm(dir, { recursive: true, force: true })));
});

describe("parsePromptContextReferences", () => {
  it("parses file references with quoted paths and line ranges", () => {
    const refs = parsePromptContextReferences(
      'check @file:"docs/guide.md":2-4 plus @diff and @url:https://example.com.',
    );

    expect(refs).toEqual([
      expect.objectContaining({
        kind: "file",
        target: "docs/guide.md",
        lineStart: 2,
        lineEnd: 4,
      }),
      expect.objectContaining({ kind: "diff" }),
      expect.objectContaining({ kind: "url", target: "https://example.com" }),
    ]);
  });
});

describe("preprocessPromptContextReferences", () => {
  it("injects file slices and removes raw reference tokens", async () => {
    const workspaceDir = await makeTempDir();
    await fs.writeFile(
      path.join(workspaceDir, "notes.md"),
      ["alpha", "beta", "gamma", "delta"].join("\n"),
      "utf8",
    );

    const result = await preprocessPromptContextReferences({
      prompt: "Summarize @file:notes.md:2-3 for me.",
      cwd: workspaceDir,
      allowedRoot: workspaceDir,
      tokenBudget: 4096,
    });

    expect(result.blocked).toBe(false);
    expect(result.warnings).toEqual([]);
    expect(result.prompt).not.toContain("@file:notes.md:2-3");
    expect(result.prompt).toContain("--- Attached Context ---");
    expect(result.prompt).toContain("beta\ngamma");
  });

  it("injects git staged and working tree diffs", async () => {
    const workspaceDir = await makeTempDir();

    const result = await preprocessPromptContextReferences({
      prompt: "Review @staged and @diff",
      cwd: workspaceDir,
      allowedRoot: workspaceDir,
      tokenBudget: 4096,
      commandRunner: async (argv) => {
        if (argv[0] !== "git") {
          throw new Error("unexpected command");
        }
        if (argv[1] === "diff" && argv[2] === "--staged") {
          return {
            code: 0,
            stdout: "diff --git a/demo.txt b/demo.txt\n@@\n+two\n",
            stderr: "",
            termination: "exit",
          };
        }
        if (argv[1] === "diff") {
          return {
            code: 0,
            stdout: "diff --git a/demo.txt b/demo.txt\n@@\n+three\n",
            stderr: "",
            termination: "exit",
          };
        }
        throw new Error(`unexpected git argv: ${argv.join(" ")}`);
      },
    });

    expect(result.blocked).toBe(false);
    expect(result.prompt).toContain("git diff --staged");
    expect(result.prompt).toContain("git diff");
    expect(result.prompt).toContain("+three");
  });

  it("supports URL expansion through an injected fetcher", async () => {
    const workspaceDir = await makeTempDir();

    const result = await preprocessPromptContextReferences({
      prompt: "Use @url:https://example.com/spec in the answer.",
      cwd: workspaceDir,
      allowedRoot: workspaceDir,
      tokenBudget: 4096,
      urlFetcher: async (url) => `Fetched from ${url}\n\n# Spec`,
    });

    expect(result.blocked).toBe(false);
    expect(result.prompt).toContain("Fetched from https://example.com/spec");
    expect(result.prompt).not.toContain("@url:https://example.com/spec");
  });

  it("blocks expansion when injected context exceeds the hard token limit", async () => {
    const workspaceDir = await makeTempDir();
    await fs.writeFile(path.join(workspaceDir, "large.txt"), "x".repeat(3000), "utf8");

    const result = await preprocessPromptContextReferences({
      prompt: "Check @file:large.txt",
      cwd: workspaceDir,
      allowedRoot: workspaceDir,
      tokenBudget: 64,
    });

    expect(result.blocked).toBe(true);
    expect(result.prompt).toContain("--- Context Warnings ---");
    expect(result.prompt).not.toContain("--- Attached Context ---");
    expect(result.prompt).toContain("hard limit");
  });
});
