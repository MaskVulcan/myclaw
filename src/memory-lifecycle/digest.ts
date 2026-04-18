import { appendFileWithinRoot, writeFileWithinRoot } from "../infra/fs-safe.js";
import { collectUnifiedBriefingSources } from "./briefing-sources.js";

const SAFE_OPS_LEDGER_PATH = "memory/ledgers/safe-ops.jsonl";
const DIGEST_LEDGER_ROOT = "memory/ledgers/digests";

export type MemoryDailyDigestResult = {
  generatedAt: string;
  workspaceDir: string;
  digestPath: string;
  artifactPaths: string[];
  ledgerPaths: string[];
  sectionCounts: {
    narrativeHighlights: number;
    learningHighlights: number;
    meetingActionItems: number;
    projectHighlights: number;
    corpusHighlights: number;
    memoryWriteHighlights: number;
  };
  highlights: string[];
};

function renderSection(title: string, items: string[]): string[] {
  if (items.length === 0) {
    return [`## ${title}`, "", "- None", ""];
  }
  return [`## ${title}`, "", ...items.map((item) => `- ${item}`), ""];
}

function renderDigestMarkdown(params: {
  generatedAt: string;
  digestDate: string;
  sectionCounts: MemoryDailyDigestResult["sectionCounts"];
  highlights: string[];
  narrativeHighlights: string[];
  learningHighlights: string[];
  meetingHighlights: string[];
  projectHighlights: string[];
  corpusHighlights: string[];
  memoryWriteHighlights: string[];
}): string {
  const lines = [
    `# Daily Digest ${params.digestDate}`,
    "",
    `Generated at: ${params.generatedAt}`,
    "",
    "## Summary",
    `- Narrative highlights: ${String(params.sectionCounts.narrativeHighlights)}`,
    `- Learning highlights: ${String(params.sectionCounts.learningHighlights)}`,
    `- Meeting action items: ${String(params.sectionCounts.meetingActionItems)}`,
    `- Project highlights: ${String(params.sectionCounts.projectHighlights)}`,
    `- Corpus highlights: ${String(params.sectionCounts.corpusHighlights)}`,
    `- Memory write highlights: ${String(params.sectionCounts.memoryWriteHighlights)}`,
    "",
    ...renderSection("Top Highlights", params.highlights),
    ...renderSection("Narrative Memory", params.narrativeHighlights),
    ...renderSection("Learnings", params.learningHighlights),
    ...renderSection("Meetings", params.meetingHighlights),
    ...renderSection("Projects", params.projectHighlights),
    ...renderSection("Corpus", params.corpusHighlights),
    ...renderSection("Memory Writes", params.memoryWriteHighlights),
  ];
  return `${lines.join("\n")}\n`;
}

export async function generateUnifiedDailyDigest(params: {
  workspaceDir: string;
  nowMs?: number;
}): Promise<MemoryDailyDigestResult> {
  const nowMs = params.nowMs ?? Date.now();
  const generatedAt = new Date(nowMs).toISOString();
  const briefingSources = collectUnifiedBriefingSources({
    workspaceDir: params.workspaceDir,
    nowMs,
  });
  const digestDate = briefingSources.digestDate;
  const {
    narrativeHighlights,
    learningHighlights,
    meetingHighlights,
    projectHighlights,
    corpusHighlights,
    memoryWriteHighlights,
    highlights,
  } = briefingSources;

  const digestPath = `memory/digests/${digestDate}.md`;
  const artifactPath = `memory/artifacts/digests/${digestDate}.json`;
  const ledgerPath = `${DIGEST_LEDGER_ROOT}/${digestDate}.jsonl`;
  const sectionCounts = {
    narrativeHighlights: narrativeHighlights.length,
    learningHighlights: learningHighlights.length,
    meetingActionItems: meetingHighlights.length,
    projectHighlights: projectHighlights.length,
    corpusHighlights: corpusHighlights.length,
    memoryWriteHighlights: memoryWriteHighlights.length,
  };

  const result: MemoryDailyDigestResult = {
    generatedAt,
    workspaceDir: params.workspaceDir,
    digestPath,
    artifactPaths: [artifactPath],
    ledgerPaths: [ledgerPath],
    sectionCounts,
    highlights,
  };

  await writeFileWithinRoot({
    rootDir: params.workspaceDir,
    relativePath: digestPath,
    data: renderDigestMarkdown({
      generatedAt,
      digestDate,
      sectionCounts,
      highlights,
      narrativeHighlights,
      learningHighlights,
      meetingHighlights,
      projectHighlights,
      corpusHighlights,
      memoryWriteHighlights,
    }),
    encoding: "utf-8",
  });
  await writeFileWithinRoot({
    rootDir: params.workspaceDir,
    relativePath: artifactPath,
    data: `${JSON.stringify(result, null, 2)}\n`,
    encoding: "utf-8",
  });
  await appendFileWithinRoot({
    rootDir: params.workspaceDir,
    relativePath: ledgerPath,
    data: `${JSON.stringify({
      type: "memory-daily-digest",
      createdAt: generatedAt,
      digestPath,
      artifactPath,
      sectionCounts,
      highlightCount: highlights.length,
    })}\n`,
    encoding: "utf-8",
  });
  await appendFileWithinRoot({
    rootDir: params.workspaceDir,
    relativePath: SAFE_OPS_LEDGER_PATH,
    data: `${JSON.stringify({
      type: "memory-daily-digest",
      createdAt: generatedAt,
      digestPath,
      artifactPath,
      sectionCounts,
      highlightCount: highlights.length,
    })}\n`,
    encoding: "utf-8",
  });

  return result;
}
