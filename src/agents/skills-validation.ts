import path from "node:path";
import {
  auditAgentPackageCatalogMetadata,
  parseAgentPackageCatalogMetadata,
  type AgentPackageCatalogIssue,
  type AgentPackageCatalogMetadata,
} from "../agent-packages/catalog-metadata.js";
import type { OpenClawConfig } from "../config/config.js";
import { resolveOpenClawManifestBlock } from "../shared/frontmatter.js";
import { CONFIG_DIR } from "../utils.js";
import { loadWorkspaceSkillEntries } from "./skills.js";
import { resolveBundledSkillsContext } from "./skills/bundled-context.js";

export type SkillCatalogValidationEntry = {
  name: string;
  skillKey: string;
  description: string;
  filePath: string;
  source: string;
  catalog?: AgentPackageCatalogMetadata;
  issues: AgentPackageCatalogIssue[];
  status: "pass" | "warn" | "fail";
};

export type SkillCatalogValidationReport = {
  workspaceDir: string;
  managedSkillsDir: string;
  summary: {
    total: number;
    pass: number;
    warn: number;
    fail: number;
    warningCount: number;
    errorCount: number;
  };
  skills: SkillCatalogValidationEntry[];
};

function resolveValidationStatus(
  issues: AgentPackageCatalogIssue[],
): SkillCatalogValidationEntry["status"] {
  if (issues.some((issue) => issue.level === "error")) {
    return "fail";
  }
  if (issues.length > 0) {
    return "warn";
  }
  return "pass";
}

export function buildSkillCatalogValidationReport(
  workspaceDir: string,
  opts?: {
    config?: OpenClawConfig;
    managedSkillsDir?: string;
  },
): SkillCatalogValidationReport {
  const managedSkillsDir = opts?.managedSkillsDir ?? path.join(CONFIG_DIR, "skills");
  const bundledContext = resolveBundledSkillsContext();
  const skills = loadWorkspaceSkillEntries(workspaceDir, {
    config: opts?.config,
    managedSkillsDir,
    bundledSkillsDir: bundledContext.dir,
  }).map((entry) => {
    const issues: AgentPackageCatalogIssue[] = [];
    const description = entry.skill.description?.trim() ?? "";
    if (!description) {
      issues.push({
        level: "error",
        field: "description",
        message: "missing skill description",
      });
    }

    const manifestBlock = resolveOpenClawManifestBlock({ frontmatter: entry.frontmatter }) ?? {};
    const catalogParse = parseAgentPackageCatalogMetadata(manifestBlock.catalog, {
      fieldPrefix: "catalog",
    });
    issues.push(...catalogParse.issues);

    const catalog = catalogParse.metadata ?? entry.metadata?.catalog;
    if (!catalog) {
      issues.push({
        level: "warn",
        field: "catalog",
        message: "missing catalog metadata",
      });
    } else {
      issues.push(...auditAgentPackageCatalogMetadata(catalog));
    }

    return {
      name: entry.skill.name,
      skillKey: entry.metadata?.skillKey ?? entry.skill.name,
      description,
      filePath: entry.skill.filePath,
      source: entry.skill.sourceInfo?.source?.trim() || "unknown",
      catalog,
      issues,
      status: resolveValidationStatus(issues),
    } satisfies SkillCatalogValidationEntry;
  });

  return {
    workspaceDir,
    managedSkillsDir,
    summary: {
      total: skills.length,
      pass: skills.filter((entry) => entry.status === "pass").length,
      warn: skills.filter((entry) => entry.status === "warn").length,
      fail: skills.filter((entry) => entry.status === "fail").length,
      warningCount: skills
        .flatMap((entry) => entry.issues)
        .filter((issue) => issue.level === "warn").length,
      errorCount: skills.flatMap((entry) => entry.issues).filter((issue) => issue.level === "error")
        .length,
    },
    skills,
  };
}
