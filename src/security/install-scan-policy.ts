import path from "node:path";
import {
  scanDirectoryWithSummary,
  type SkillScanFinding,
  type SkillScanOptions,
  type SkillScanSummary,
} from "./skill-scanner.js";

export type InstallTrustLevel = "trusted" | "local" | "community";

export type InstallScanVerdict = "safe" | "caution" | "dangerous";

export type InstallPolicyDecision = "allow" | "block";

export type InstallScanSource = {
  kind: "skill" | "plugin" | "bundle";
  name: string;
  origin: string;
  trustLevel: InstallTrustLevel;
};

export type InstallScanPolicyReport = {
  source: InstallScanSource;
  summary: SkillScanSummary | null;
  verdict: InstallScanVerdict;
  decision: InstallPolicyDecision;
  warnings: string[];
  blockMessage?: string;
  scanError?: string;
};

const INSTALL_POLICY: Record<
  InstallTrustLevel,
  Record<InstallScanVerdict, InstallPolicyDecision>
> = {
  trusted: {
    safe: "allow",
    caution: "allow",
    dangerous: "block",
  },
  local: {
    safe: "allow",
    caution: "allow",
    dangerous: "block",
  },
  community: {
    safe: "allow",
    caution: "block",
    dangerous: "block",
  },
};

function formatRelativeFinding(
  rootDir: string,
  finding: Pick<SkillScanFinding, "file" | "line" | "message">,
): string {
  const relativePath = path.relative(rootDir, finding.file);
  const filePath =
    relativePath && relativePath !== "." && !relativePath.startsWith("..")
      ? relativePath
      : path.basename(finding.file);
  return `${finding.message} (${filePath}:${finding.line})`;
}

function summarizeCriticalFindings(rootDir: string, findings: SkillScanFinding[]): string {
  const critical = findings.filter((finding) => finding.severity === "critical");
  if (critical.length === 0) {
    return "critical findings detected";
  }
  return critical.map((finding) => formatRelativeFinding(rootDir, finding)).join("; ");
}

function summarizeCautionFindings(rootDir: string, findings: SkillScanFinding[]): string {
  const caution = findings.filter((finding) => finding.severity !== "critical");
  if (caution.length === 0) {
    return `${findings.length} suspicious code pattern(s) detected`;
  }
  return caution
    .slice(0, 3)
    .map((finding) => formatRelativeFinding(rootDir, finding))
    .join("; ");
}

export function deriveInstallScanVerdict(params: {
  summary: SkillScanSummary | null;
  scanError?: string;
}): InstallScanVerdict {
  if (params.scanError) {
    return "caution";
  }
  if (!params.summary) {
    return "safe";
  }
  if (params.summary.critical > 0) {
    return "dangerous";
  }
  if (params.summary.warn > 0 || params.summary.info > 0) {
    return "caution";
  }
  return "safe";
}

export function deriveInstallPolicyDecision(params: {
  trustLevel: InstallTrustLevel;
  verdict: InstallScanVerdict;
}): InstallPolicyDecision {
  return INSTALL_POLICY[params.trustLevel][params.verdict];
}

export async function evaluateInstallScanPolicy(params: {
  rootDir: string;
  source: InstallScanSource;
  scanOptions?: SkillScanOptions;
}): Promise<InstallScanPolicyReport> {
  let summary: SkillScanSummary | null = null;
  let scanError: string | undefined;

  try {
    summary = await scanDirectoryWithSummary(params.rootDir, params.scanOptions);
  } catch (err) {
    scanError = err instanceof Error ? err.message : String(err);
  }

  const verdict = deriveInstallScanVerdict({ summary, scanError });
  const decision = deriveInstallPolicyDecision({
    trustLevel: params.source.trustLevel,
    verdict,
  });
  const label = `${params.source.kind} "${params.source.name}"`;
  const warnings: string[] = [];
  let blockMessage: string | undefined;

  if (scanError) {
    const detail = `${label} code safety scan failed (${scanError}).`;
    if (decision === "block") {
      blockMessage =
        `${detail} Installation blocked because ${params.source.origin} is treated as ` +
        `${params.source.trustLevel}.`;
    } else {
      warnings.push(
        `${detail} Installation continues because ${params.source.origin} is treated as ${params.source.trustLevel}.`,
      );
    }
  } else if (summary && summary.critical > 0) {
    const detail = summarizeCriticalFindings(params.rootDir, summary.findings);
    blockMessage =
      `Blocked ${label}: dangerous code patterns detected. ` +
      `${detail}`;
  } else if (summary && (summary.warn > 0 || summary.info > 0)) {
    const detail = summarizeCautionFindings(params.rootDir, summary.findings);
    if (decision === "block") {
      blockMessage =
        `Blocked ${label}: suspicious code patterns detected from ${params.source.origin}. ` +
        `${detail}`;
    } else {
      warnings.push(`${label} has suspicious code patterns. ${detail}.`);
    }
  }

  return {
    source: params.source,
    summary,
    verdict,
    decision,
    warnings,
    ...(blockMessage ? { blockMessage } : {}),
    ...(scanError ? { scanError } : {}),
  };
}
