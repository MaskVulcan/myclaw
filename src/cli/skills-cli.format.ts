import type { SkillStatusEntry, SkillStatusReport } from "../agents/skills-status.js";
import type { SkillCatalogValidationReport } from "../agents/skills-validation.js";
import { sanitizeForLog, stripAnsi } from "../terminal/ansi.js";
import { getTerminalTableWidth, renderTable } from "../terminal/table.js";
import { theme } from "../terminal/theme.js";
import { shortenHomePath } from "../utils.js";
import { formatCliCommand } from "./command-format.js";

export type SkillsListOptions = {
  json?: boolean;
  eligible?: boolean;
  verbose?: boolean;
};

export type SkillInfoOptions = {
  json?: boolean;
};

export type SkillsCheckOptions = {
  json?: boolean;
};

export type SkillsValidateOptions = {
  json?: boolean;
};

function appendClawHubHint(output: string, json?: boolean): string {
  if (json) {
    return output;
  }
  return `${output}\n\nTip: use \`openclaw skills search\`, \`openclaw skills install\`, and \`openclaw skills update\` for ClawHub-backed skills.`;
}

function formatSkillStatus(skill: SkillStatusEntry): string {
  if (skill.eligible) {
    return theme.success("✓ ready");
  }
  if (skill.disabled) {
    return theme.warn("⏸ disabled");
  }
  if (skill.blockedByAllowlist) {
    return theme.warn("🚫 blocked");
  }
  return theme.warn("△ needs setup");
}

function normalizeSkillEmoji(emoji?: string): string {
  return (emoji ?? "📦").replaceAll("\uFE0E", "\uFE0F");
}

const REMAINING_ESC_SEQUENCE_REGEX = new RegExp(
  String.raw`\u001b(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])`,
  "g",
);
const JSON_CONTROL_CHAR_REGEX = new RegExp(String.raw`[\u0000-\u001f\u007f-\u009f]`, "g");

function sanitizeJsonString(value: string): string {
  return stripAnsi(value)
    .replace(REMAINING_ESC_SEQUENCE_REGEX, "")
    .replace(JSON_CONTROL_CHAR_REGEX, "");
}

function sanitizeJsonValue(value: unknown): unknown {
  if (typeof value === "string") {
    return sanitizeJsonString(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeJsonValue(item));
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, entryValue]) => [key, sanitizeJsonValue(entryValue)]),
    );
  }
  return value;
}
function formatSkillName(skill: SkillStatusEntry): string {
  const emoji = normalizeSkillEmoji(skill.emoji);
  return `${emoji} ${theme.command(sanitizeForLog(skill.name))}`;
}

function formatSkillMissingSummary(skill: SkillStatusEntry): string {
  const missing: string[] = [];
  if (skill.missing.bins.length > 0) {
    missing.push(`bins: ${skill.missing.bins.join(", ")}`);
  }
  if (skill.missing.anyBins.length > 0) {
    missing.push(`anyBins: ${skill.missing.anyBins.join(", ")}`);
  }
  if (skill.missing.env.length > 0) {
    missing.push(`env: ${skill.missing.env.join(", ")}`);
  }
  if (skill.missing.config.length > 0) {
    missing.push(`config: ${skill.missing.config.join(", ")}`);
  }
  if (skill.missing.os.length > 0) {
    missing.push(`os: ${skill.missing.os.join(", ")}`);
  }
  return missing.join("; ");
}

function formatSkillCatalogSummary(skill: SkillStatusEntry): string {
  const catalog = skill.catalog;
  if (!catalog) {
    return "";
  }
  const parts: string[] = [];
  if (catalog.category) {
    parts.push(catalog.category);
  }
  if (catalog.interactionModes && catalog.interactionModes.length > 0) {
    parts.push(catalog.interactionModes.join("/"));
  }
  if (catalog.tags && catalog.tags.length > 0) {
    parts.push(catalog.tags.slice(0, 3).join(", "));
  }
  return parts.join(" | ");
}

export function formatSkillsList(report: SkillStatusReport, opts: SkillsListOptions): string {
  const skills = opts.eligible ? report.skills.filter((s) => s.eligible) : report.skills;

  if (opts.json) {
    const jsonReport = sanitizeJsonValue({
      workspaceDir: report.workspaceDir,
      managedSkillsDir: report.managedSkillsDir,
      skills: skills.map((s) => ({
        name: s.name,
        description: s.description,
        emoji: s.emoji,
        capabilities: s.capabilities,
        capabilitySummary: s.capabilitySummary,
        disclosureMode: s.disclosureMode,
        eligible: s.eligible,
        disabled: s.disabled,
        blockedByAllowlist: s.blockedByAllowlist,
        source: s.source,
        bundled: s.bundled,
        primaryEnv: s.primaryEnv,
        homepage: s.homepage,
        catalog: s.catalog,
        missing: s.missing,
      })),
    });
    return JSON.stringify(jsonReport, null, 2);
  }

  if (skills.length === 0) {
    const message = opts.eligible
      ? `No eligible skills found. Run \`${formatCliCommand("openclaw skills list")}\` to see all skills.`
      : "No skills found.";
    return appendClawHubHint(message, opts.json);
  }

  const eligible = skills.filter((s) => s.eligible);
  const tableWidth = getTerminalTableWidth();
  const rows = skills.map((skill) => {
    const missing = formatSkillMissingSummary(skill);
    return {
      Status: formatSkillStatus(skill),
      Skill: formatSkillName(skill),
      Description: theme.muted(skill.description),
      Catalog: theme.muted(formatSkillCatalogSummary(skill)),
      Source: skill.source,
      Missing: missing ? theme.warn(missing) : "",
    };
  });

  const columns = [
    { key: "Status", header: "Status", minWidth: 10 },
    { key: "Skill", header: "Skill", minWidth: 22 },
    { key: "Description", header: "Description", minWidth: 24, flex: true },
    { key: "Source", header: "Source", minWidth: 10 },
  ];
  if (opts.verbose) {
    columns.splice(3, 0, { key: "Catalog", header: "Catalog", minWidth: 18, flex: true });
    columns.push({ key: "Missing", header: "Missing", minWidth: 18, flex: true });
  }

  const lines: string[] = [];
  lines.push(
    `${theme.heading("Skills")} ${theme.muted(`(${eligible.length}/${skills.length} ready)`)}`,
  );
  lines.push(
    renderTable({
      width: tableWidth,
      columns,
      rows,
    }).trimEnd(),
  );

  return appendClawHubHint(lines.join("\n"), opts.json);
}

export function formatSkillInfo(
  report: SkillStatusReport,
  skillName: string,
  opts: SkillInfoOptions,
): string {
  const skill = report.skills.find((s) => s.name === skillName || s.skillKey === skillName);

  if (!skill) {
    if (opts.json) {
      return JSON.stringify({ error: "not found", skill: skillName }, null, 2);
    }
    return appendClawHubHint(
      `Skill "${skillName}" not found. Run \`${formatCliCommand("openclaw skills list")}\` to see available skills.`,
      opts.json,
    );
  }

  if (opts.json) {
    return JSON.stringify(sanitizeJsonValue(skill), null, 2);
  }

  const lines: string[] = [];
  const emoji = normalizeSkillEmoji(skill.emoji);
  const status = skill.eligible
    ? theme.success("✓ Ready")
    : skill.disabled
      ? theme.warn("⏸ Disabled")
      : skill.blockedByAllowlist
        ? theme.warn("🚫 Blocked by allowlist")
        : theme.warn("△ Needs setup");

  const safeName = sanitizeForLog(skill.name);
  const safeHomepage = skill.homepage ? sanitizeForLog(skill.homepage) : undefined;
  const safeSkillKey = sanitizeForLog(skill.skillKey);

  lines.push(`${emoji} ${theme.heading(safeName)} ${status}`);
  lines.push("");
  lines.push(sanitizeForLog(skill.description));
  lines.push("");

  lines.push(theme.heading("Details:"));
  lines.push(`${theme.muted("  Source:")} ${sanitizeForLog(skill.source)}`);
  lines.push(`${theme.muted("  Path:")} ${shortenHomePath(skill.filePath)}`);
  if (safeHomepage) {
    lines.push(`${theme.muted("  Homepage:")} ${safeHomepage}`);
  }
  if (skill.primaryEnv) {
    lines.push(`${theme.muted("  Primary env:")} ${skill.primaryEnv}`);
  }
  if (skill.capabilities.length > 0) {
    lines.push(`${theme.muted("  Capabilities:")} ${skill.capabilities.join(", ")}`);
  }
  lines.push(`${theme.muted("  Disclosure:")} ${skill.disclosureMode}`);
  if (skill.capabilitySummary) {
    lines.push(
      `${theme.muted("  Capability summary:")} ${sanitizeForLog(skill.capabilitySummary)}`,
    );
  }
  if (skill.catalog) {
    lines.push("");
    lines.push(theme.heading("Catalog:"));
    if (skill.catalog.category) {
      lines.push(`${theme.muted("  Category:")} ${sanitizeForLog(skill.catalog.category)}`);
    }
    if (skill.catalog.tags && skill.catalog.tags.length > 0) {
      lines.push(`${theme.muted("  Tags:")} ${skill.catalog.tags.join(", ")}`);
    }
    if (skill.catalog.interactionModes && skill.catalog.interactionModes.length > 0) {
      lines.push(
        `${theme.muted("  Interaction modes:")} ${skill.catalog.interactionModes.join(", ")}`,
      );
    }
    if (skill.catalog.prerequisites && skill.catalog.prerequisites.length > 0) {
      lines.push(`${theme.muted("  Prerequisites:")} ${skill.catalog.prerequisites.join(", ")}`);
    }
    if (skill.catalog.examples && skill.catalog.examples.length > 0) {
      lines.push(`${theme.muted("  Examples:")}`);
      for (const example of skill.catalog.examples) {
        const exampleParts = [
          example.title ? sanitizeForLog(example.title) : undefined,
          example.description ? sanitizeForLog(example.description) : undefined,
        ].filter((entry): entry is string => Boolean(entry));
        if (example.command) {
          exampleParts.push(`cmd: ${sanitizeForLog(example.command)}`);
        }
        if (example.prompt) {
          exampleParts.push(`prompt: ${sanitizeForLog(example.prompt)}`);
        }
        lines.push(`    - ${exampleParts.join(" | ")}`);
      }
    }
    if (skill.catalog.security) {
      if (skill.catalog.security.summary) {
        lines.push(
          `${theme.muted("  Security:")} ${sanitizeForLog(skill.catalog.security.summary)}`,
        );
      }
      if (skill.catalog.security.risks && skill.catalog.security.risks.length > 0) {
        lines.push(`${theme.muted("  Risks:")} ${skill.catalog.security.risks.join(", ")}`);
      }
      if (skill.catalog.security.safeDefaults && skill.catalog.security.safeDefaults.length > 0) {
        lines.push(
          `${theme.muted("  Safe defaults:")} ${skill.catalog.security.safeDefaults.join(", ")}`,
        );
      }
    }
    if (skill.catalog.quality) {
      if (skill.catalog.quality.signals && skill.catalog.quality.signals.length > 0) {
        lines.push(
          `${theme.muted("  Quality signals:")} ${skill.catalog.quality.signals.join(", ")}`,
        );
      }
      if (skill.catalog.quality.testStrategy && skill.catalog.quality.testStrategy.length > 0) {
        lines.push(
          `${theme.muted("  Test strategy:")} ${skill.catalog.quality.testStrategy.join(", ")}`,
        );
      }
    }
  }

  const hasRequirements =
    skill.requirements.bins.length > 0 ||
    skill.requirements.anyBins.length > 0 ||
    skill.requirements.env.length > 0 ||
    skill.requirements.config.length > 0 ||
    skill.requirements.os.length > 0;

  if (hasRequirements) {
    lines.push("");
    lines.push(theme.heading("Requirements:"));
    if (skill.requirements.bins.length > 0) {
      const binsStatus = skill.requirements.bins.map((bin) => {
        const missing = skill.missing.bins.includes(bin);
        return missing ? theme.error(`✗ ${bin}`) : theme.success(`✓ ${bin}`);
      });
      lines.push(`${theme.muted("  Binaries:")} ${binsStatus.join(", ")}`);
    }
    if (skill.requirements.anyBins.length > 0) {
      const anyBinsMissing = skill.missing.anyBins.length > 0;
      const anyBinsStatus = skill.requirements.anyBins.map((bin) => {
        const missing = anyBinsMissing;
        return missing ? theme.error(`✗ ${bin}`) : theme.success(`✓ ${bin}`);
      });
      lines.push(`${theme.muted("  Any binaries:")} ${anyBinsStatus.join(", ")}`);
    }
    if (skill.requirements.env.length > 0) {
      const envStatus = skill.requirements.env.map((env) => {
        const missing = skill.missing.env.includes(env);
        return missing ? theme.error(`✗ ${env}`) : theme.success(`✓ ${env}`);
      });
      lines.push(`${theme.muted("  Environment:")} ${envStatus.join(", ")}`);
    }
    if (skill.requirements.config.length > 0) {
      const configStatus = skill.requirements.config.map((cfg) => {
        const missing = skill.missing.config.includes(cfg);
        return missing ? theme.error(`✗ ${cfg}`) : theme.success(`✓ ${cfg}`);
      });
      lines.push(`${theme.muted("  Config:")} ${configStatus.join(", ")}`);
    }
    if (skill.requirements.os.length > 0) {
      const osStatus = skill.requirements.os.map((osName) => {
        const missing = skill.missing.os.includes(osName);
        return missing ? theme.error(`✗ ${osName}`) : theme.success(`✓ ${osName}`);
      });
      lines.push(`${theme.muted("  OS:")} ${osStatus.join(", ")}`);
    }
  }

  if (skill.install.length > 0 && !skill.eligible) {
    lines.push("");
    lines.push(theme.heading("Install options:"));
    for (const inst of skill.install) {
      lines.push(`  ${theme.warn("→")} ${inst.label}`);
    }
  }

  if (skill.primaryEnv && skill.missing.env.includes(skill.primaryEnv)) {
    lines.push("");
    lines.push(theme.heading("API key setup:"));
    if (safeHomepage) {
      lines.push(`  Get your key: ${safeHomepage}`);
    }
    lines.push(
      `  Save via UI: ${theme.muted("Control UI → Skills → ")}${safeName}${theme.muted(" → Save key")}`,
    );
    lines.push(
      `  Save via CLI: ${formatCliCommand(`openclaw config set skills.entries.${safeSkillKey}.apiKey YOUR_KEY`)}`,
    );
    lines.push(
      `  Stored in: ${theme.muted("~/.openclaw/openclaw.json")} ${theme.muted(`(skills.entries.${safeSkillKey}.apiKey)`)}`,
    );
  }

  return appendClawHubHint(lines.join("\n"), opts.json);
}

export function formatSkillsCheck(report: SkillStatusReport, opts: SkillsCheckOptions): string {
  const eligible = report.skills.filter((s) => s.eligible);
  const disabled = report.skills.filter((s) => s.disabled);
  const blocked = report.skills.filter((s) => s.blockedByAllowlist && !s.disabled);
  const missingReqs = report.skills.filter(
    (s) => !s.eligible && !s.disabled && !s.blockedByAllowlist,
  );

  if (opts.json) {
    return JSON.stringify(
      sanitizeJsonValue({
        summary: {
          total: report.skills.length,
          eligible: eligible.length,
          disabled: disabled.length,
          blocked: blocked.length,
          missingRequirements: missingReqs.length,
        },
        eligible: eligible.map((s) => s.name),
        disabled: disabled.map((s) => s.name),
        blocked: blocked.map((s) => s.name),
        missingRequirements: missingReqs.map((s) => ({
          name: s.name,
          missing: s.missing,
          install: s.install,
        })),
      }),
      null,
      2,
    );
  }

  const lines: string[] = [];
  lines.push(theme.heading("Skills Status Check"));
  lines.push("");
  lines.push(`${theme.muted("Total:")} ${report.skills.length}`);
  lines.push(`${theme.success("✓")} ${theme.muted("Eligible:")} ${eligible.length}`);
  lines.push(`${theme.warn("⏸")} ${theme.muted("Disabled:")} ${disabled.length}`);
  lines.push(`${theme.warn("🚫")} ${theme.muted("Blocked by allowlist:")} ${blocked.length}`);
  lines.push(`${theme.error("✗")} ${theme.muted("Missing requirements:")} ${missingReqs.length}`);

  if (eligible.length > 0) {
    lines.push("");
    lines.push(theme.heading("Ready to use:"));
    for (const skill of eligible) {
      const emoji = normalizeSkillEmoji(skill.emoji);
      lines.push(`  ${emoji} ${sanitizeForLog(skill.name)}`);
    }
  }

  if (missingReqs.length > 0) {
    lines.push("");
    lines.push(theme.heading("Missing requirements:"));
    for (const skill of missingReqs) {
      const emoji = normalizeSkillEmoji(skill.emoji);
      const missing = formatSkillMissingSummary(skill);
      lines.push(`  ${emoji} ${sanitizeForLog(skill.name)} ${theme.muted(`(${missing})`)}`);
    }
  }

  return appendClawHubHint(lines.join("\n"), opts.json);
}

function formatValidationStatus(status: "pass" | "warn" | "fail"): string {
  if (status === "pass") {
    return theme.success("pass");
  }
  if (status === "warn") {
    return theme.warn("warn");
  }
  return theme.error("fail");
}

export function formatSkillsValidate(
  report: SkillCatalogValidationReport,
  skillName: string | undefined,
  opts: SkillsValidateOptions,
): string {
  const skills = skillName
    ? report.skills.filter((skill) => skill.name === skillName || skill.skillKey === skillName)
    : report.skills;

  if (skillName && skills.length === 0) {
    if (opts.json) {
      return JSON.stringify({ error: "not found", skill: skillName }, null, 2);
    }
    return `Skill "${skillName}" not found.`;
  }

  if (opts.json) {
    return JSON.stringify(
      sanitizeJsonValue({
        workspaceDir: report.workspaceDir,
        managedSkillsDir: report.managedSkillsDir,
        summary: {
          total: skills.length,
          pass: skills.filter((entry) => entry.status === "pass").length,
          warn: skills.filter((entry) => entry.status === "warn").length,
          fail: skills.filter((entry) => entry.status === "fail").length,
          warningCount: skills
            .flatMap((entry) => entry.issues)
            .filter((issue) => issue.level === "warn").length,
          errorCount: skills
            .flatMap((entry) => entry.issues)
            .filter((issue) => issue.level === "error").length,
        },
        skills,
      }),
      null,
      2,
    );
  }

  if (skillName && skills.length === 1) {
    const skill = skills[0];
    const lines = [
      `${theme.heading(sanitizeForLog(skill.name))} ${formatValidationStatus(skill.status)}`,
      `${theme.muted("Path:")} ${shortenHomePath(skill.filePath)}`,
    ];
    if (skill.catalog?.category) {
      lines.push(`${theme.muted("Category:")} ${sanitizeForLog(skill.catalog.category)}`);
    }
    lines.push("");
    if (skill.issues.length === 0) {
      lines.push(theme.success("No validation issues found."));
    } else {
      lines.push(theme.heading("Issues:"));
      for (const issue of skill.issues) {
        const marker = issue.level === "error" ? theme.error("error") : theme.warn("warn");
        lines.push(`  [${marker}] ${issue.field}: ${issue.message}`);
      }
    }
    return lines.join("\n");
  }

  const rows = skills.map((skill) => ({
    Status: formatValidationStatus(skill.status),
    Skill: sanitizeForLog(skill.name),
    Category: skill.catalog?.category ?? "",
    Issues:
      skill.issues.length > 0
        ? theme.muted(
            skill.issues
              .slice(0, 2)
              .map((issue) => issue.message)
              .join("; "),
          )
        : theme.success("clean"),
  }));

  return [
    `${theme.heading("Skill Catalog Validation")} ${theme.muted(`(${skills.filter((entry) => entry.status === "pass").length}/${skills.length} clean)`)}`,
    renderTable({
      width: getTerminalTableWidth(),
      columns: [
        { key: "Status", header: "Status", minWidth: 8 },
        { key: "Skill", header: "Skill", minWidth: 18, flex: true },
        { key: "Category", header: "Category", minWidth: 14 },
        { key: "Issues", header: "Issues", minWidth: 32, flex: true },
      ],
      rows,
    }).trimEnd(),
  ].join("\n");
}
