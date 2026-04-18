import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clearMemoryPluginState } from "../plugins/memory-state.js";
import { captureCronRunToMemory } from "./cron-capture.js";

const tempDirs: string[] = [];

async function createTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

beforeEach(() => {
  clearMemoryPluginState();
});

afterEach(async () => {
  clearMemoryPluginState();
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe("captureCronRunToMemory", () => {
  it("writes cron summaries, scoped error learnings, and project state updates", async () => {
    const workspaceDir = await createTempDir("cron-capture-");

    const result = await captureCronRunToMemory({
      workspaceDir,
      sessionKey: "agent:main:main",
      activeProjectId: "apollo",
      jobId: "nightly-rollout-review",
      jobName: "Nightly Rollout Review",
      status: "error",
      summary: "Migration review is still blocking rollout.",
      error: "staging smoke tests timed out",
      durationMs: 12_000,
      deliveryStatus: "not-requested",
      projectState: {
        status: "blocked",
        blockers: ["migration review", "staging smoke tests"],
      },
      nowMs: Date.parse("2026-04-18T04:00:00.000Z"),
    });

    expect(result.captured).toBe(true);
    expect(result.candidateCount).toBe(3);
    expect(result.errorCandidateCount).toBe(1);
    expect(result.targetPaths).toContain("memory/scopes/projects/apollo.md");
    expect(result.targetPaths).toContain(".learnings/projects/apollo/ERRORS.md");

    const projectNarrative = await fs.readFile(
      path.join(workspaceDir, "memory/scopes/projects/apollo.md"),
      "utf-8",
    );
    expect(projectNarrative).toContain("Nightly Rollout Review");
    expect(projectNarrative).toContain("Migration review is still blocking rollout.");

    const errors = await fs.readFile(
      path.join(workspaceDir, ".learnings/projects/apollo/ERRORS.md"),
      "utf-8",
    );
    expect(errors).toContain("Cron Failure");
    expect(errors).toContain("staging smoke tests timed out");

    const projectEvents = await fs.readFile(
      path.join(workspaceDir, "memory/projects/apollo/events.jsonl"),
      "utf-8",
    );
    expect(projectEvents).toContain('"type":"project_event"');

    const projectState = await fs.readFile(
      path.join(workspaceDir, "memory/projects/apollo/state.json"),
      "utf-8",
    );
    expect(projectState).toContain('"status": "blocked"');
  });
});
