import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { memoryCorePublicArtifactsProvider } from "./public-artifacts.js";

const tempDirs: string[] = [];

async function createTempWorkspace(): Promise<string> {
  const workspaceDir = await fs.mkdtemp(path.join(os.tmpdir(), "memory-public-artifacts-"));
  tempDirs.push(workspaceDir);
  return workspaceDir;
}

async function writeWorkspaceFile(
  workspaceDir: string,
  relativePath: string,
  content: string,
): Promise<void> {
  const absolutePath = path.join(workspaceDir, relativePath);
  await fs.mkdir(path.dirname(absolutePath), { recursive: true });
  await fs.writeFile(absolutePath, content, "utf-8");
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe("memoryCorePublicArtifactsProvider", () => {
  it("lists briefs, digests, artifacts, archives, and policy state across agent workspaces", async () => {
    const workspaceDir = await createTempWorkspace();
    await writeWorkspaceFile(workspaceDir, "memory/briefs/2026-04-16.md", "# Morning brief\n");
    await writeWorkspaceFile(workspaceDir, "memory/digests/2026-04-16.md", "# Daily digest\n");
    await writeWorkspaceFile(
      workspaceDir,
      "memory/archive/2026/04-summary.md",
      "# Archive summary\n",
    );
    await writeWorkspaceFile(workspaceDir, "memory/artifacts/project-overview.json", "{}\n");
    await writeWorkspaceFile(
      workspaceDir,
      "memory/policies/current.json",
      JSON.stringify({ recall: { preferCitationBoundGets: true } }),
    );

    const artifacts = await memoryCorePublicArtifactsProvider.listArtifacts({
      cfg: {
        agents: {
          list: [
            { id: "main", default: true, workspace: workspaceDir },
            { id: "ops", workspace: workspaceDir },
          ],
        },
      },
    });

    expect(artifacts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "brief",
          relativePath: "memory/briefs/2026-04-16.md",
          contentType: "markdown",
          agentIds: ["main", "ops"],
        }),
        expect.objectContaining({
          kind: "digest",
          relativePath: "memory/digests/2026-04-16.md",
          contentType: "markdown",
          agentIds: ["main", "ops"],
        }),
        expect.objectContaining({
          kind: "archive-summary",
          relativePath: "memory/archive/2026/04-summary.md",
          contentType: "markdown",
        }),
        expect.objectContaining({
          kind: "artifact",
          relativePath: "memory/artifacts/project-overview.json",
          contentType: "json",
        }),
        expect.objectContaining({
          kind: "policy-state",
          relativePath: "memory/policies/current.json",
          contentType: "json",
        }),
      ]),
    );
  });
});
