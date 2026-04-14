import { describe, expect, it, vi } from "vitest";

const mockLoadPluginManifestRegistry = vi.hoisted(() => vi.fn());

vi.mock("../plugins/manifest-registry.js", () => ({
  loadPluginManifestRegistry: (...args: unknown[]) => mockLoadPluginManifestRegistry(...args),
}));

describe("validateConfigObjectRawWithPlugins channel metadata", () => {
  it("applies bundled channel defaults from plugin-owned schema metadata", async () => {
    const channelId = "acmechat";
    mockLoadPluginManifestRegistry.mockReturnValue({
      diagnostics: [],
      plugins: [
        {
          id: channelId,
          name: "Acme Chat",
          description: "Acme Chat plugin",
          origin: "bundled",
          channels: [channelId],
          providers: [],
          cliBackends: [],
          skills: [],
          hooks: [],
          rootDir: `/tmp/plugins/${channelId}`,
          source: `/tmp/plugins/${channelId}`,
          manifestPath: `/tmp/plugins/${channelId}/plugin.json`,
          configUiHints: {},
          channelCatalogMeta: {
            id: channelId,
            label: "Acme Chat",
            blurb: "Acme Chat channel",
          },
          channelConfigs: {
            [channelId]: {
              label: "Acme Chat",
              description: "Acme Chat channel",
              schema: {
                type: "object",
                properties: {
                  dmPolicy: {
                    type: "string",
                    enum: ["pairing", "allowlist"],
                    default: "pairing",
                  },
                },
                additionalProperties: false,
              },
              uiHints: {},
            },
          },
        },
      ],
    });

    const { validateConfigObjectRawWithPlugins } = await import("./validation.js");
    const result = validateConfigObjectRawWithPlugins({
      channels: {
        [channelId]: {},
      },
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.config.channels?.[channelId]).toEqual(
        expect.objectContaining({ dmPolicy: "pairing" }),
      );
    }
  });
});
