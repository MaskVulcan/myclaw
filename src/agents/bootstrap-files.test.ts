import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearInternalHooks,
  registerInternalHook,
  type AgentBootstrapHookContext,
} from "../hooks/internal-hooks.js";
import { clearMemoryPluginState, registerMemoryCapability } from "../plugins/memory-state.js";
import { makeTempWorkspace } from "../test-helpers/workspace.js";
import { resolveBootstrapContextForRun, resolveBootstrapFilesForRun } from "./bootstrap-files.js";
import { DEFAULT_MEMORY_FILENAME, type WorkspaceBootstrapFile } from "./workspace.js";

function registerExtraBootstrapFileHook() {
  registerInternalHook("agent:bootstrap", (event) => {
    const context = event.context as AgentBootstrapHookContext;
    context.bootstrapFiles = [
      ...context.bootstrapFiles,
      {
        name: "EXTRA.md",
        path: path.join(context.workspaceDir, "EXTRA.md"),
        content: "extra",
        missing: false,
      } as unknown as WorkspaceBootstrapFile,
    ];
  });
}

function registerMalformedBootstrapFileHook() {
  registerInternalHook("agent:bootstrap", (event) => {
    const context = event.context as AgentBootstrapHookContext;
    context.bootstrapFiles = [
      ...context.bootstrapFiles,
      {
        name: "EXTRA.md",
        filePath: path.join(context.workspaceDir, "BROKEN.md"),
        content: "broken",
        missing: false,
      } as unknown as WorkspaceBootstrapFile,
      {
        name: "EXTRA.md",
        path: 123,
        content: "broken",
        missing: false,
      } as unknown as WorkspaceBootstrapFile,
      {
        name: "EXTRA.md",
        path: "   ",
        content: "broken",
        missing: false,
      } as unknown as WorkspaceBootstrapFile,
    ];
  });
}

describe("resolveBootstrapFilesForRun", () => {
  beforeEach(() => clearInternalHooks());
  afterEach(() => clearInternalHooks());

  it("applies bootstrap hook overrides", async () => {
    registerExtraBootstrapFileHook();

    const workspaceDir = await makeTempWorkspace("openclaw-bootstrap-");
    const files = await resolveBootstrapFilesForRun({ workspaceDir });

    expect(files.some((file) => file.path === path.join(workspaceDir, "EXTRA.md"))).toBe(true);
  });

  it("drops malformed hook files with missing/invalid paths", async () => {
    registerMalformedBootstrapFileHook();

    const workspaceDir = await makeTempWorkspace("openclaw-bootstrap-");
    const warnings: string[] = [];
    const files = await resolveBootstrapFilesForRun({
      workspaceDir,
      warn: (message) => warnings.push(message),
    });

    expect(
      files.every((file) => typeof file.path === "string" && file.path.trim().length > 0),
    ).toBe(true);
    expect(warnings).toHaveLength(3);
    expect(warnings[0]).toContain('missing or invalid "path" field');
  });
});

describe("resolveBootstrapContextForRun", () => {
  beforeEach(() => clearInternalHooks());
  afterEach(() => {
    clearInternalHooks();
    clearMemoryPluginState();
  });

  it("returns context files for hook-adjusted bootstrap files", async () => {
    registerExtraBootstrapFileHook();

    const workspaceDir = await makeTempWorkspace("openclaw-bootstrap-");
    const result = await resolveBootstrapContextForRun({ workspaceDir });
    const extra = result.contextFiles.find(
      (file) => file.path === path.join(workspaceDir, "EXTRA.md"),
    );

    expect(extra?.content).toBe("extra");
  });

  it("uses heartbeat-only bootstrap files in lightweight heartbeat mode", async () => {
    const workspaceDir = await makeTempWorkspace("openclaw-bootstrap-");
    await fs.writeFile(path.join(workspaceDir, "HEARTBEAT.md"), "check inbox", "utf8");
    await fs.writeFile(path.join(workspaceDir, "SOUL.md"), "persona", "utf8");

    const files = await resolveBootstrapFilesForRun({
      workspaceDir,
      contextMode: "lightweight",
      runKind: "heartbeat",
    });

    expect(files.length).toBeGreaterThan(0);
    expect(files.every((file) => file.name === "HEARTBEAT.md")).toBe(true);
  });

  it("keeps bootstrap context empty in lightweight cron mode", async () => {
    const workspaceDir = await makeTempWorkspace("openclaw-bootstrap-");
    await fs.writeFile(path.join(workspaceDir, "HEARTBEAT.md"), "check inbox", "utf8");

    const files = await resolveBootstrapFilesForRun({
      workspaceDir,
      contextMode: "lightweight",
      runKind: "cron",
    });

    expect(files).toEqual([]);
  });

  it("suppresses BOOTSTRAP.md after the session already has an assistant reply", async () => {
    const workspaceDir = await makeTempWorkspace("openclaw-bootstrap-");
    await fs.writeFile(path.join(workspaceDir, "BOOTSTRAP.md"), "hello", "utf8");
    const sessionFile = path.join(workspaceDir, "session.jsonl");
    await fs.writeFile(
      sessionFile,
      [
        JSON.stringify({ type: "session", version: 3 }),
        JSON.stringify({
          type: "message",
          message: { role: "user", content: [{ type: "text", text: "hi" }] },
        }),
        JSON.stringify({
          type: "message",
          message: { role: "assistant", content: [{ type: "text", text: "pong" }] },
        }),
      ].join("\n"),
      "utf8",
    );

    const files = await resolveBootstrapFilesForRun({
      workspaceDir,
      sessionFile,
    });

    expect(files.some((file) => file.name === "BOOTSTRAP.md")).toBe(false);
  });

  it("keeps BOOTSTRAP.md on a session that has not replied yet", async () => {
    const workspaceDir = await makeTempWorkspace("openclaw-bootstrap-");
    await fs.writeFile(path.join(workspaceDir, "BOOTSTRAP.md"), "hello", "utf8");
    const sessionFile = path.join(workspaceDir, "session.jsonl");
    await fs.writeFile(
      sessionFile,
      [
        JSON.stringify({ type: "session", version: 3 }),
        JSON.stringify({
          type: "message",
          message: { role: "user", content: [{ type: "text", text: "hi" }] },
        }),
      ].join("\n"),
      "utf8",
    );

    const files = await resolveBootstrapFilesForRun({
      workspaceDir,
      sessionFile,
    });

    expect(files.some((file) => file.name === "BOOTSTRAP.md")).toBe(true);
  });

  it("replaces shared MEMORY.md with a scoped per-Weixin-DM memory file", async () => {
    const workspaceDir = await makeTempWorkspace("openclaw-bootstrap-");
    await fs.writeFile(path.join(workspaceDir, "MEMORY.md"), "shared memory", "utf8");

    const files = await resolveBootstrapFilesForRun({
      workspaceDir,
      sessionKey: "agent:main:openclaw-weixin:primary:direct:wx-user-1",
    });

    expect(
      files.some((file) => file.path === path.join(workspaceDir, DEFAULT_MEMORY_FILENAME)),
    ).toBe(false);
    const scopedPath = path.join(
      workspaceDir,
      "memory",
      "scopes",
      "users",
      "openclaw-weixin",
      "primary",
      "wx-user-1.md",
    );
    const scopedFile = files.find((file) => file.path === scopedPath);
    expect(scopedFile?.content).toContain("Use this file for durable notes");
    expect(scopedFile?.content).toContain("Do not store this user-specific memory");
    await expect(fs.readFile(scopedPath, "utf8")).resolves.toContain("Weixin User Scoped Memory");
  });

  it("keeps shared MEMORY.md for non-Weixin sessions", async () => {
    const workspaceDir = await makeTempWorkspace("openclaw-bootstrap-");
    await fs.writeFile(path.join(workspaceDir, "MEMORY.md"), "shared memory", "utf8");

    const files = await resolveBootstrapFilesForRun({
      workspaceDir,
      sessionKey: "agent:main:telegram:direct:user-1",
    });

    expect(
      files.some((file) => file.path === path.join(workspaceDir, DEFAULT_MEMORY_FILENAME)),
    ).toBe(true);
  });

  it("appends memory prefetch context files from the active memory capability", async () => {
    registerMemoryCapability("memory-core", {
      prefetchProvider: {
        async prefetch() {
          return [{ path: "memory/prefetch/current.md", content: "prefetched memory summary" }];
        },
      },
    });

    const workspaceDir = await makeTempWorkspace("openclaw-bootstrap-");
    const result = await resolveBootstrapContextForRun({ workspaceDir });

    expect(result.contextFiles).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: "memory/prefetch/current.md",
          content: "prefetched memory summary",
        }),
      ]),
    );
  });

  it("initializes memory lifecycle before resolving prefetch context", async () => {
    const initialize = vi.fn(async () => {});
    const prefetch = vi.fn(async () => [
      { path: "memory/prefetch/current.md", content: "prefetched memory summary" },
    ]);

    registerMemoryCapability("memory-core", {
      orchestrator: {
        initialize,
        prefetch,
      },
    });

    const workspaceDir = await makeTempWorkspace("openclaw-bootstrap-");
    await resolveBootstrapContextForRun({
      workspaceDir,
      sessionId: "session-1",
      sessionKey: "agent:main:telegram:direct:user-1",
      activeProjectId: "apollo",
    });

    expect(initialize).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceDir,
        sessionId: "session-1",
        sessionKey: "agent:main:telegram:direct:user-1",
        activeProjectId: "apollo",
        reason: "bootstrap",
      }),
    );
    expect(prefetch).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceDir,
        sessionKey: "agent:main:telegram:direct:user-1",
        activeProjectId: "apollo",
      }),
    );
  });
});
