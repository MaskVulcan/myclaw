import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDefaultUnifiedMemoryPolicyState } from "../../../src/memory-lifecycle/policy-state.js";
import { resolveMemoryLifecycleSessionScopeRelativePath } from "../../../src/memory-lifecycle/staging.js";
import {
  clearMemoryPluginState,
  registerMemoryCorpusSupplement,
} from "../../../src/plugins/memory-state.js";
import {
  getAppendAgentWorkspaceFileMockCalls,
  getMemorySearchManagerMockCalls,
  getReadAgentMemoryFileMockCalls,
  resetMemoryToolMockState,
  setMemoryBackend,
  setMemoryReadFileImpl,
  setMemorySearchImpl,
  type MemoryReadParams,
} from "../../../test/helpers/memory-tool-manager-mock.js";
import { structuredMemoryCorpusSupplement } from "./structured-corpus-supplement.js";
import { createMemoryGetTool } from "./tools.js";
import {
  asOpenClawConfig,
  createAutoCitationsMemorySearchTool,
  createDefaultMemoryToolConfig,
  createMemoryGetToolOrThrow,
  createMemorySearchToolOrThrow,
  expectUnavailableMemorySearchDetails,
} from "./tools.test-helpers.js";

const tempDirs: string[] = [];

async function createTempWorkspace(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "memory-tools-recall-feedback-"));
  tempDirs.push(dir);
  return dir;
}

async function writeRecallPolicy(
  workspaceDir: string,
  overrides: Partial<{
    preferCitationBoundGets: boolean;
    preferProjectScopedSearch: boolean;
  }>,
): Promise<void> {
  const policyDir = path.join(workspaceDir, "memory", "policies");
  const policy = createDefaultUnifiedMemoryPolicyState();
  if (typeof overrides.preferCitationBoundGets === "boolean") {
    policy.recall.preferCitationBoundGets = overrides.preferCitationBoundGets;
  }
  if (typeof overrides.preferProjectScopedSearch === "boolean") {
    policy.recall.preferProjectScopedSearch = overrides.preferProjectScopedSearch;
  }
  await fs.mkdir(policyDir, { recursive: true });
  await fs.writeFile(path.join(policyDir, "current.json"), `${JSON.stringify(policy, null, 2)}\n`);
}

beforeEach(() => {
  resetMemoryToolMockState({
    backend: "builtin",
    searchImpl: async () => [
      {
        path: "MEMORY.md",
        startLine: 5,
        endLine: 7,
        score: 0.9,
        snippet: "@@ -5,3 @@\nAssistant: noted",
        source: "memory" as const,
      },
    ],
    readFileImpl: async (params: MemoryReadParams) => ({ text: "", path: params.relPath }),
  });
});

afterEach(async () => {
  clearMemoryPluginState();
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe("memory search citations", () => {
  it("appends source information when citations are enabled", async () => {
    setMemoryBackend("builtin");
    const cfg = asOpenClawConfig({
      memory: { citations: "on" },
      agents: { list: [{ id: "main", default: true }] },
    });
    const tool = createMemorySearchToolOrThrow({
      config: cfg,
      activeProjectId: "apollo",
    });
    const result = await tool.execute("call_citations_on", { query: "notes" });
    const details = result.details as { results: Array<{ snippet: string; citation?: string }> };
    expect(details.results[0]?.snippet).toMatch(/Source: MEMORY.md#L5-L7/);
    expect(details.results[0]?.citation).toBe("MEMORY.md#L5-L7");
  });

  it("leaves snippet untouched when citations are off", async () => {
    setMemoryBackend("builtin");
    const cfg = asOpenClawConfig({
      memory: { citations: "off" },
      agents: { list: [{ id: "main", default: true }] },
    });
    const tool = createMemorySearchToolOrThrow({
      config: cfg,
      activeProjectId: "apollo",
    });
    const result = await tool.execute("call_citations_off", { query: "notes" });
    const details = result.details as { results: Array<{ snippet: string; citation?: string }> };
    expect(details.results[0]?.snippet).not.toMatch(/Source:/);
    expect(details.results[0]?.citation).toBeUndefined();
  });

  it("clamps decorated snippets to qmd injected budget", async () => {
    setMemoryBackend("qmd");
    const cfg = asOpenClawConfig({
      memory: { citations: "on", backend: "qmd", qmd: { limits: { maxInjectedChars: 20 } } },
      agents: { list: [{ id: "main", default: true }] },
    });
    const tool = createMemorySearchToolOrThrow({ config: cfg });
    const result = await tool.execute("call_citations_qmd", { query: "notes" });
    const details = result.details as { results: Array<{ snippet: string; citation?: string }> };
    expect(details.results[0]?.snippet.length).toBeLessThanOrEqual(20);
  });

  it("honors auto mode for direct chats", async () => {
    setMemoryBackend("builtin");
    const tool = createAutoCitationsMemorySearchTool("agent:main:discord:dm:u123");
    const result = await tool.execute("auto_mode_direct", { query: "notes" });
    const details = result.details as { results: Array<{ snippet: string }> };
    expect(details.results[0]?.snippet).toMatch(/Source:/);
  });

  it("suppresses citations for auto mode in group chats", async () => {
    setMemoryBackend("builtin");
    const tool = createAutoCitationsMemorySearchTool("agent:main:discord:group:c123");
    const result = await tool.execute("auto_mode_group", { query: "notes" });
    const details = result.details as { results: Array<{ snippet: string }> };
    expect(details.results[0]?.snippet).not.toMatch(/Source:/);
  });

  it("surfaces preferred get bounds when recall policy enables citation-bound gets", async () => {
    const workspaceDir = await createTempWorkspace();
    await writeRecallPolicy(workspaceDir, { preferCitationBoundGets: true });

    const cfg = asOpenClawConfig({
      agents: { list: [{ id: "main", default: true, workspace: workspaceDir }] },
    });
    const tool = createMemorySearchToolOrThrow({
      config: cfg,
      agentSessionKey: "agent:main:discord:dm:u123",
    });

    const result = await tool.execute("call_citation_bound_search", { query: "notes" });
    const details = result.details as {
      results: Array<{
        preferredGet?: { path: string; from: number; lines: number; citation: string };
      }>;
      recallPolicy?: { preferCitationBoundGets?: boolean };
    };

    expect(details.recallPolicy?.preferCitationBoundGets).toBe(true);
    expect(details.results[0]?.preferredGet).toEqual({
      path: "MEMORY.md",
      from: 5,
      lines: 3,
      citation: "MEMORY.md#L5-L7",
    });
  });

  it("filters user-scoped search results to the active private scope", async () => {
    setMemorySearchImpl(async () => [
      {
        path: "memory/scopes/users/discord/u123.md",
        startLine: 1,
        endLine: 2,
        score: 0.95,
        snippet: "@@ -1,2 @@\nkeep this",
        source: "memory",
      },
      {
        path: "memory/scopes/users/discord/u999.md",
        startLine: 3,
        endLine: 4,
        score: 0.94,
        snippet: "@@ -3,2 @@\nblock this",
        source: "memory",
      },
      {
        path: "MEMORY.md",
        startLine: 5,
        endLine: 6,
        score: 0.9,
        snippet: "@@ -5,2 @@\nshared fact",
        source: "memory",
      },
    ]);

    const tool = createMemorySearchToolOrThrow({
      agentSessionKey: "agent:main:discord:dm:u123",
    });
    const result = await tool.execute("call_scope_filtered_search", { query: "notes" });
    const details = result.details as {
      results: Array<{ path: string }>;
      scopeFilter?: { blockedCount?: number };
    };

    expect(details.results.map((entry) => entry.path)).toEqual([
      "memory/scopes/users/discord/u123.md",
      "MEMORY.md",
    ]);
    expect(details.scopeFilter?.blockedCount).toBe(1);
  });

  it("filters project-scoped search results to the active project scope", async () => {
    setMemorySearchImpl(async () => [
      {
        path: "memory/projects/apollo/state.json",
        startLine: 1,
        endLine: 1,
        score: 0.95,
        snippet: "apollo project",
        source: "memory",
      },
      {
        path: "memory/projects/zeus/state.json",
        startLine: 2,
        endLine: 2,
        score: 0.94,
        snippet: "zeus project",
        source: "memory",
      },
      {
        path: "MEMORY.md",
        startLine: 3,
        endLine: 3,
        score: 0.9,
        snippet: "shared fact",
        source: "memory",
      },
    ]);

    const tool = createMemorySearchToolOrThrow({
      activeProjectId: "apollo",
    });
    const result = await tool.execute("call_project_scope_filtered_search", { query: "project" });
    const details = result.details as {
      results: Array<{ path: string }>;
      scopeFilter?: { blockedCount?: number };
    };

    expect(details.results.map((entry) => entry.path)).toEqual([
      "memory/projects/apollo/state.json",
      "MEMORY.md",
    ]);
    expect(details.scopeFilter?.blockedCount).toBe(1);
  });

  it("prioritizes matching project-scoped results when recall policy enables project preference", async () => {
    const workspaceDir = await createTempWorkspace();
    await writeRecallPolicy(workspaceDir, { preferProjectScopedSearch: true });
    setMemorySearchImpl(async () => [
      {
        path: "MEMORY.md",
        startLine: 1,
        endLine: 1,
        score: 0.99,
        snippet: "shared summary",
        source: "memory",
      },
      {
        path: "memory/projects/apollo/state.json",
        startLine: 2,
        endLine: 2,
        score: 0.92,
        snippet: "apollo specific state",
        source: "memory",
      },
    ]);

    const cfg = asOpenClawConfig({
      agents: { list: [{ id: "main", default: true, workspace: workspaceDir }] },
    });
    const tool = createMemorySearchToolOrThrow({
      config: cfg,
      activeProjectId: "apollo",
    });

    const result = await tool.execute("call_project_priority_search", { query: "apollo" });
    const details = result.details as {
      results: Array<{ path: string }>;
      recallPolicy?: { preferProjectScopedSearch?: boolean };
    };

    expect(details.recallPolicy?.preferProjectScopedSearch).toBe(true);
    expect(details.results.map((entry) => entry.path)).toEqual([
      "memory/projects/apollo/state.json",
      "MEMORY.md",
    ]);
  });

  it("merges registered structured corpus supplements into memory_search results", async () => {
    const workspaceDir = await createTempWorkspace();
    await fs.mkdir(path.join(workspaceDir, "memory", "projects", "apollo"), { recursive: true });
    await fs.writeFile(
      path.join(workspaceDir, "memory", "projects", "apollo", "state.json"),
      JSON.stringify({
        projectId: "apollo",
        status: "blocked",
        blocker: "Schema migration is waiting on API review",
        nextStep: "Finalize migration plan",
      }),
      "utf-8",
    );
    registerMemoryCorpusSupplement("structured-memory", structuredMemoryCorpusSupplement);

    const cfg = asOpenClawConfig({
      agents: { list: [{ id: "main", default: true, workspace: workspaceDir }] },
    });
    const tool = createMemorySearchToolOrThrow({
      config: cfg,
      activeProjectId: "apollo",
    });

    const result = await tool.execute("call_structured_search", { query: "migration plan" });
    const details = result.details as {
      results: Array<{ path: string; sourceType?: string; snippet: string }>;
    };

    expect(details.results).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: "memory/projects/apollo/state.json",
          sourceType: "structured-project-state",
        }),
      ]),
    );
    expect(
      details.results.find((entry) => entry.path === "memory/projects/apollo/state.json")?.snippet,
    ).toContain("migration plan");
  });
});

describe("memory tools", () => {
  it("does not throw when memory_search fails (e.g. embeddings 429)", async () => {
    setMemorySearchImpl(async () => {
      throw new Error("openai embeddings failed: 429 insufficient_quota");
    });

    const cfg = createDefaultMemoryToolConfig();
    const tool = createMemorySearchToolOrThrow({ config: cfg });

    const result = await tool.execute("call_1", { query: "hello" });
    expectUnavailableMemorySearchDetails(result.details, {
      error: "openai embeddings failed: 429 insufficient_quota",
      warning: "Memory search is unavailable because the embedding provider quota is exhausted.",
      action: "Top up or switch embedding provider, then retry memory_search.",
    });
  });

  it("does not throw when memory_get fails", async () => {
    setMemoryReadFileImpl(async (_params: MemoryReadParams) => {
      throw new Error("path required");
    });

    const tool = createMemoryGetToolOrThrow();

    const result = await tool.execute("call_2", { path: "memory/NOPE.md" });
    expect(result.details).toEqual({
      path: "memory/NOPE.md",
      text: "",
      disabled: true,
      error: "path required",
    });
  });

  it("returns empty text without error when file does not exist (ENOENT)", async () => {
    setMemoryReadFileImpl(async (_params: MemoryReadParams) => {
      return { text: "", path: "memory/2026-02-19.md" };
    });

    const tool = createMemoryGetToolOrThrow();

    const result = await tool.execute("call_enoent", { path: "memory/2026-02-19.md" });
    expect(result.details).toEqual({
      text: "",
      path: "memory/2026-02-19.md",
    });
  });

  it("uses the builtin direct memory file path for memory_get", async () => {
    setMemoryBackend("builtin");
    const tool = createMemoryGetToolOrThrow();

    const result = await tool.execute("call_builtin_fast_path", { path: "memory/2026-02-19.md" });

    expect(result.details).toEqual({
      text: "",
      path: "memory/2026-02-19.md",
    });
    expect(getReadAgentMemoryFileMockCalls()).toBe(1);
    expect(getMemorySearchManagerMockCalls()).toBe(0);
  });

  it("reuses latest search citation bounds for memory_get when recall policy enables it", async () => {
    const workspaceDir = await createTempWorkspace();
    await writeRecallPolicy(workspaceDir, { preferCitationBoundGets: true });

    const cfg = asOpenClawConfig({
      agents: { list: [{ id: "main", default: true, workspace: workspaceDir }] },
    });
    const sessionKey = "agent:main:discord:dm:u123";
    let seenReadParams: MemoryReadParams | null = null;
    setMemoryReadFileImpl(async (params: MemoryReadParams) => {
      seenReadParams = params;
      return { text: "bounded text", path: params.relPath };
    });

    const searchTool = createMemorySearchToolOrThrow({
      config: cfg,
      agentSessionKey: sessionKey,
    });
    const getTool = createMemoryGetTool({
      config: cfg,
      agentSessionKey: sessionKey,
    });
    if (!getTool) {
      throw new Error("tool missing");
    }

    await searchTool.execute("call_bound_search", { query: "notes" });
    const result = await getTool.execute("call_bound_get", { path: "MEMORY.md" });

    expect(seenReadParams).toEqual(
      expect.objectContaining({
        relPath: "MEMORY.md",
        from: 5,
        lines: 3,
      }),
    );
    expect(result.details).toEqual({
      path: "MEMORY.md",
      text: "bounded text",
      citation: "MEMORY.md#L5-L7",
      from: 5,
      lines: 3,
      recallPolicy: {
        preferCitationBoundGets: true,
        citationBound: true,
      },
    });
  });

  it("writes recall feedback for memory_search into the agent workspace ledger", async () => {
    const workspaceDir = await createTempWorkspace();
    const cfg = asOpenClawConfig({
      memory: { citations: "on" },
      agents: { list: [{ id: "main", default: true, workspace: workspaceDir }] },
    });
    const tool = createMemorySearchToolOrThrow({
      config: cfg,
      agentSessionKey: "agent:main:discord:dm:u123",
    });

    await tool.execute("call_recall_search", { query: "notes" });

    const ledgerPath = path.join(
      workspaceDir,
      "memory/ledgers/recall-feedback",
      `${new Date().toISOString().slice(0, 10)}.jsonl`,
    );
    const rows = (await fs.readFile(ledgerPath, "utf-8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    const row = rows[0] ?? {};
    expect(row.action).toBe("search");
    expect(row.query).toBe("notes");
    expect(row.sessionKey).toBe("agent:main:discord:dm:u123");
    expect(row.resultCount).toBe(1);
    expect(row.results).toEqual([
      expect.objectContaining({
        path: "MEMORY.md",
        citation: "MEMORY.md#L5-L7",
      }),
    ]);
    expect(getAppendAgentWorkspaceFileMockCalls()).toBeGreaterThanOrEqual(1);
  });

  it("writes recall feedback for memory_get into the agent workspace ledger", async () => {
    const workspaceDir = await createTempWorkspace();
    const cfg = asOpenClawConfig({
      agents: { list: [{ id: "main", default: true, workspace: workspaceDir }] },
    });
    const tool = createMemoryGetTool({
      config: cfg,
      agentSessionKey: "agent:main:discord:dm:u123",
    });
    if (!tool) {
      throw new Error("tool missing");
    }

    await tool.execute("call_recall_get", { path: "memory/2026-02-19.md", from: 3, lines: 5 });

    const ledgerPath = path.join(
      workspaceDir,
      "memory/ledgers/recall-feedback",
      `${new Date().toISOString().slice(0, 10)}.jsonl`,
    );
    const rows = (await fs.readFile(ledgerPath, "utf-8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    const row = rows[0] ?? {};
    expect(row.action).toBe("get");
    expect(row.requestPath).toBe("memory/2026-02-19.md");
    expect(row.sessionKey).toBe("agent:main:discord:dm:u123");
    expect(row.from).toBe(3);
    expect(row.lines).toBe(5);
    expect(row.returnedPath).toBe("memory/2026-02-19.md");
    expect(row.empty).toBe(true);
  });

  it("materializes structured corpus records through memory_get before raw file reads", async () => {
    const workspaceDir = await createTempWorkspace();
    await fs.mkdir(path.join(workspaceDir, "memory", "meetings"), { recursive: true });
    await fs.writeFile(
      path.join(workspaceDir, "memory", "meetings", "action-items.jsonl"),
      JSON.stringify({
        id: "ai-1",
        title: "Finalize migration plan",
        assignee: "alice",
        status: "open",
      }),
      "utf-8",
    );
    registerMemoryCorpusSupplement("structured-memory", structuredMemoryCorpusSupplement);

    const tool = createMemoryGetTool({
      config: asOpenClawConfig({
        agents: { list: [{ id: "main", default: true, workspace: workspaceDir }] },
      }),
    });
    if (!tool) {
      throw new Error("tool missing");
    }

    const result = await tool.execute("call_structured_get", {
      path: "memory/meetings/action-items.jsonl#L1",
    });

    expect(result.details).toEqual(
      expect.objectContaining({
        path: "memory/meetings/action-items.jsonl#L1",
        corpus: "meetings",
        kind: "action_item",
        sourceType: "structured-meeting-action-item",
      }),
    );
    expect((result.details as { text: string }).text).toContain("Finalize migration plan");
    expect(getReadAgentMemoryFileMockCalls()).toBe(0);
  });

  it("blocks memory_get outside the active user scope before reading the file", async () => {
    setMemoryBackend("builtin");
    const tool = createMemoryGetTool({
      config: createDefaultMemoryToolConfig(),
      agentSessionKey: "agent:main:discord:dm:u123",
    });
    if (!tool) {
      throw new Error("tool missing");
    }

    const result = await tool.execute("call_scope_blocked_get", {
      path: "memory/scopes/users/discord/u999.md",
    });

    expect(result.details).toEqual({
      path: "memory/scopes/users/discord/u999.md",
      text: "",
      disabled: true,
      error: "memory path is user-scoped and does not match the active private scope",
    });
    expect(getReadAgentMemoryFileMockCalls()).toBe(0);
  });

  it("blocks memory_get outside the active project scope before reading the file", async () => {
    setMemoryBackend("builtin");
    const tool = createMemoryGetTool({
      config: createDefaultMemoryToolConfig(),
      activeProjectId: "apollo",
    });
    if (!tool) {
      throw new Error("tool missing");
    }

    const result = await tool.execute("call_project_scope_blocked_get", {
      path: "memory/projects/zeus/state.json",
    });

    expect(result.details).toEqual({
      path: "memory/projects/zeus/state.json",
      text: "",
      disabled: true,
      error: "memory path is project-scoped and does not match the active project scope",
    });
    expect(getReadAgentMemoryFileMockCalls()).toBe(0);
  });

  it("blocks memory_get outside the active session scope before reading the file", async () => {
    setMemoryBackend("builtin");
    const tool = createMemoryGetTool({
      config: createDefaultMemoryToolConfig(),
      agentSessionKey: "agent:main:discord:dm:u123",
    });
    if (!tool) {
      throw new Error("tool missing");
    }

    const result = await tool.execute("call_session_scope_blocked_get", {
      path: resolveMemoryLifecycleSessionScopeRelativePath("agent:main:discord:dm:u999"),
    });

    expect(result.details).toEqual({
      path: resolveMemoryLifecycleSessionScopeRelativePath("agent:main:discord:dm:u999"),
      text: "",
      disabled: true,
      error: "memory path is session-scoped and does not match the active session",
    });
    expect(getReadAgentMemoryFileMockCalls()).toBe(0);
  });

  it("allows memory_get for the parent session-scoped path from a thread session", async () => {
    setMemoryBackend("builtin");
    let seenReadParams: MemoryReadParams | null = null;
    setMemoryReadFileImpl(async (params: MemoryReadParams) => {
      seenReadParams = params;
      return { text: "session-scoped text", path: params.relPath };
    });
    const parentSessionKey = "agent:main:openclaw-weixin:primary:direct:wx-user-1";
    const parentPath = resolveMemoryLifecycleSessionScopeRelativePath(parentSessionKey);
    const tool = createMemoryGetTool({
      config: createDefaultMemoryToolConfig(),
      agentSessionKey: `${parentSessionKey}:thread:0`,
    });
    if (!tool) {
      throw new Error("tool missing");
    }

    const result = await tool.execute("call_session_scope_parent_get", {
      path: parentPath,
    });

    expect(seenReadParams?.relPath).toBe(parentPath);
    expect(result.details).toEqual({
      path: parentPath,
      text: "session-scoped text",
    });
  });
});
