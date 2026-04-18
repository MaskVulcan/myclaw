import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  addSubagentRunForTests,
  resetSubagentRegistryForTests,
} from "../../../src/agents/subagent-registry.js";
import type { OpenClawConfig } from "../../../src/config/config.js";
import { captureDelegationMemoryOnSubagentEnded } from "./delegation-capture.js";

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

async function listFilesRecursive(rootDir: string): Promise<string[]> {
  try {
    const entries = await fs.readdir(rootDir, { withFileTypes: true });
    const files: string[] = [];
    for (const entry of entries) {
      const fullPath = path.join(rootDir, entry.name);
      if (entry.isDirectory()) {
        files.push(...(await listFilesRecursive(fullPath)));
        continue;
      }
      files.push(fullPath);
    }
    return files.sort();
  } catch {
    return [];
  }
}

afterEach(async () => {
  resetSubagentRegistryForTests({ persist: false });
  for (const target of cleanupPaths) {
    await fs.rm(target, { recursive: true, force: true });
  }
  cleanupPaths.clear();
});

describe("captureDelegationMemoryOnSubagentEnded", () => {
  it("writes scoped delegation memory, a promotable inbox candidate, and structured project state", async () => {
    const workspaceDir = await createWorkspace("memory-core-delegation-");
    const endedAt = Date.UTC(2026, 3, 16, 10, 30, 0);

    addSubagentRunForTests({
      runId: "run-release-checks",
      childSessionKey: "agent:main:subagent:release-checks",
      requesterSessionKey: "agent:main:main",
      requesterDisplayKey: "agent:main:main",
      task: "inspect release blockers and summarize next steps",
      label: "release-checks",
      cleanup: "keep",
      model: "openai-codex/gpt-5.4",
      activeProjectId: "apollo",
      workspaceDir,
      createdAt: endedAt - 60_000,
      startedAt: endedAt - 60_000,
      endedAt,
      outcome: { status: "ok" },
      frozenResultText:
        "Found two blockers: pending migration review and missing staging env vars. Recommended next steps: finish migration signoff, sync staging secrets, rerun smoke tests.",
    });

    const result = await captureDelegationMemoryOnSubagentEnded({
      cfg: createConfig(workspaceDir),
      event: {
        targetSessionKey: "agent:main:subagent:release-checks",
        targetKind: "subagent",
        reason: "subagent-complete",
        runId: "run-release-checks",
        endedAt,
        outcome: "ok",
      },
      ctx: {
        runId: "run-release-checks",
        childSessionKey: "agent:main:subagent:release-checks",
        requesterSessionKey: "agent:main:main",
      },
    });

    expect(result?.candidates).toHaveLength(3);

    const projectScopePath = path.join(workspaceDir, "memory", "scopes", "projects", "apollo.md");
    const projectEventPath = path.join(
      workspaceDir,
      "memory",
      "projects",
      "apollo",
      "events.jsonl",
    );
    const projectStatePath = path.join(workspaceDir, "memory", "projects", "apollo", "state.json");
    const inboxFiles = await listFilesRecursive(path.join(workspaceDir, "memory", "inbox"));

    expect(await fs.readFile(projectScopePath, "utf-8")).toContain(
      "pending migration review and missing staging env vars",
    );
    expect(await fs.readFile(projectEventPath, "utf-8")).toContain('"projectId":"apollo"');
    expect(await fs.readFile(projectEventPath, "utf-8")).toContain('"type":"project_event"');
    expect(await fs.readFile(projectStatePath, "utf-8")).toContain('"projectId": "apollo"');
    expect(inboxFiles.length).toBe(1);
    expect(await fs.readFile(inboxFiles[0], "utf-8")).toContain("Delegation Learning");
  });

  it("falls back to a failure summary when no final child reply was captured", async () => {
    const workspaceDir = await createWorkspace("memory-core-delegation-error-");
    const endedAt = Date.UTC(2026, 3, 16, 11, 0, 0);

    addSubagentRunForTests({
      runId: "run-broken-task",
      childSessionKey: "agent:main:subagent:broken-task",
      requesterSessionKey: "agent:main:main",
      requesterDisplayKey: "agent:main:main",
      task: "inspect the failed deployment",
      cleanup: "keep",
      workspaceDir,
      createdAt: endedAt - 45_000,
      startedAt: endedAt - 45_000,
      endedAt,
      outcome: { status: "error", error: "deployment api returned 502" },
    });

    const result = await captureDelegationMemoryOnSubagentEnded({
      cfg: createConfig(workspaceDir),
      event: {
        targetSessionKey: "agent:main:subagent:broken-task",
        targetKind: "subagent",
        reason: "subagent-error",
        runId: "run-broken-task",
        endedAt,
        outcome: "error",
        error: "deployment api returned 502",
      },
      ctx: {
        runId: "run-broken-task",
        childSessionKey: "agent:main:subagent:broken-task",
        requesterSessionKey: "agent:main:main",
      },
    });

    expect(result?.candidates).toHaveLength(1);
    const dailyNotePath = path.join(workspaceDir, "memory", "2026-04-16.md");
    const note = await fs.readFile(dailyNotePath, "utf-8");
    expect(note).toContain("Subagent error: deployment api returned 502");
    expect(note).toContain("inspect the failed deployment");
  });
});
