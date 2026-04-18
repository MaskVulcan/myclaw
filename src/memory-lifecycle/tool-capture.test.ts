import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { captureSuccessfulToolResultToMemory } from "./tool-capture.js";

const cleanupPaths = new Set<string>();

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

describe("captureSuccessfulToolResultToMemory", () => {
  it("captures durable cron mutations into project-scoped memory and project events", async () => {
    const workspaceDir = await createWorkspace("memory-tool-capture-");

    const result = await captureSuccessfulToolResultToMemory({
      workspaceDir,
      sessionKey: "agent:main:main",
      activeProjectId: "apollo",
      toolName: "cron",
      toolParams: {
        action: "add",
        job: {
          name: "Apollo Reminder",
          schedule: { kind: "cron", expr: "0 9 * * 1-5", tz: "Asia/Shanghai" },
          payload: {
            kind: "systemEvent",
            text: "Check migration review before rollout.",
          },
          sessionTarget: "current",
        },
      },
      result: {
        details: {
          id: "cron-1",
          name: "Apollo Reminder",
          schedule: { kind: "cron", expr: "0 9 * * 1-5", tz: "Asia/Shanghai" },
          payload: {
            kind: "systemEvent",
            text: "Check migration review before rollout.",
          },
          sessionTarget: "current",
        },
      },
      toolCallId: "tool-call-1",
      runId: "run-1",
      nowMs: Date.UTC(2026, 3, 18, 12, 0, 0),
    });

    expect(result).toMatchObject({
      captured: true,
      candidateCount: 2,
      narrativeCandidateCount: 1,
      projectEventCandidateCount: 1,
    });

    const projectScopePath = path.join(workspaceDir, "memory", "scopes", "projects", "apollo.md");
    const projectEventPath = path.join(
      workspaceDir,
      "memory",
      "projects",
      "apollo",
      "events.jsonl",
    );
    expect(await fs.readFile(projectScopePath, "utf-8")).toContain("Cron job created.");
    expect(await fs.readFile(projectScopePath, "utf-8")).toContain("Apollo Reminder");
    expect(await fs.readFile(projectEventPath, "utf-8")).toContain(
      '"source":"openclaw-tool-capture"',
    );
    expect(await fs.readFile(projectEventPath, "utf-8")).toContain('"projectId":"apollo"');
  });

  it("skips read-only tool results that are not durable mutations", async () => {
    const workspaceDir = await createWorkspace("memory-tool-capture-skip-");

    const result = await captureSuccessfulToolResultToMemory({
      workspaceDir,
      sessionKey: "agent:main:main",
      toolName: "cron",
      toolParams: {
        action: "list",
      },
      result: {
        details: {
          jobs: [],
        },
      },
    });

    expect(result).toEqual({
      captured: false,
      skippedReason: "tool-result-not-durable",
      candidateCount: 0,
      targetPaths: [],
      narrativeCandidateCount: 0,
      projectEventCandidateCount: 0,
    });
  });

  it("captures project-scoped outbound messaging results", async () => {
    const workspaceDir = await createWorkspace("memory-tool-capture-message-");

    const result = await captureSuccessfulToolResultToMemory({
      workspaceDir,
      sessionKey: "agent:main:main",
      activeProjectId: "apollo",
      toolName: "message",
      toolParams: {
        action: "send",
        provider: "slack",
        to: "C123",
        content: "Migration review passed. Rollout can proceed.",
      },
      result: {
        details: {
          status: "ok",
        },
      },
      nowMs: Date.UTC(2026, 3, 18, 12, 30, 0),
    });

    expect(result).toMatchObject({
      captured: true,
      candidateCount: 2,
      narrativeCandidateCount: 1,
      projectEventCandidateCount: 1,
    });

    const projectScopePath = path.join(workspaceDir, "memory", "scopes", "projects", "apollo.md");
    expect(await fs.readFile(projectScopePath, "utf-8")).toContain("Outbound message sent.");
    expect(await fs.readFile(projectScopePath, "utf-8")).toContain("Migration review passed");
  });
});
