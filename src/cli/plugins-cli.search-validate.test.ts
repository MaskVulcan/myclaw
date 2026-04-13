import { beforeEach, describe, expect, it } from "vitest";
import {
  buildPluginCatalogValidationReport,
  resetPluginsCliTestState,
  runPluginsCommand,
  runtimeLogs,
  searchPluginsFromClawHub,
} from "./plugins-cli-test-helpers.js";

describe("plugins cli search and validate", () => {
  beforeEach(() => {
    resetPluginsCliTestState();
  });

  it("searches ClawHub plugins from the native CLI", async () => {
    searchPluginsFromClawHub.mockResolvedValue([
      {
        score: 1,
        package: {
          name: "voice-call",
          displayName: "Voice Call",
          family: "code-plugin",
          channel: "official",
          isOfficial: true,
          createdAt: 1,
          updatedAt: 2,
          latestVersion: "1.2.3",
          summary: "Voice calling tools",
          capabilityTags: ["voice", "call"],
          verificationTier: "verified",
        },
      },
    ]);

    await runPluginsCommand(["plugins", "search", "voice"]);

    expect(searchPluginsFromClawHub).toHaveBeenCalledWith({
      query: "voice",
      limit: undefined,
      family: "all",
    });
    expect(runtimeLogs.some((line) => line.includes("voice-call v1.2.3  Voice Call"))).toBe(true);
  });

  it("validates plugin catalog metadata and exits non-zero on failures", async () => {
    buildPluginCatalogValidationReport.mockReturnValue({
      workspaceDir: "/tmp/workspace",
      diagnostics: [],
      summary: {
        total: 1,
        pass: 0,
        warn: 0,
        fail: 1,
        warningCount: 0,
        errorCount: 1,
      },
      plugins: [
        {
          id: "voice-call",
          name: "Voice Call",
          description: "Voice calling tools",
          format: "openclaw",
          manifestPath: "/tmp/plugins/voice-call/openclaw.plugin.json",
          rootDir: "/tmp/plugins/voice-call",
          issues: [
            {
              level: "error",
              field: "description",
              message: "missing plugin description",
            },
          ],
          status: "fail",
        },
      ],
    });

    await expect(runPluginsCommand(["plugins", "validate"])).rejects.toThrow("__exit__:1");

    expect(runtimeLogs.some((line) => line.includes("Plugin Catalog Validation"))).toBe(true);
    expect(runtimeLogs.some((line) => line.includes("missing plugin description"))).toBe(true);
  });
});
