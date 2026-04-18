import fs from "node:fs/promises";
import path from "node:path";
import { listAgentIds, resolveAgentWorkspaceDir } from "../../../src/agents/agent-scope.js";
import type { OpenClawConfig } from "../../../src/config/config.js";
import type {
  MemoryPluginPublicArtifact,
  MemoryPluginPublicArtifactsProvider,
} from "../../../src/plugins/memory-state.js";

type ArtifactRoot = {
  relativeRoot: string;
  kind: string;
  extensions: Set<string>;
};

const ARTIFACT_ROOTS: ArtifactRoot[] = [
  {
    relativeRoot: "memory/briefs",
    kind: "brief",
    extensions: new Set([".md"]),
  },
  {
    relativeRoot: "memory/digests",
    kind: "digest",
    extensions: new Set([".md"]),
  },
  {
    relativeRoot: "memory/archive",
    kind: "archive-summary",
    extensions: new Set([".md"]),
  },
  {
    relativeRoot: "memory/artifacts",
    kind: "artifact",
    extensions: new Set([".md", ".json", ".txt"]),
  },
];

const STANDALONE_ARTIFACTS = [
  {
    relativePath: "memory/policies/current.json",
    kind: "policy-state",
  },
] as const;

function resolveContentType(relativePath: string): MemoryPluginPublicArtifact["contentType"] {
  const extension = path.extname(relativePath).toLowerCase();
  if (extension === ".json" || extension === ".jsonl") {
    return "json";
  }
  if (extension === ".txt") {
    return "text";
  }
  return "markdown";
}

async function statIfExists(targetPath: string) {
  try {
    return await fs.stat(targetPath);
  } catch {
    return null;
  }
}

async function walkArtifactFiles(rootDir: string, extensions: Set<string>): Promise<string[]> {
  const stat = await statIfExists(rootDir);
  if (!stat?.isDirectory()) {
    return [];
  }
  const result: string[] = [];
  const queue = [rootDir];
  while (queue.length > 0) {
    const currentDir = queue.shift();
    if (!currentDir) {
      continue;
    }
    const entries = await fs.readdir(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      const absolutePath = path.join(currentDir, entry.name);
      if (entry.isSymbolicLink()) {
        continue;
      }
      if (entry.isDirectory()) {
        queue.push(absolutePath);
        continue;
      }
      if (!entry.isFile()) {
        continue;
      }
      if (!extensions.has(path.extname(entry.name).toLowerCase())) {
        continue;
      }
      result.push(absolutePath);
    }
  }
  return result;
}

function recordArtifact(
  artifacts: Map<string, MemoryPluginPublicArtifact>,
  params: {
    workspaceDir: string;
    absolutePath: string;
    relativePath: string;
    agentId: string;
    kind: string;
  },
): void {
  const existing = artifacts.get(params.absolutePath);
  if (existing) {
    if (!existing.agentIds.includes(params.agentId)) {
      existing.agentIds.push(params.agentId);
      existing.agentIds.sort();
    }
    return;
  }
  artifacts.set(params.absolutePath, {
    kind: params.kind,
    workspaceDir: params.workspaceDir,
    relativePath: params.relativePath,
    absolutePath: params.absolutePath,
    agentIds: [params.agentId],
    contentType: resolveContentType(params.relativePath),
  });
}

async function listWorkspaceArtifacts(params: {
  cfg: OpenClawConfig;
  agentId: string;
  artifacts: Map<string, MemoryPluginPublicArtifact>;
}): Promise<void> {
  const workspaceDir = resolveAgentWorkspaceDir(params.cfg, params.agentId);
  for (const artifact of STANDALONE_ARTIFACTS) {
    const absolutePath = path.join(workspaceDir, artifact.relativePath);
    const stat = await statIfExists(absolutePath);
    if (!stat?.isFile()) {
      continue;
    }
    recordArtifact(params.artifacts, {
      workspaceDir,
      absolutePath,
      relativePath: artifact.relativePath,
      agentId: params.agentId,
      kind: artifact.kind,
    });
  }
  for (const root of ARTIFACT_ROOTS) {
    const absoluteRoot = path.join(workspaceDir, root.relativeRoot);
    const files = await walkArtifactFiles(absoluteRoot, root.extensions);
    for (const absolutePath of files) {
      const relativePath = path.relative(workspaceDir, absolutePath).replace(/\\/g, "/");
      recordArtifact(params.artifacts, {
        workspaceDir,
        absolutePath,
        relativePath,
        agentId: params.agentId,
        kind: root.kind,
      });
    }
  }
}

export const memoryCorePublicArtifactsProvider: MemoryPluginPublicArtifactsProvider = {
  async listArtifacts(params) {
    const artifacts = new Map<string, MemoryPluginPublicArtifact>();
    for (const agentId of listAgentIds(params.cfg)) {
      await listWorkspaceArtifacts({
        cfg: params.cfg,
        agentId,
        artifacts,
      });
    }
    return [...artifacts.values()].sort((left, right) => {
      if (left.workspaceDir !== right.workspaceDir) {
        return left.workspaceDir.localeCompare(right.workspaceDir);
      }
      return left.relativePath.localeCompare(right.relativePath);
    });
  },
};
