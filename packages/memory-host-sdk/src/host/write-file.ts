import { resolveAgentWorkspaceDir } from "../../../../src/agents/agent-scope.js";
import type { OpenClawConfig } from "../../../../src/config/config.js";
import { appendFileWithinRoot } from "../../../../src/infra/fs-safe.js";

export async function appendAgentWorkspaceFile(params: {
  cfg: OpenClawConfig;
  agentId: string;
  relativePath: string;
  data: string | Buffer;
  encoding?: BufferEncoding;
  prependNewlineIfNeeded?: boolean;
}): Promise<void> {
  await appendFileWithinRoot({
    rootDir: resolveAgentWorkspaceDir(params.cfg, params.agentId),
    relativePath: params.relativePath,
    data: params.data,
    encoding: params.encoding,
    prependNewlineIfNeeded: params.prependNewlineIfNeeded,
  });
}
