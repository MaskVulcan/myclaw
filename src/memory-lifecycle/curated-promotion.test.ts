import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { MemoryLifecycleCandidate } from "../plugins/memory-state.js";
import { _resetMemoryPluginState } from "../plugins/memory-state.js";
import { promoteEligibleCuratedMemoryCandidates } from "./curated-promotion.js";
import { stageMemoryLifecycleCandidate } from "./pipeline.js";

const tempDirs: string[] = [];

function createCandidate(
  overrides: Partial<MemoryLifecycleCandidate> = {},
): MemoryLifecycleCandidate {
  return {
    id: "candidate-1",
    source: "test-source",
    agentId: "main",
    sessionKey: "agent:main:main",
    scope: {
      visibility: "shared",
      sessionKey: "agent:main:main",
    },
    memoryType: "long_term_fact",
    durability: "promotable",
    sensitivity: "normal",
    confidence: 0.84,
    text: "- Keep workflow rules explicit.\n- Prefer agent ownership boundaries.",
    evidence: ["observed in repeated requests"],
    tags: ["workflow"],
    createdAt: "2026-02-16T15:00:00.000Z",
    ...overrides,
  };
}

async function createTempWorkspace(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "memory-curated-promotion-"));
  tempDirs.push(dir);
  return dir;
}

beforeEach(() => {
  _resetMemoryPluginState();
});

afterEach(async () => {
  _resetMemoryPluginState();
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe("curated memory promotion", () => {
  it("promotes eligible shared candidates into curated files", async () => {
    const workspaceDir = await createTempWorkspace();
    const staged = await stageMemoryLifecycleCandidate({
      workspaceDir,
      candidate: createCandidate(),
    });
    expect(staged.promotion.recommendedTarget).toBe("AGENTS.md");

    const result = await promoteEligibleCuratedMemoryCandidates({ workspaceDir });
    expect(result.promotedCount).toBe(1);
    expect(result.pendingApprovalCount).toBe(0);

    const agentsFile = await fs.readFile(path.join(workspaceDir, "AGENTS.md"), "utf-8");
    expect(agentsFile).toContain("# Agents");
    expect(agentsFile).toContain("<!-- memory-curated:begin AGENTS.md -->");
    expect(agentsFile).toContain("Promoted Workflow Memory");
    expect(agentsFile).toContain("### Stable Facts");
    expect(agentsFile).toContain("### Source Entries");
    expect(agentsFile).toContain("Keep workflow rules explicit.");
    expect(agentsFile).toContain("memory-candidate:candidate-1");

    const applyDate = new Date().toISOString().slice(0, 10);
    const promotionLedger = await fs.readFile(
      path.join(workspaceDir, `memory/promotions/${applyDate}.jsonl`),
      "utf-8",
    );
    expect(promotionLedger).toContain('"type":"memory-promotion-apply"');
    expect(promotionLedger).toContain('"status":"promoted"');
  });

  it("dedupes stable facts across promoted entries while keeping source provenance", async () => {
    const workspaceDir = await createTempWorkspace();
    await stageMemoryLifecycleCandidate({
      workspaceDir,
      candidate: createCandidate({
        id: "candidate-1",
        text: "- Keep workflow rules explicit.\n- Prefer agent ownership boundaries.",
      }),
    });
    await stageMemoryLifecycleCandidate({
      workspaceDir,
      candidate: createCandidate({
        id: "candidate-2",
        text: "- Keep workflow rules explicit.\n- Promote durable operating rules.",
      }),
    });

    const result = await promoteEligibleCuratedMemoryCandidates({ workspaceDir });
    expect(result.promotedCount).toBe(2);

    const agentsFile = await fs.readFile(path.join(workspaceDir, "AGENTS.md"), "utf-8");
    const stableFactsSection = agentsFile.split("### Source Entries")[0] ?? "";
    expect((stableFactsSection.match(/Keep workflow rules explicit\./g) ?? []).length).toBe(1);
    expect(agentsFile).toContain("memory-candidate:candidate-1");
    expect(agentsFile).toContain("memory-candidate:candidate-2");
  });

  it("does not re-promote already promoted candidates", async () => {
    const workspaceDir = await createTempWorkspace();
    await stageMemoryLifecycleCandidate({
      workspaceDir,
      candidate: createCandidate(),
    });

    const first = await promoteEligibleCuratedMemoryCandidates({ workspaceDir });
    const second = await promoteEligibleCuratedMemoryCandidates({ workspaceDir });

    expect(first.promotedCount).toBe(1);
    expect(second.promotedCount).toBe(0);
    expect(second.plans[0]?.reason).toBe("already promoted");
  });

  it("preserves manual curated file content while appending managed promoted memory", async () => {
    const workspaceDir = await createTempWorkspace();
    await fs.writeFile(
      path.join(workspaceDir, "AGENTS.md"),
      ["# Agents", "", "## Manual Rules", "- Keep commit scopes tight."].join("\n"),
      "utf-8",
    );
    await stageMemoryLifecycleCandidate({
      workspaceDir,
      candidate: createCandidate({
        id: "candidate-3",
        text: "- Keep workflow rules explicit.\n- Prefer agent ownership boundaries.",
      }),
    });

    await promoteEligibleCuratedMemoryCandidates({ workspaceDir });

    const agentsFile = await fs.readFile(path.join(workspaceDir, "AGENTS.md"), "utf-8");
    expect(agentsFile).toContain("## Manual Rules");
    expect(agentsFile).toContain("- Keep commit scopes tight.");
    expect(agentsFile).toContain("<!-- memory-curated:begin AGENTS.md -->");
    expect(agentsFile).toContain("memory-candidate:candidate-3");
  });

  it("migrates legacy appended curated sections into the managed consolidated block", async () => {
    const workspaceDir = await createTempWorkspace();
    await fs.writeFile(
      path.join(workspaceDir, "AGENTS.md"),
      [
        "# Agents",
        "",
        "## Promoted Workflow Memory",
        "",
        "### Legacy Workflow Rule",
        "<!-- memory-candidate:candidate-legacy -->",
        "",
        "- Candidate: [[memory/inbox/2026-02-16/legacy]]",
        "- Memory Type: long_term_fact",
        "- Visibility: shared",
        "- Sensitivity: normal",
        "",
        "#### Durable Facts",
        "- Keep workflow rules explicit.",
        "",
        "#### Evidence",
        "- imported from legacy format",
        "",
      ].join("\n"),
      "utf-8",
    );
    await stageMemoryLifecycleCandidate({
      workspaceDir,
      candidate: createCandidate({
        id: "candidate-4",
        text: "- Prefer agent ownership boundaries.\n- Review promotion output in steward runs.",
      }),
    });

    await promoteEligibleCuratedMemoryCandidates({ workspaceDir });

    const agentsFile = await fs.readFile(path.join(workspaceDir, "AGENTS.md"), "utf-8");
    expect(agentsFile).toContain("<!-- memory-curated:begin AGENTS.md -->");
    expect(agentsFile).toContain("memory-candidate:candidate-legacy");
    expect(agentsFile).toContain("memory-candidate:candidate-4");
    expect((agentsFile.match(/## Promoted Workflow Memory/g) ?? []).length).toBe(1);
  });

  it("holds private candidates for approval instead of promoting to shared curated files", async () => {
    const workspaceDir = await createTempWorkspace();
    await stageMemoryLifecycleCandidate({
      workspaceDir,
      candidate: createCandidate({
        id: "candidate-2",
        scope: {
          visibility: "private",
          channelId: "telegram",
          userId: "user-1",
          chatId: "user-1",
          sessionKey: "agent:main:telegram:direct:user-1",
        },
        memoryType: "preference",
        tags: ["style"],
      }),
    });

    const result = await promoteEligibleCuratedMemoryCandidates({ workspaceDir });
    expect(result.promotedCount).toBe(0);
    expect(result.pendingApprovalCount).toBe(1);
    await expect(fs.access(path.join(workspaceDir, "SOUL.md"))).rejects.toThrow();

    const applyDate = new Date().toISOString().slice(0, 10);
    const promotionLedger = await fs.readFile(
      path.join(workspaceDir, `memory/promotions/${applyDate}.jsonl`),
      "utf-8",
    );
    expect(promotionLedger).toContain('"status":"pending_approval"');
  });

  it("respects the effective memory policy when auto-apply is disabled for a curated target", async () => {
    const workspaceDir = await createTempWorkspace();
    await fs.mkdir(path.join(workspaceDir, "memory", "policies"), { recursive: true });
    await fs.writeFile(
      path.join(workspaceDir, "memory", "policies", "current.json"),
      JSON.stringify(
        {
          version: 1,
          updatedAt: "2026-02-16T15:30:00.000Z",
          promotion: {
            defaultMinimumConfidence: 0.7,
            nonSharedScopeMinimumConfidence: 0.7,
            targetMinimumConfidence: {},
            autoApplyCuratedTargets: {
              "MEMORY.md": true,
              "SOUL.md": true,
              "AGENTS.md": false,
              "TOOLS.md": true,
            },
          },
          recall: {
            preferCitationBoundGets: false,
          },
          evolution: {
            appliedRecommendationIds: [],
          },
        },
        null,
        2,
      ),
      "utf-8",
    );
    await stageMemoryLifecycleCandidate({
      workspaceDir,
      candidate: createCandidate({
        id: "candidate-policy",
        tags: ["workflow"],
      }),
    });

    const result = await promoteEligibleCuratedMemoryCandidates({ workspaceDir });
    expect(result.promotedCount).toBe(0);
    expect(result.pendingApprovalCount).toBe(1);
    expect(result.plans[0]?.reason).toBe("memory policy disabled auto-apply for curated target");
    await expect(fs.access(path.join(workspaceDir, "AGENTS.md"))).rejects.toThrow();
  });
});
