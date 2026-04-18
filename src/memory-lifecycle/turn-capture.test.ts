import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clearMemoryPluginState } from "../plugins/memory-state.js";
import { captureTurnInteractionToMemory } from "./turn-capture.js";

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

describe("captureTurnInteractionToMemory", () => {
  it("captures durable private preferences into scoped memory and promotable inbox", async () => {
    const workspaceDir = await createTempDir("turn-capture-private-");

    const result = await captureTurnInteractionToMemory({
      workspaceDir,
      sessionKey: "agent:main:discord:dm:u123",
      sessionCtx: {
        Provider: "discord",
        OriginatingChannel: "discord",
        OriginatingTo: "u123",
        ChatType: "direct",
      },
      userText: "记住：以后默认直接给结论，少解释，严格按 Markdown 列表输出。",
      assistantText: "我会记住，以后按这个来。",
      nowMs: Date.parse("2026-04-18T09:00:00.000Z"),
    });

    expect(result.captured).toBe(true);
    expect(result.candidateCount).toBe(2);
    expect(result.narrativeCandidateCount).toBe(1);
    expect(result.promotableCandidateCount).toBe(1);
    expect(result.targetPaths).toContain("memory/scopes/users/discord/u123.md");

    const scopedMemory = await fs.readFile(
      path.join(workspaceDir, "memory/scopes/users/discord/u123.md"),
      "utf-8",
    );
    expect(scopedMemory).toContain("# User Scoped Memory");
    expect(scopedMemory).toContain("以后默认直接给结论");

    const inboxRoot = path.join(workspaceDir, "memory/inbox/2026-04-18");
    const inboxFiles = await fs.readdir(inboxRoot);
    expect(inboxFiles).toHaveLength(1);
    const inboxNote = await fs.readFile(path.join(inboxRoot, inboxFiles[0] ?? ""), "utf-8");
    expect(inboxNote).toContain("Promotable Turn Guidance");
  });

  it("captures project-scoped user corrections into learnings, promotable inbox, and project events", async () => {
    const workspaceDir = await createTempDir("turn-capture-project-");

    const result = await captureTurnInteractionToMemory({
      workspaceDir,
      sessionKey: "agent:main:main",
      activeProjectId: "apollo",
      userText: "以后项目绑定必须显式传 activeProjectId，不要再猜 project scope。",
      assistantText: "收到，我会改。",
      nowMs: Date.parse("2026-04-18T10:00:00.000Z"),
    });

    expect(result.captured).toBe(true);
    expect(result.candidateCount).toBe(4);
    expect(result.narrativeCandidateCount).toBe(1);
    expect(result.learningCandidateCount).toBe(1);
    expect(result.promotableCandidateCount).toBe(1);
    expect(result.targetPaths).toContain("memory/scopes/projects/apollo.md");
    expect(result.targetPaths).toContain(".learnings/projects/apollo/ERRORS.md");
    expect(result.targetPaths).toContain("memory/projects/apollo/events.jsonl");

    const projectScope = await fs.readFile(
      path.join(workspaceDir, "memory/scopes/projects/apollo.md"),
      "utf-8",
    );
    expect(projectScope).toContain("activeProjectId");

    const errors = await fs.readFile(
      path.join(workspaceDir, ".learnings/projects/apollo/ERRORS.md"),
      "utf-8",
    );
    expect(errors).toContain("User correction captured from a completed turn.");

    const projectEvents = await fs.readFile(
      path.join(workspaceDir, "memory/projects/apollo/events.jsonl"),
      "utf-8",
    );
    expect(projectEvents).toContain('"projectId":"apollo"');
  });

  it("skips duplicate private narrative capture for weixin while still recording learnings", async () => {
    const workspaceDir = await createTempDir("turn-capture-weixin-");

    const result = await captureTurnInteractionToMemory({
      workspaceDir,
      sessionKey: "agent:main:openclaw-weixin:primary:direct:wx-user-1",
      sessionCtx: {
        Provider: "openclaw-weixin",
        OriginatingChannel: "openclaw-weixin",
        OriginatingTo: "wx-user-1",
        ChatType: "direct",
      },
      userText: "以后不要再猜项目归属，必须让我显式指定。",
      assistantText: "收到，我会改。",
      nowMs: Date.parse("2026-04-18T11:00:00.000Z"),
    });

    expect(result.captured).toBe(true);
    expect(result.candidateCount).toBe(2);
    expect(result.narrativeCandidateCount).toBe(0);
    expect(result.learningCandidateCount).toBe(1);
    expect(result.promotableCandidateCount).toBe(1);
    expect(result.targetPaths).not.toContain(
      "memory/scopes/users/openclaw-weixin/primary/wx-user-1.md",
    );
    expect(result.targetPaths).toContain(
      ".learnings/users/openclaw-weixin/primary/wx-user-1/ERRORS.md",
    );

    const errors = await fs.readFile(
      path.join(workspaceDir, ".learnings/users/openclaw-weixin/primary/wx-user-1/ERRORS.md"),
      "utf-8",
    );
    expect(errors).toContain("以后不要再猜项目归属");
  });
});
