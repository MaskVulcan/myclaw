import { isRecord } from "../utils.js";

export const AGENT_PACKAGE_INTERACTION_MODES = [
  "cli",
  "repl",
  "json",
  "tool",
  "gateway",
  "hook",
  "mcp",
  "daemon",
] as const;

export type AgentPackageInteractionMode = (typeof AGENT_PACKAGE_INTERACTION_MODES)[number];

export type AgentPackageCatalogExample = {
  title?: string;
  description?: string;
  command?: string;
  prompt?: string;
  machineReadable?: boolean;
};

export type AgentPackageCatalogSecurity = {
  summary?: string;
  risks?: string[];
  safeDefaults?: string[];
};

export type AgentPackageCatalogQuality = {
  signals?: string[];
  testStrategy?: string[];
};

export type AgentPackageCatalogMetadata = {
  category?: string;
  tags?: string[];
  interactionModes?: AgentPackageInteractionMode[];
  prerequisites?: string[];
  examples?: AgentPackageCatalogExample[];
  security?: AgentPackageCatalogSecurity;
  quality?: AgentPackageCatalogQuality;
};

export type AgentPackageCatalogIssue = {
  level: "error" | "warn";
  field: string;
  message: string;
};

export type AgentPackageCatalogParseResult = {
  metadata?: AgentPackageCatalogMetadata;
  issues: AgentPackageCatalogIssue[];
};

function normalizeString(value: unknown): string | undefined {
  const trimmed = typeof value === "string" ? value.trim() : "";
  return trimmed || undefined;
}

function normalizeStringList(value: unknown): string[] {
  if (!value) {
    return [];
  }
  if (Array.isArray(value)) {
    return value
      .map((entry) => normalizeString(entry))
      .filter((entry): entry is string => Boolean(entry));
  }
  if (typeof value === "string") {
    return value
      .split(",")
      .map((entry) => normalizeString(entry))
      .filter((entry): entry is string => Boolean(entry));
  }
  return [];
}

function dedupe<T>(values: Iterable<T>): T[] {
  return Array.from(new Set(values));
}

function withFieldPrefix(fieldPrefix: string, field: string): string {
  return fieldPrefix ? `${fieldPrefix}.${field}` : field;
}

function normalizeTagList(value: unknown): string[] {
  return dedupe(normalizeStringList(value).map((entry) => entry.toLowerCase()));
}

function parseInteractionModes(
  value: unknown,
  fieldPrefix: string,
): Pick<AgentPackageCatalogParseResult, "metadata" | "issues"> {
  const issues: AgentPackageCatalogIssue[] = [];
  if (value === undefined) {
    return { issues };
  }
  const rawModes = normalizeStringList(value).map((entry) => entry.toLowerCase());
  const allowed = new Set<string>(AGENT_PACKAGE_INTERACTION_MODES);
  const modes = dedupe(
    rawModes.filter((entry): entry is AgentPackageInteractionMode => {
      if (allowed.has(entry)) {
        return true;
      }
      issues.push({
        level: "error",
        field: withFieldPrefix(fieldPrefix, "interactionModes"),
        message: `unknown interaction mode "${entry}"`,
      });
      return false;
    }),
  );
  return {
    metadata: modes.length > 0 ? { interactionModes: modes } : undefined,
    issues,
  };
}

function parseExamples(
  value: unknown,
  fieldPrefix: string,
): Pick<AgentPackageCatalogParseResult, "metadata" | "issues"> {
  const issues: AgentPackageCatalogIssue[] = [];
  if (value === undefined) {
    return { issues };
  }
  if (!Array.isArray(value)) {
    return {
      issues: [
        {
          level: "error",
          field: withFieldPrefix(fieldPrefix, "examples"),
          message: "examples must be an array",
        },
      ],
    };
  }

  const examples: AgentPackageCatalogExample[] = [];
  for (const [index, entry] of value.entries()) {
    if (!isRecord(entry)) {
      issues.push({
        level: "error",
        field: withFieldPrefix(fieldPrefix, `examples[${index}]`),
        message: "example must be an object",
      });
      continue;
    }
    const title = normalizeString(entry.title);
    const description = normalizeString(entry.description);
    const command = normalizeString(entry.command);
    const prompt = normalizeString(entry.prompt);
    const machineReadable =
      typeof entry.machineReadable === "boolean" ? entry.machineReadable : undefined;
    if (!title && !description && !command && !prompt) {
      issues.push({
        level: "error",
        field: withFieldPrefix(fieldPrefix, `examples[${index}]`),
        message: "example must include at least one of title, description, command, or prompt",
      });
      continue;
    }
    examples.push({
      ...(title ? { title } : {}),
      ...(description ? { description } : {}),
      ...(command ? { command } : {}),
      ...(prompt ? { prompt } : {}),
      ...(machineReadable !== undefined ? { machineReadable } : {}),
    });
  }

  return {
    metadata: examples.length > 0 ? { examples } : undefined,
    issues,
  };
}

function parseStringListSection(
  value: unknown,
  field: "tags" | "prerequisites",
  fieldPrefix: string,
): Pick<AgentPackageCatalogParseResult, "metadata" | "issues"> {
  if (value === undefined) {
    return { issues: [] };
  }
  if (typeof value !== "string" && !Array.isArray(value)) {
    return {
      issues: [
        {
          level: "error",
          field: withFieldPrefix(fieldPrefix, field),
          message: `${field} must be a string or array`,
        },
      ],
    };
  }
  const items = field === "tags" ? normalizeTagList(value) : dedupe(normalizeStringList(value));
  return {
    metadata: items.length > 0 ? { [field]: items } : undefined,
    issues: [],
  };
}

function parseNestedSection(
  value: unknown,
  field: "security" | "quality",
  fieldPrefix: string,
): Pick<AgentPackageCatalogParseResult, "metadata" | "issues"> {
  if (value === undefined) {
    return { issues: [] };
  }
  if (!isRecord(value)) {
    return {
      issues: [
        {
          level: "error",
          field: withFieldPrefix(fieldPrefix, field),
          message: `${field} must be an object`,
        },
      ],
    };
  }

  if (field === "security") {
    const security: AgentPackageCatalogSecurity = {
      ...(normalizeString(value.summary) ? { summary: normalizeString(value.summary) } : {}),
      ...(normalizeStringList(value.risks).length > 0
        ? { risks: dedupe(normalizeStringList(value.risks)) }
        : {}),
      ...(normalizeStringList(value.safeDefaults).length > 0
        ? { safeDefaults: dedupe(normalizeStringList(value.safeDefaults)) }
        : {}),
    };
    return {
      metadata: Object.keys(security).length > 0 ? { security } : undefined,
      issues: [],
    };
  }

  const quality: AgentPackageCatalogQuality = {
    ...(normalizeStringList(value.signals).length > 0
      ? { signals: dedupe(normalizeStringList(value.signals)) }
      : {}),
    ...(normalizeStringList(value.testStrategy).length > 0
      ? { testStrategy: dedupe(normalizeStringList(value.testStrategy)) }
      : {}),
  };
  return {
    metadata: Object.keys(quality).length > 0 ? { quality } : undefined,
    issues: [],
  };
}

export function parseAgentPackageCatalogMetadata(
  value: unknown,
  params?: {
    fieldPrefix?: string;
  },
): AgentPackageCatalogParseResult {
  const fieldPrefix = params?.fieldPrefix ?? "catalog";
  if (value === undefined || value === null) {
    return { issues: [] };
  }
  if (!isRecord(value)) {
    return {
      issues: [
        {
          level: "error",
          field: fieldPrefix,
          message: "catalog must be an object",
        },
      ],
    };
  }

  const issues: AgentPackageCatalogIssue[] = [];
  const category = normalizeString(value.category);

  if (value.category !== undefined && !category) {
    issues.push({
      level: "error",
      field: withFieldPrefix(fieldPrefix, "category"),
      message: "category must be a non-empty string",
    });
  }

  const tags = parseStringListSection(value.tags, "tags", fieldPrefix);
  const interactionModes = parseInteractionModes(value.interactionModes, fieldPrefix);
  const prerequisites = parseStringListSection(value.prerequisites, "prerequisites", fieldPrefix);
  const examples = parseExamples(value.examples, fieldPrefix);
  const security = parseNestedSection(value.security, "security", fieldPrefix);
  const quality = parseNestedSection(value.quality, "quality", fieldPrefix);

  issues.push(
    ...tags.issues,
    ...interactionModes.issues,
    ...prerequisites.issues,
    ...examples.issues,
    ...security.issues,
    ...quality.issues,
  );

  const metadata: AgentPackageCatalogMetadata = {
    ...(category ? { category } : {}),
    ...(tags.metadata?.tags ? { tags: tags.metadata.tags } : {}),
    ...(interactionModes.metadata?.interactionModes
      ? { interactionModes: interactionModes.metadata.interactionModes }
      : {}),
    ...(prerequisites.metadata?.prerequisites
      ? { prerequisites: prerequisites.metadata.prerequisites }
      : {}),
    ...(examples.metadata?.examples ? { examples: examples.metadata.examples } : {}),
    ...(security.metadata?.security ? { security: security.metadata.security } : {}),
    ...(quality.metadata?.quality ? { quality: quality.metadata.quality } : {}),
  };

  return {
    metadata: Object.keys(metadata).length > 0 ? metadata : undefined,
    issues,
  };
}

export function auditAgentPackageCatalogMetadata(
  metadata: AgentPackageCatalogMetadata | undefined,
  params?: {
    fieldPrefix?: string;
  },
): AgentPackageCatalogIssue[] {
  const fieldPrefix = params?.fieldPrefix ?? "catalog";
  if (!metadata) {
    return [];
  }

  const issues: AgentPackageCatalogIssue[] = [];
  if (!metadata.category) {
    issues.push({
      level: "warn",
      field: withFieldPrefix(fieldPrefix, "category"),
      message: "missing category",
    });
  }
  if (!metadata.tags || metadata.tags.length === 0) {
    issues.push({
      level: "warn",
      field: withFieldPrefix(fieldPrefix, "tags"),
      message: "missing tags",
    });
  }
  if (!metadata.interactionModes || metadata.interactionModes.length === 0) {
    issues.push({
      level: "warn",
      field: withFieldPrefix(fieldPrefix, "interactionModes"),
      message: "missing interaction modes",
    });
  }
  if (!metadata.examples || metadata.examples.length === 0) {
    issues.push({
      level: "warn",
      field: withFieldPrefix(fieldPrefix, "examples"),
      message: "missing usage examples",
    });
  }
  if (!metadata.security) {
    issues.push({
      level: "warn",
      field: withFieldPrefix(fieldPrefix, "security"),
      message: "missing security notes",
    });
  } else if (
    !metadata.security.summary &&
    (!metadata.security.risks || metadata.security.risks.length === 0) &&
    (!metadata.security.safeDefaults || metadata.security.safeDefaults.length === 0)
  ) {
    issues.push({
      level: "warn",
      field: withFieldPrefix(fieldPrefix, "security"),
      message: "security notes are present but empty",
    });
  }
  if (!metadata.quality) {
    issues.push({
      level: "warn",
      field: withFieldPrefix(fieldPrefix, "quality"),
      message: "missing quality signals",
    });
  } else if (
    (!metadata.quality.signals || metadata.quality.signals.length === 0) &&
    (!metadata.quality.testStrategy || metadata.quality.testStrategy.length === 0)
  ) {
    issues.push({
      level: "warn",
      field: withFieldPrefix(fieldPrefix, "quality"),
      message: "quality section is present but empty",
    });
  }

  for (const [index, example] of (metadata.examples ?? []).entries()) {
    if (!example.description) {
      issues.push({
        level: "warn",
        field: withFieldPrefix(fieldPrefix, `examples[${index}].description`),
        message: "example is missing a description",
      });
    }
    if (!example.command && !example.prompt) {
      issues.push({
        level: "warn",
        field: withFieldPrefix(fieldPrefix, `examples[${index}]`),
        message: "example should include a command or prompt",
      });
    }
  }

  return issues;
}
