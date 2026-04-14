import { describe, expect, it } from "vitest";
import { resolveRootHelpBundleName } from "../../scripts/write-cli-startup-metadata.ts";

describe("resolveRootHelpBundleName", () => {
  it("prefers the stable root-help bundle name when present", () => {
    expect(resolveRootHelpBundleName(["root-help-A1B2.js", "root-help.js"])).toBe("root-help.js");
  });

  it("falls back to a hashed root-help bundle name", () => {
    expect(resolveRootHelpBundleName(["entry.js", "root-help-A1B2.js"])).toBe(
      "root-help-A1B2.js",
    );
  });

  it("returns null when no root-help bundle exists", () => {
    expect(resolveRootHelpBundleName(["entry.js", "index.js"])).toBeNull();
  });
});
