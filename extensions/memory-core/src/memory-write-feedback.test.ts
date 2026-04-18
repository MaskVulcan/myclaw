import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { memoryWriteFeedbackObserver } from "./memory-write-feedback.js";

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

describe("memoryWriteFeedbackObserver", () => {
  it("writes memory write feedback ledger entries for successful persists", async () => {
    const workspaceDir = await createWorkspace("memory-write-feedback-");

    await memoryWriteFeedbackObserver.observe({
      workspaceDir,
      nowMs: Date.UTC(2026, 3, 18, 13, 0, 0),
      candidate: {
        id: "candidate-1",
        source: "openclaw-tool-capture",
        scope: {
          visibility: "project",
          projectId: "apollo",
          sessionKey: "agent:main:main",
        },
        memoryType: "safe_ops_event",
        durability: "durable",
        sensitivity: "normal",
        confidence: 0.84,
        text: "Cron job created.",
        createdAt: "2026-04-18T13:00:00.000Z",
      },
      effectiveCandidate: {
        id: "candidate-1",
        source: "openclaw-tool-capture",
        scope: {
          visibility: "project",
          projectId: "apollo",
          sessionKey: "agent:main:main",
        },
        memoryType: "safe_ops_event",
        durability: "durable",
        sensitivity: "normal",
        confidence: 0.84,
        text: "Cron job created.",
        createdAt: "2026-04-18T13:00:00.000Z",
        metadata: {
          title: "Cron Created: Apollo Reminder",
        },
      },
      requestedTarget: {
        kind: "project_scope",
        mode: "narrative",
        relativePath: "memory/scopes/projects/apollo.md",
      },
      target: {
        kind: "project_scope",
        mode: "narrative",
        relativePath: "memory/scopes/projects/apollo.md",
      },
      persisted: {
        target: {
          kind: "project_scope",
          mode: "narrative",
          relativePath: "memory/scopes/projects/apollo.md",
        },
        action: "append",
        absolutePath: path.join(workspaceDir, "memory", "scopes", "projects", "apollo.md"),
        ledgerRelativePath: "memory/steward/runs/2026-04-18.jsonl",
        auxiliaryRelativePaths: ["memory/projects/apollo/events.jsonl"],
      },
      governanceAllowed: true,
      blockedReasons: [],
      promotionEligible: false,
      recommendedPromotionTarget: undefined,
      promotionRequiresApproval: false,
    });

    const ledger = await fs.readFile(
      path.join(workspaceDir, "memory", "ledgers", "write-feedback", "2026-04-18.jsonl"),
      "utf-8",
    );
    expect(ledger).toContain('"type":"memory-write-feedback"');
    expect(ledger).toContain('"candidateId":"candidate-1"');
    expect(ledger).toContain('"target":"memory/scopes/projects/apollo.md"');
    expect(ledger).toContain('"projectId":"apollo"');
  });
});
