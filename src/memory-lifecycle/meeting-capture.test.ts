import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { OpenClawConfig } from "../config/config.js";
import { captureMeetingNotesToMemory } from "./meeting-capture.js";

const tempDirs: string[] = [];

async function createTempWorkspace(): Promise<string> {
  const workspaceDir = await fs.mkdtemp(path.join(os.tmpdir(), "memory-meeting-capture-"));
  tempDirs.push(workspaceDir);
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

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe("captureMeetingNotesToMemory", () => {
  it("stages meeting notes, scoped action items, and project state updates", async () => {
    const workspaceDir = await createTempWorkspace();
    const result = await captureMeetingNotesToMemory({
      workspaceDir,
      cfg: createConfig(workspaceDir),
      sessionKey: "agent:main:main",
      activeProjectId: "apollo",
      nowMs: Date.UTC(2026, 3, 18, 9, 30, 0),
      title: "Apollo Kickoff",
      notes: "Reviewed rollout scope and agreed to freeze interface changes.",
      attendees: ["alice", "bob"],
      decisions: ["Freeze interface changes until rollout completes."],
      actionItems: [
        {
          title: "Draft rollout checklist",
          assignee: "alice",
          status: "open",
          dueAt: "2026-04-20",
        },
      ],
      projectState: {
        status: "active",
        nextSteps: ["draft rollout checklist"],
      },
    });

    expect(result.captured).toBe(true);
    expect(result.candidateCount).toBe(3);
    expect(result.actionItemCount).toBe(1);
    expect(result.targetPaths).toEqual(
      expect.arrayContaining([
        expect.stringMatching(
          /^memory\/meetings\/projects\/apollo\/2026-04-18-apollo-kickoff-[a-f0-9]{10}\.md$/,
        ),
        "memory/meetings/projects/apollo/action-items.jsonl",
        "memory/projects/apollo/events.jsonl",
      ]),
    );

    const meetingNotePath = result.targetPaths.find((entry) => entry.endsWith(".md"));
    expect(meetingNotePath).toBeTruthy();
    const meetingNote = await fs.readFile(path.join(workspaceDir, meetingNotePath!), "utf-8");
    expect(meetingNote).toContain("# Meeting Notes");
    expect(meetingNote).toContain("Apollo Kickoff");
    expect(meetingNote).toContain("Freeze interface changes");

    const actionItems = await fs.readFile(
      path.join(workspaceDir, "memory/meetings/projects/apollo/action-items.jsonl"),
      "utf-8",
    );
    expect(actionItems).toContain('"title":"Draft rollout checklist"');
    expect(actionItems).toContain('"assignee":"alice"');

    const projectState = await fs.readFile(
      path.join(workspaceDir, "memory/projects/apollo/state.json"),
      "utf-8",
    );
    expect(projectState).toContain('"projectId": "apollo"');
    expect(projectState).toContain('"status": "active"');
  });
});
