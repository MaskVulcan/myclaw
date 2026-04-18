import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clearMemoryPluginState } from "../plugins/memory-state.js";
import { captureLearningObservationToMemory } from "./learning-capture.js";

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

describe("captureLearningObservationToMemory", () => {
  it("writes scoped learnings, promotable inbox notes, and project state updates", async () => {
    const workspaceDir = await createTempDir("learning-capture-");

    const result = await captureLearningObservationToMemory({
      workspaceDir,
      sessionKey: "agent:main:main",
      activeProjectId: "apollo",
      category: "learning",
      title: "Project Binding",
      text: "Prefer explicit project binding over inference.",
      promotableText:
        "Prefer explicit project binding over project-id inference when staging durable memory.",
      projectState: {
        status: "active",
        nextStep: "Audit project scope propagation",
      },
      nowMs: Date.parse("2026-04-18T03:00:00.000Z"),
    });

    expect(result.captured).toBe(true);
    expect(result.category).toBe("learning");
    expect(result.candidateCount).toBe(3);
    expect(result.promotableCandidateCount).toBe(1);
    expect(result.targetPaths).toContain(".learnings/projects/apollo/LEARNINGS.md");

    const learnings = await fs.readFile(
      path.join(workspaceDir, ".learnings/projects/apollo/LEARNINGS.md"),
      "utf-8",
    );
    expect(learnings).toContain("Project Binding");
    expect(learnings).toContain("Prefer explicit project binding over inference.");

    const inboxRoot = path.join(workspaceDir, "memory/inbox/2026-04-18");
    const inboxFiles = await fs.readdir(inboxRoot);
    expect(inboxFiles).toHaveLength(1);
    const inbox = await fs.readFile(path.join(inboxRoot, inboxFiles[0] ?? ""), "utf-8");
    expect(inbox).toContain("Promotable Learning");

    const projectEvents = await fs.readFile(
      path.join(workspaceDir, "memory/projects/apollo/events.jsonl"),
      "utf-8",
    );
    expect(projectEvents).toContain('"projectId":"apollo"');

    const projectState = await fs.readFile(
      path.join(workspaceDir, "memory/projects/apollo/state.json"),
      "utf-8",
    );
    expect(projectState).toContain('"status": "active"');
  });
});
