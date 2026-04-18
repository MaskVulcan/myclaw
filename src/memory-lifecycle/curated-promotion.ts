import fs from "node:fs";
import path from "node:path";
import { appendFileWithinRoot } from "../infra/fs-safe.js";
import { parseFrontmatterBlock } from "../markdown/frontmatter.js";
import {
  consolidateCuratedMemoryTarget,
  isCuratedTarget,
  type CuratedPromotionCandidate,
} from "./curated-consolidation.js";
import { loadUnifiedMemoryPolicyState, shouldAutoApplyCuratedTarget } from "./policy-state.js";

const PROMOTION_LEDGER_ROOT = "memory/promotions";
const SAFE_OPS_LEDGER_PATH = "memory/ledgers/safe-ops.jsonl";

type ParsedInboxCandidate = CuratedPromotionCandidate;

type PromotionLedgerEvaluation = {
  candidateId: string;
  recommendedTarget?: string;
  eligible: boolean;
  requiresApproval: boolean;
};

type PromotionLedgerApply = {
  candidateId: string;
  status?: string;
  target?: string;
};

export type CuratedPromotionPlan = {
  candidateId: string;
  candidatePath: string;
  title: string;
  recommendedTarget?: string;
  action: "promote" | "pending_approval" | "skip";
  reason: string;
};

export type CuratedPromotionResult = {
  generatedAt: string;
  workspaceDir: string;
  scannedCandidates: number;
  promotedCount: number;
  pendingApprovalCount: number;
  skippedCount: number;
  plans: CuratedPromotionPlan[];
};

function extractMarkdownHeading(content: string): string | null {
  for (const line of content.split(/\r?\n/u)) {
    if (line.startsWith("# ")) {
      const heading = line.slice(2).trim();
      return heading || null;
    }
  }
  return null;
}

function extractMarkdownBulletSection(content: string, heading: string): string[] {
  const lines = content.split(/\r?\n/u);
  const startIndex = lines.findIndex((line) => line.trim() === heading);
  if (startIndex < 0) {
    return [];
  }
  const items: string[] = [];
  for (let index = startIndex + 1; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    const trimmed = line.trim();
    if (trimmed.startsWith("## ")) {
      break;
    }
    if (trimmed.startsWith("- ")) {
      items.push(trimmed.slice(2).trim());
    }
  }
  return dedupePreserveOrder(items);
}

function dedupePreserveOrder(values: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    const normalized = value.trim();
    if (!normalized || seen.has(normalized)) {
      continue;
    }
    seen.add(normalized);
    out.push(normalized);
  }
  return out;
}

function listMarkdownFilesRecursive(rootDir: string): string[] {
  if (!fs.existsSync(rootDir)) {
    return [];
  }
  const out: string[] = [];
  for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
    const fullPath = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listMarkdownFilesRecursive(fullPath));
      continue;
    }
    if (entry.isFile() && entry.name.toLowerCase().endsWith(".md")) {
      out.push(fullPath);
    }
  }
  return out;
}

function parseInboxCandidate(params: {
  workspaceDir: string;
  absolutePath: string;
}): ParsedInboxCandidate | null {
  const content = fs.readFileSync(params.absolutePath, "utf-8");
  const frontmatter = parseFrontmatterBlock(content);
  if (frontmatter.type !== "steward-memory-candidate") {
    return null;
  }
  const candidateId = frontmatter.candidate_id?.trim();
  if (!candidateId) {
    return null;
  }
  const relativePath = path.relative(params.workspaceDir, params.absolutePath).replace(/\\/g, "/");
  const tagsRaw = frontmatter.tags?.trim();
  const tags = tagsRaw
    ? dedupePreserveOrder(
        tagsRaw
          .replace(/^\[|\]$/g, "")
          .split(",")
          .map((item) => item.replace(/^"+|"+$/g, "").trim()),
      )
    : [];

  return {
    candidateId,
    relativePath,
    title: extractMarkdownHeading(content) ?? path.basename(relativePath, ".md"),
    memoryType: frontmatter.memory_type?.trim(),
    visibility: frontmatter.visibility?.trim(),
    sensitivity: frontmatter.sensitivity?.trim(),
    facts: extractMarkdownBulletSection(content, "## Candidate Durable Facts"),
    evidence: extractMarkdownBulletSection(content, "## Evidence"),
    tags,
  };
}

function readJsonLines(filePath: string): unknown[] {
  const raw = fs.readFileSync(filePath, "utf-8");
  return raw
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean)
    .flatMap((line) => {
      try {
        return [JSON.parse(line) as unknown];
      } catch {
        return [];
      }
    });
}

function readPromotionLedgerState(workspaceDir: string): {
  evaluations: Map<string, PromotionLedgerEvaluation>;
  applies: Map<string, PromotionLedgerApply>;
} {
  const rootDir = path.join(workspaceDir, PROMOTION_LEDGER_ROOT);
  const evaluations = new Map<string, PromotionLedgerEvaluation>();
  const applies = new Map<string, PromotionLedgerApply>();
  if (!fs.existsSync(rootDir)) {
    return { evaluations, applies };
  }

  const ledgerFiles = fs
    .readdirSync(rootDir)
    .filter((entry) => entry.toLowerCase().endsWith(".jsonl"))
    .map((entry) => path.join(rootDir, entry))
    .toSorted();

  for (const ledgerFile of ledgerFiles) {
    for (const row of readJsonLines(ledgerFile)) {
      if (!row || typeof row !== "object" || Array.isArray(row)) {
        continue;
      }
      const record = row as Record<string, unknown>;
      const type = typeof record.type === "string" ? record.type : "";
      const candidateId = typeof record.candidateId === "string" ? record.candidateId : "";
      if (!candidateId) {
        continue;
      }
      if (type === "memory-promotion-evaluation") {
        evaluations.set(candidateId, {
          candidateId,
          recommendedTarget:
            typeof record.recommendedTarget === "string" ? record.recommendedTarget : undefined,
          eligible: record.eligible === true,
          requiresApproval: record.requiresApproval === true,
        });
      } else if (type === "memory-promotion-apply") {
        applies.set(candidateId, {
          candidateId,
          status: typeof record.status === "string" ? record.status : undefined,
          target: typeof record.target === "string" ? record.target : undefined,
        });
      }
    }
  }

  return { evaluations, applies };
}

async function appendPromotionApplyLedger(params: {
  workspaceDir: string;
  candidate: ParsedInboxCandidate;
  target?: string;
  status: "promoted" | "pending_approval" | "skipped";
  reason: string;
}): Promise<void> {
  const ledgerRelativePath = `${PROMOTION_LEDGER_ROOT}/${new Date().toISOString().slice(0, 10)}.jsonl`;
  const line = `${JSON.stringify({
    type: "memory-promotion-apply",
    createdAt: new Date().toISOString(),
    candidateId: params.candidate.candidateId,
    candidatePath: params.candidate.relativePath,
    target: params.target,
    status: params.status,
    reason: params.reason,
  })}\n`;
  await appendFileWithinRoot({
    rootDir: params.workspaceDir,
    relativePath: ledgerRelativePath,
    data: line,
    encoding: "utf-8",
  });
  await appendFileWithinRoot({
    rootDir: params.workspaceDir,
    relativePath: SAFE_OPS_LEDGER_PATH,
    data: `${JSON.stringify({
      type: "memory-curated-promotion",
      createdAt: new Date().toISOString(),
      candidateId: params.candidate.candidateId,
      candidatePath: params.candidate.relativePath,
      target: params.target,
      status: params.status,
      reason: params.reason,
    })}\n`,
    encoding: "utf-8",
  });
}

export async function promoteEligibleCuratedMemoryCandidates(params: {
  workspaceDir: string;
  limit?: number;
}): Promise<CuratedPromotionResult> {
  const inboxRoot = path.join(params.workspaceDir, "memory", "inbox");
  const candidateFiles = listMarkdownFilesRecursive(inboxRoot)
    .toSorted()
    .toReversed()
    .slice(0, params.limit ?? 50);
  const parsedCandidates = candidateFiles
    .map((absolutePath) => parseInboxCandidate({ workspaceDir: params.workspaceDir, absolutePath }))
    .filter((candidate): candidate is ParsedInboxCandidate => Boolean(candidate));
  const policy = loadUnifiedMemoryPolicyState({
    workspaceDir: params.workspaceDir,
  });
  const ledgerState = readPromotionLedgerState(params.workspaceDir);
  const plans: CuratedPromotionPlan[] = [];

  for (const candidate of parsedCandidates) {
    const evaluation = ledgerState.evaluations.get(candidate.candidateId);
    const applied = ledgerState.applies.get(candidate.candidateId);
    if (applied?.status === "promoted") {
      plans.push({
        candidateId: candidate.candidateId,
        candidatePath: candidate.relativePath,
        title: candidate.title,
        recommendedTarget: applied.target ?? evaluation?.recommendedTarget,
        action: "skip",
        reason: "already promoted",
      });
      continue;
    }

    const target = evaluation?.recommendedTarget;
    if (!evaluation?.eligible || !target || !isCuratedTarget(target)) {
      plans.push({
        candidateId: candidate.candidateId,
        candidatePath: candidate.relativePath,
        title: candidate.title,
        recommendedTarget: target,
        action: "skip",
        reason: "no eligible curated promotion target",
      });
      continue;
    }

    if (evaluation.requiresApproval) {
      plans.push({
        candidateId: candidate.candidateId,
        candidatePath: candidate.relativePath,
        title: candidate.title,
        recommendedTarget: target,
        action: "pending_approval",
        reason: "promotion requires approval",
      });
      await appendPromotionApplyLedger({
        workspaceDir: params.workspaceDir,
        candidate,
        target,
        status: "pending_approval",
        reason: "promotion requires approval",
      });
      continue;
    }

    if (!shouldAutoApplyCuratedTarget({ policy, target })) {
      plans.push({
        candidateId: candidate.candidateId,
        candidatePath: candidate.relativePath,
        title: candidate.title,
        recommendedTarget: target,
        action: "pending_approval",
        reason: "memory policy disabled auto-apply for curated target",
      });
      await appendPromotionApplyLedger({
        workspaceDir: params.workspaceDir,
        candidate,
        target,
        status: "pending_approval",
        reason: "memory policy disabled auto-apply for curated target",
      });
      continue;
    }

    await consolidateCuratedMemoryTarget({
      workspaceDir: params.workspaceDir,
      candidate,
      target,
    });
    await appendPromotionApplyLedger({
      workspaceDir: params.workspaceDir,
      candidate,
      target,
      status: "promoted",
      reason: "auto-promoted from eligible curated candidate",
    });
    plans.push({
      candidateId: candidate.candidateId,
      candidatePath: candidate.relativePath,
      title: candidate.title,
      recommendedTarget: target,
      action: "promote",
      reason: "auto-promoted from eligible curated candidate",
    });
  }

  return {
    generatedAt: new Date().toISOString(),
    workspaceDir: params.workspaceDir,
    scannedCandidates: parsedCandidates.length,
    promotedCount: plans.filter((plan) => plan.action === "promote").length,
    pendingApprovalCount: plans.filter((plan) => plan.action === "pending_approval").length,
    skippedCount: plans.filter((plan) => plan.action === "skip").length,
    plans,
  };
}
