import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  _resetMemoryPluginState,
  registerMemoryCaptureProvider,
  type MemoryLifecycleCandidate,
} from "../plugins/memory-state.js";
import { captureAndStageMemoryLifecycleCandidates } from "./capture.js";

const tempDirs: string[] = [];

function createCandidate(
  id: string,
  text: string,
  relativePath = "memory/2026-04-16.md",
): MemoryLifecycleCandidate {
  return {
    id,
    source: "test-capture",
    agentId: "main",
    workspaceDir: "/tmp/workspace",
    sessionKey: "agent:main:main",
    scope: {
      visibility: "shared",
      sessionKey: "agent:main:main",
    },
    memoryType: "daily_note",
    durability: "durable",
    sensitivity: "normal",
    confidence: 0.9,
    text,
    createdAt: "2026-04-16T10:00:00.000Z",
    metadata: {
      relativePath,
      title: "Capture Test",
    },
  };
}

async function createTempWorkspace(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "memory-lifecycle-capture-"));
  tempDirs.push(dir);
  return dir;
}

beforeEach(() => {
  _resetMemoryPluginState();
});

afterEach(async () => {
  _resetMemoryPluginState();
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe("memory lifecycle capture pipeline", () => {
  it("stages registered capture provider candidates before fallback candidates", async () => {
    const workspaceDir = await createTempWorkspace();
    registerMemoryCaptureProvider("memory-core", {
      async capture() {
        return [createCandidate("provider-candidate", "provider candidate text")];
      },
    });

    const result = await captureAndStageMemoryLifecycleCandidates({
      workspaceDir,
      source: "test-capture",
      fallbackCandidates: [createCandidate("fallback-candidate", "fallback candidate text")],
    });

    expect(result.usedFallback).toBe(false);
    expect(result.candidates.map((candidate) => candidate.id)).toEqual(["provider-candidate"]);
    const persisted = await fs.readFile(path.join(workspaceDir, "memory/2026-04-16.md"), "utf-8");
    expect(persisted).toContain("provider candidate text");
    expect(persisted).not.toContain("fallback candidate text");
  });

  it("falls back to local candidates when registered providers return no candidates", async () => {
    const workspaceDir = await createTempWorkspace();
    registerMemoryCaptureProvider("memory-core", {
      async capture() {
        return [];
      },
    });

    const result = await captureAndStageMemoryLifecycleCandidates({
      workspaceDir,
      source: "test-capture",
      fallbackCandidates: [createCandidate("fallback-candidate", "fallback candidate text")],
    });

    expect(result.usedFallback).toBe(true);
    expect(result.candidates.map((candidate) => candidate.id)).toEqual(["fallback-candidate"]);
    const persisted = await fs.readFile(path.join(workspaceDir, "memory/2026-04-16.md"), "utf-8");
    expect(persisted).toContain("fallback candidate text");
  });
});
