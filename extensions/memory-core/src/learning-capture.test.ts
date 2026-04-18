import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { OpenClawConfig } from "../../../src/config/config.js";
import { clearMemoryPluginState } from "../../../src/plugins/memory-state.js";
import { captureToolFailureLearningOnAfterToolCall } from "./learning-capture.js";

const cleanupPaths = new Set<string>();

async function createWorkspace(prefix: string): Promise<string> {
  const workspaceDir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  cleanupPaths.add(workspaceDir);
  return workspaceDir;
}

function createConfig(workspaceDir: string): OpenClawConfig {
  return {
    agents: {
      defaults: {
        workspace: workspaceDir,
      },
    },
  } satisfies OpenClawConfig;
}

beforeEach(() => {
  clearMemoryPluginState();
});

afterEach(async () => {
  clearMemoryPluginState();
  for (const target of cleanupPaths) {
    await fs.rm(target, { recursive: true, force: true });
  }
  cleanupPaths.clear();
});

describe("captureToolFailureLearningOnAfterToolCall", () => {
  it("captures tool failures into scoped error learnings", async () => {
    const workspaceDir = await createWorkspace("memory-core-tool-failure-");

    const result = await captureToolFailureLearningOnAfterToolCall({
      cfg: createConfig(workspaceDir),
      event: {
        toolName: "exec",
        params: {
          command: "pnpm test",
        },
        error: "command exited with code 1",
        durationMs: 4200,
        runId: "run-1",
        toolCallId: "call-1",
      },
      ctx: {
        agentId: "main",
        sessionKey: "agent:main:discord:dm:u123",
        sessionId: "session-1",
        toolName: "exec",
        toolCallId: "call-1",
      },
    });

    expect(result?.captured).toBe(true);
    const errorsPath = path.join(workspaceDir, ".learnings/users/discord/u123/ERRORS.md");
    const errors = await fs.readFile(errorsPath, "utf-8");
    expect(errors).toContain("Tool Failure: exec");
    expect(errors).toContain("command exited with code 1");
    expect(errors).toContain("pnpm test");
  });
});
