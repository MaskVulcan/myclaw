import {
  auditAgentPackageCatalogMetadata,
  type AgentPackageCatalogIssue,
  type AgentPackageCatalogMetadata,
} from "../agent-packages/catalog-metadata.js";
import type { OpenClawConfig } from "../config/config.js";
import { loadPluginManifestRegistry } from "./manifest-registry.js";
import type { PluginDiagnostic } from "./types.js";

export type PluginCatalogValidationEntry = {
  id: string;
  name?: string;
  description?: string;
  format?: string;
  manifestPath: string;
  rootDir: string;
  catalog?: AgentPackageCatalogMetadata;
  issues: AgentPackageCatalogIssue[];
  status: "pass" | "warn" | "fail";
};

export type PluginCatalogValidationReport = {
  workspaceDir?: string;
  diagnostics: PluginDiagnostic[];
  summary: {
    total: number;
    pass: number;
    warn: number;
    fail: number;
    warningCount: number;
    errorCount: number;
  };
  plugins: PluginCatalogValidationEntry[];
};

function resolveValidationStatus(
  issues: AgentPackageCatalogIssue[],
): PluginCatalogValidationEntry["status"] {
  if (issues.some((issue) => issue.level === "error")) {
    return "fail";
  }
  if (issues.length > 0) {
    return "warn";
  }
  return "pass";
}

export function buildPluginCatalogValidationReport(params?: {
  config?: OpenClawConfig;
  workspaceDir?: string;
  env?: NodeJS.ProcessEnv;
}): PluginCatalogValidationReport {
  const registry = loadPluginManifestRegistry({
    config: params?.config,
    workspaceDir: params?.workspaceDir,
    env: params?.env,
  });
  const plugins = registry.plugins.map((record) => {
    const issues: AgentPackageCatalogIssue[] = [...(record.catalogIssues ?? [])];
    const description = record.description?.trim();
    if (!description) {
      issues.push({
        level: "error",
        field: "description",
        message: "missing plugin description",
      });
    }
    if (!record.catalog) {
      issues.push({
        level: "warn",
        field: "catalog",
        message: "missing catalog metadata",
      });
    } else {
      issues.push(...auditAgentPackageCatalogMetadata(record.catalog));
    }
    return {
      id: record.id,
      name: record.name,
      description: description || undefined,
      format: record.format,
      manifestPath: record.manifestPath,
      rootDir: record.rootDir,
      catalog: record.catalog,
      issues,
      status: resolveValidationStatus(issues),
    } satisfies PluginCatalogValidationEntry;
  });

  return {
    workspaceDir: params?.workspaceDir,
    diagnostics: registry.diagnostics,
    summary: {
      total: plugins.length,
      pass: plugins.filter((entry) => entry.status === "pass").length,
      warn: plugins.filter((entry) => entry.status === "warn").length,
      fail: plugins.filter((entry) => entry.status === "fail").length,
      warningCount: plugins
        .flatMap((entry) => entry.issues)
        .filter((issue) => issue.level === "warn").length,
      errorCount: plugins
        .flatMap((entry) => entry.issues)
        .filter((issue) => issue.level === "error").length,
    },
    plugins,
  };
}
