import { describe, expect, it } from "vitest";
import {
  auditAgentPackageCatalogMetadata,
  parseAgentPackageCatalogMetadata,
} from "./catalog-metadata.js";

describe("parseAgentPackageCatalogMetadata", () => {
  it("normalizes supported catalog metadata fields", () => {
    const result = parseAgentPackageCatalogMetadata({
      category: "Automation",
      tags: [" CLI ", "automation", "cli"],
      interactionModes: ["CLI", "tool", "bad-mode"],
      prerequisites: "ffmpeg, api key",
      examples: [
        {
          title: "Basic run",
          description: "Run the tool against a URL.",
          command: "myclaw crawl https://example.com",
        },
      ],
      security: {
        summary: "Reads local files only when explicitly asked.",
        risks: ["executes user-provided binaries"],
        safeDefaults: ["dry-run by default"],
      },
      quality: {
        signals: ["bundled tests"],
        testStrategy: ["contract coverage"],
      },
    });

    expect(result.metadata).toEqual({
      category: "Automation",
      tags: ["cli", "automation"],
      interactionModes: ["cli", "tool"],
      prerequisites: ["ffmpeg", "api key"],
      examples: [
        {
          title: "Basic run",
          description: "Run the tool against a URL.",
          command: "myclaw crawl https://example.com",
        },
      ],
      security: {
        summary: "Reads local files only when explicitly asked.",
        risks: ["executes user-provided binaries"],
        safeDefaults: ["dry-run by default"],
      },
      quality: {
        signals: ["bundled tests"],
        testStrategy: ["contract coverage"],
      },
    });
    expect(result.issues).toEqual([
      {
        level: "error",
        field: "catalog.interactionModes",
        message: 'unknown interaction mode "bad-mode"',
      },
    ]);
  });

  it("reports invalid catalog shapes", () => {
    expect(parseAgentPackageCatalogMetadata("oops")).toEqual({
      metadata: undefined,
      issues: [
        {
          level: "error",
          field: "catalog",
          message: "catalog must be an object",
        },
      ],
    });
    expect(
      parseAgentPackageCatalogMetadata(
        {
          examples: "bad",
        },
        { fieldPrefix: "plugin.catalog" },
      ),
    ).toEqual({
      metadata: undefined,
      issues: [
        {
          level: "error",
          field: "plugin.catalog.examples",
          message: "examples must be an array",
        },
      ],
    });
  });
});

describe("auditAgentPackageCatalogMetadata", () => {
  it("warns when discovery metadata is thin", () => {
    expect(
      auditAgentPackageCatalogMetadata({
        examples: [{}],
        security: {},
        quality: {},
      }),
    ).toEqual([
      {
        level: "warn",
        field: "catalog.category",
        message: "missing category",
      },
      {
        level: "warn",
        field: "catalog.tags",
        message: "missing tags",
      },
      {
        level: "warn",
        field: "catalog.interactionModes",
        message: "missing interaction modes",
      },
      {
        level: "warn",
        field: "catalog.security",
        message: "security notes are present but empty",
      },
      {
        level: "warn",
        field: "catalog.quality",
        message: "quality section is present but empty",
      },
      {
        level: "warn",
        field: "catalog.examples[0].description",
        message: "example is missing a description",
      },
      {
        level: "warn",
        field: "catalog.examples[0]",
        message: "example should include a command or prompt",
      },
    ]);
  });
});
