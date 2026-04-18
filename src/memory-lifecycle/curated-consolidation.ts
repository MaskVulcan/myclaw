import fs from "node:fs";
import path from "node:path";
import { appendFileWithinRoot, writeFileWithinRoot } from "../infra/fs-safe.js";

export type CuratedTarget = "MEMORY.md" | "SOUL.md" | "AGENTS.md" | "TOOLS.md";

export type CuratedPromotionCandidate = {
  candidateId: string;
  relativePath: string;
  title: string;
  memoryType?: string;
  visibility?: string;
  sensitivity?: string;
  facts: string[];
  evidence: string[];
  tags: string[];
};

export type CuratedConsolidationResult = {
  target: CuratedTarget;
  mode: "create_file" | "append_managed_block" | "replace_managed_block" | "migrate_legacy_section";
  candidateId: string;
  entryCount: number;
  stableFactCount: number;
  replacedExistingCandidate: boolean;
  relativePath: string;
};

const CURATED_MANAGED_BEGIN_PREFIX = "<!-- memory-curated:begin ";
const CURATED_MANAGED_END_PREFIX = "<!-- memory-curated:end ";
const CURATED_ENTRY_BEGIN_PREFIX = "<!-- memory-entry:begin ";
const CURATED_ENTRY_END_PREFIX = "<!-- memory-entry:end ";
const CURATED_CANDIDATE_MARKER_PREFIX = "<!-- memory-candidate:";
const CURATED_CONSOLIDATION_LEDGER_PATH = "memory/ledgers/curated-consolidation.jsonl";
const SAFE_OPS_LEDGER_PATH = "memory/ledgers/safe-ops.jsonl";

type CuratedEntry = CuratedPromotionCandidate;

type ExtractedCuratedRegion = {
  prefix: string;
  region: string;
  suffix: string;
  mode: CuratedConsolidationResult["mode"];
};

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

export function isCuratedTarget(value: string): value is CuratedTarget {
  return (
    value === "MEMORY.md" || value === "SOUL.md" || value === "AGENTS.md" || value === "TOOLS.md"
  );
}

export function resolveCuratedFileTitle(target: CuratedTarget): string {
  switch (target) {
    case "SOUL.md":
      return "# Soul";
    case "AGENTS.md":
      return "# Agents";
    case "TOOLS.md":
      return "# Tools";
    default:
      return "# Memory";
  }
}

export function resolveCuratedSectionTitle(target: CuratedTarget): string {
  switch (target) {
    case "SOUL.md":
      return "## Promoted Behavior Memory";
    case "AGENTS.md":
      return "## Promoted Workflow Memory";
    case "TOOLS.md":
      return "## Promoted Tooling Memory";
    default:
      return "## Promoted Long-Term Memory";
  }
}

function buildManagedBeginMarker(target: CuratedTarget): string {
  return `${CURATED_MANAGED_BEGIN_PREFIX}${target} -->`;
}

function buildManagedEndMarker(target: CuratedTarget): string {
  return `${CURATED_MANAGED_END_PREFIX}${target} -->`;
}

function buildEntryBeginMarker(candidateId: string): string {
  return `${CURATED_ENTRY_BEGIN_PREFIX}${candidateId} -->`;
}

function buildEntryEndMarker(candidateId: string): string {
  return `${CURATED_ENTRY_END_PREFIX}${candidateId} -->`;
}

function buildCandidateMarker(candidateId: string): string {
  return `${CURATED_CANDIDATE_MARKER_PREFIX}${candidateId} -->`;
}

function normalizeWikiLinkTarget(relativePath: string): string {
  return relativePath.replace(/\\/g, "/").replace(/\.md$/u, "");
}

function parseWikiLinkTarget(raw: string): string {
  const trimmed = raw.trim();
  const match = trimmed.match(/^\[\[(.+)\]\]$/u);
  return (match?.[1] ?? trimmed).trim();
}

function extractManagedRegion(
  content: string,
  target: CuratedTarget,
): ExtractedCuratedRegion | null {
  const begin = buildManagedBeginMarker(target);
  const end = buildManagedEndMarker(target);
  const start = content.indexOf(begin);
  if (start < 0) {
    return null;
  }
  const finish = content.indexOf(end, start + begin.length);
  if (finish < 0) {
    return null;
  }
  return {
    prefix: content.slice(0, start).trimEnd(),
    region: content.slice(start, finish + end.length).trim(),
    suffix: content.slice(finish + end.length).trimStart(),
    mode: "replace_managed_block",
  };
}

function extractLegacyRegion(
  content: string,
  target: CuratedTarget,
): ExtractedCuratedRegion | null {
  const sectionTitle = resolveCuratedSectionTitle(target);
  const sectionStart = content.lastIndexOf(sectionTitle);
  if (sectionStart < 0) {
    return null;
  }
  const suffix = content.slice(sectionStart);
  if (!suffix.includes(CURATED_CANDIDATE_MARKER_PREFIX)) {
    return null;
  }
  return {
    prefix: content.slice(0, sectionStart).trimEnd(),
    region: suffix.trim(),
    suffix: "",
    mode: "migrate_legacy_section",
  };
}

function readMetadataLine(lines: string[], label: string): string | undefined {
  const prefix = `- ${label}:`;
  for (const line of lines) {
    if (!line.startsWith(prefix)) {
      continue;
    }
    const value = line.slice(prefix.length).trim();
    return value || undefined;
  }
  return undefined;
}

function readBulletSection(lines: string[], headings: string[]): string[] {
  const headingSet = new Set(headings);
  const startIndex = lines.findIndex((line) => headingSet.has(line.trim()));
  if (startIndex < 0) {
    return [];
  }
  const items: string[] = [];
  for (let index = startIndex + 1; index < lines.length; index += 1) {
    const trimmed = lines[index]?.trim() ?? "";
    if (!trimmed) {
      continue;
    }
    if (/^#{3,5}\s/u.test(trimmed) || trimmed.startsWith("<!-- ")) {
      break;
    }
    if (trimmed.startsWith("- ")) {
      items.push(trimmed.slice(2).trim());
    }
  }
  return dedupePreserveOrder(items);
}

function parseCuratedEntryBlock(block: string, candidateId: string): CuratedEntry | null {
  const lines = block
    .split(/\r?\n/u)
    .map((line) => line.trimEnd())
    .filter((line) => line.length > 0);
  const titleLine = lines.find((line) => /^(?:###|####)\s+/u.test(line));
  const title = titleLine?.replace(/^(?:###|####)\s+/u, "").trim();
  if (!title) {
    return null;
  }
  const pathValue = readMetadataLine(lines, "Source Note") ?? readMetadataLine(lines, "Candidate");
  const tagsValue = readMetadataLine(lines, "Tags");
  return {
    candidateId,
    relativePath: parseWikiLinkTarget(pathValue ?? ""),
    title,
    memoryType: readMetadataLine(lines, "Memory Type"),
    visibility: readMetadataLine(lines, "Visibility"),
    sensitivity: readMetadataLine(lines, "Sensitivity"),
    facts: readBulletSection(lines, ["##### Durable Facts", "#### Durable Facts"]),
    evidence: readBulletSection(lines, ["##### Evidence", "#### Evidence"]),
    tags: tagsValue
      ? dedupePreserveOrder(tagsValue.split(",").map((value) => value.trim())).filter(
          (value) => value.toLowerCase() !== "none",
        )
      : [],
  };
}

function parseManagedEntries(region: string): CuratedEntry[] {
  const entries: CuratedEntry[] = [];
  const entryPattern =
    /<!-- memory-entry:begin ([^\s>]+) -->\s*([\s\S]*?)\s*<!-- memory-entry:end \1 -->/gu;
  for (const match of region.matchAll(entryPattern)) {
    const candidateId = match[1]?.trim();
    const block = match[2] ?? "";
    if (!candidateId) {
      continue;
    }
    const parsed = parseCuratedEntryBlock(block, candidateId);
    if (parsed) {
      entries.push(parsed);
    }
  }
  return entries;
}

function parseLegacyEntries(region: string): CuratedEntry[] {
  const entries: CuratedEntry[] = [];
  const lines = region.split(/\r?\n/u);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]?.trimEnd() ?? "";
    if (!line.startsWith("### ")) {
      continue;
    }
    let endIndex = lines.length;
    for (let cursor = index + 1; cursor < lines.length; cursor += 1) {
      if ((lines[cursor] ?? "").startsWith("### ")) {
        endIndex = cursor;
        break;
      }
    }
    const block = lines.slice(index, endIndex).join("\n");
    const markerMatch = block.match(/<!-- memory-candidate:([^\s>]+) -->/u);
    const candidateId = markerMatch?.[1]?.trim();
    if (!candidateId) {
      index = endIndex - 1;
      continue;
    }
    const parsed = parseCuratedEntryBlock(block, candidateId);
    if (parsed) {
      entries.push(parsed);
    }
    index = endIndex - 1;
  }
  return entries;
}

function renderEntry(entry: CuratedEntry): string {
  const lines = [
    buildEntryBeginMarker(entry.candidateId),
    `#### ${entry.title}`,
    buildCandidateMarker(entry.candidateId),
    `- Source Note: [[${normalizeWikiLinkTarget(entry.relativePath)}]]`,
    `- Memory Type: ${entry.memoryType ?? "unknown"}`,
    `- Visibility: ${entry.visibility ?? "unknown"}`,
    `- Sensitivity: ${entry.sensitivity ?? "unknown"}`,
    `- Tags: ${entry.tags.length > 0 ? entry.tags.join(", ") : "none"}`,
    "",
    "##### Durable Facts",
    ...(entry.facts.length > 0
      ? entry.facts.map((fact) => `- ${fact}`)
      : ["- No durable facts extracted."]),
  ];
  if (entry.evidence.length > 0) {
    lines.push("", "##### Evidence", ...entry.evidence.map((item) => `- ${item}`));
  }
  lines.push(buildEntryEndMarker(entry.candidateId));
  return lines.join("\n");
}

function renderManagedBlock(params: {
  target: CuratedTarget;
  entries: CuratedEntry[];
  stableFacts: string[];
}): string {
  const lines = [
    buildManagedBeginMarker(params.target),
    resolveCuratedSectionTitle(params.target),
    "",
    "### Stable Facts",
    ...(params.stableFacts.length > 0
      ? params.stableFacts.map((fact) => `- ${fact}`)
      : ["- No consolidated facts yet."]),
    "",
    "### Source Entries",
  ];
  if (params.entries.length > 0) {
    lines.push("");
    for (const entry of params.entries) {
      lines.push(renderEntry(entry), "");
    }
    lines.pop();
  } else {
    lines.push("", "- No promoted source entries yet.");
  }
  lines.push(buildManagedEndMarker(params.target));
  return lines.join("\n");
}

function upsertEntry(
  entries: CuratedEntry[],
  candidate: CuratedPromotionCandidate,
): {
  entries: CuratedEntry[];
  replacedExistingCandidate: boolean;
} {
  const normalizedCandidate: CuratedEntry = {
    ...candidate,
    facts: dedupePreserveOrder(candidate.facts),
    evidence: dedupePreserveOrder(candidate.evidence),
    tags: dedupePreserveOrder(candidate.tags),
  };
  const next: CuratedEntry[] = [];
  let replacedExistingCandidate = false;
  for (const entry of entries) {
    if (entry.candidateId !== normalizedCandidate.candidateId) {
      next.push(entry);
      continue;
    }
    next.push(normalizedCandidate);
    replacedExistingCandidate = true;
  }
  if (!replacedExistingCandidate) {
    next.push(normalizedCandidate);
  }
  return { entries: next, replacedExistingCandidate };
}

async function appendConsolidationLedgers(params: {
  workspaceDir: string;
  result: CuratedConsolidationResult;
}): Promise<void> {
  const createdAt = new Date().toISOString();
  const line = `${JSON.stringify({
    type: "memory-curated-consolidation",
    createdAt,
    target: params.result.target,
    candidateId: params.result.candidateId,
    relativePath: params.result.relativePath,
    mode: params.result.mode,
    entryCount: params.result.entryCount,
    stableFactCount: params.result.stableFactCount,
    replacedExistingCandidate: params.result.replacedExistingCandidate,
  })}\n`;
  await appendFileWithinRoot({
    rootDir: params.workspaceDir,
    relativePath: CURATED_CONSOLIDATION_LEDGER_PATH,
    data: line,
    encoding: "utf-8",
  });
  await appendFileWithinRoot({
    rootDir: params.workspaceDir,
    relativePath: SAFE_OPS_LEDGER_PATH,
    data: `${JSON.stringify({
      type: "memory-curated-consolidation",
      createdAt,
      target: params.result.target,
      candidateId: params.result.candidateId,
      relativePath: params.result.relativePath,
      mode: params.result.mode,
      entryCount: params.result.entryCount,
      stableFactCount: params.result.stableFactCount,
      replacedExistingCandidate: params.result.replacedExistingCandidate,
    })}\n`,
    encoding: "utf-8",
  });
}

export async function consolidateCuratedMemoryTarget(params: {
  workspaceDir: string;
  target: CuratedTarget;
  candidate: CuratedPromotionCandidate;
}): Promise<CuratedConsolidationResult> {
  const absolutePath = path.join(params.workspaceDir, params.target);
  const exists = fs.existsSync(absolutePath);
  const existingContent = exists ? fs.readFileSync(absolutePath, "utf-8") : "";
  const managedRegion = extractManagedRegion(existingContent, params.target);
  const legacyRegion = managedRegion ? null : extractLegacyRegion(existingContent, params.target);
  const extracted = managedRegion ?? legacyRegion;
  const existingEntries = managedRegion
    ? parseManagedEntries(managedRegion.region)
    : legacyRegion
      ? parseLegacyEntries(legacyRegion.region)
      : [];
  const { entries, replacedExistingCandidate } = upsertEntry(existingEntries, params.candidate);
  const stableFacts = dedupePreserveOrder(entries.flatMap((entry) => entry.facts));
  const managedBlock = renderManagedBlock({
    target: params.target,
    entries,
    stableFacts,
  });
  const mode = extracted?.mode ?? (exists ? "append_managed_block" : "create_file");
  const prefix = extracted?.prefix?.trimEnd() ?? existingContent.trimEnd();
  const suffix = extracted?.suffix?.trimStart() ?? "";
  const head = prefix || resolveCuratedFileTitle(params.target);
  const finalParts = [head.trimEnd(), managedBlock];
  if (suffix) {
    finalParts.push(suffix);
  }
  const finalContent = `${finalParts.join("\n\n").trimEnd()}\n`;

  await writeFileWithinRoot({
    rootDir: params.workspaceDir,
    relativePath: params.target,
    data: finalContent,
    encoding: "utf-8",
  });

  const result: CuratedConsolidationResult = {
    target: params.target,
    mode,
    candidateId: params.candidate.candidateId,
    entryCount: entries.length,
    stableFactCount: stableFacts.length,
    replacedExistingCandidate,
    relativePath: params.target,
  };
  await appendConsolidationLedgers({
    workspaceDir: params.workspaceDir,
    result,
  });
  return result;
}
