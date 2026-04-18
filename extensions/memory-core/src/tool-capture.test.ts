import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { OpenClawConfig } from "../../../src/config/config.js";
import { captureSuccessfulToolResultOnAfterToolCall } from "./tool-capture.js";

const cleanupPaths = new Set<string>();

function createConfig(workspaceDir: string): OpenClawConfig {
  return {
    agents: {
      defaults: {
        workspace: workspaceDir,
      },
    },
  } satisfies OpenClawConfig;
}

async function createWorkspace(prefix: string): Promise<string> {
  const workspaceDir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  cleanupPaths.add(workspaceDir);
  return workspaceDir;
}

afterEach(async () => {
  for (const target of cleanupPaths) {
    await fs.rm(target, { recursive: true, force: true });
  }
  cleanupPaths.clear();
});

describe("captureSuccessfulToolResultOnAfterToolCall", () => {
  it("captures successful after_tool_call results with explicit project scope", async () => {
    const workspaceDir = await createWorkspace("memory-core-tool-capture-");

    const result = await captureSuccessfulToolResultOnAfterToolCall({
      cfg: createConfig(workspaceDir),
      event: {
        toolName: "cron",
        params: {
          action: "add",
          job: {
            name: "Apollo Reminder",
          },
        },
        result: {
          details: {
            id: "cron-1",
            name: "Apollo Reminder",
          },
        },
        runId: "run-1",
        toolCallId: "tool-call-1",
      },
      ctx: {
        agentId: "main",
        sessionKey: "agent:main:main",
        activeProjectId: "apollo",
        toolName: "cron",
        runId: "run-1",
        toolCallId: "tool-call-1",
      },
    });

    expect(result).toMatchObject({
      captured: true,
      candidateCount: 2,
    });
    expect(
      await fs.readFile(
        path.join(workspaceDir, "memory", "scopes", "projects", "apollo.md"),
        "utf-8",
      ),
    ).toContain("Apollo Reminder");
  });
});
