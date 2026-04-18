export const OPENCLAW_MEMORY_WORKSPACE_DIR_ENV = "OPENCLAW_WORKSPACE_DIR";
export const OPENCLAW_MEMORY_AGENT_ID_ENV = "OPENCLAW_AGENT_ID";
export const OPENCLAW_MEMORY_SESSION_KEY_ENV = "OPENCLAW_SESSION_KEY";
export const OPENCLAW_MEMORY_ACTIVE_PROJECT_ID_ENV = "OPENCLAW_ACTIVE_PROJECT_ID";
export const OPENCLAW_MEMORY_CORPUS_ID_ENV = "OPENCLAW_MEMORY_CORPUS_ID";

export type MemoryLifecycleRuntimeContext = {
  workspaceDir?: string;
  agentId?: string;
  sessionKey?: string;
  activeProjectId?: string;
  corpusBaseId?: string;
};

function readTrimmedEnv(env: NodeJS.ProcessEnv, key: string): string | undefined {
  const value = env[key]?.trim();
  return value ? value : undefined;
}

export function resolveMemoryLifecycleRuntimeContextFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): MemoryLifecycleRuntimeContext {
  return {
    workspaceDir: readTrimmedEnv(env, OPENCLAW_MEMORY_WORKSPACE_DIR_ENV),
    agentId: readTrimmedEnv(env, OPENCLAW_MEMORY_AGENT_ID_ENV),
    sessionKey: readTrimmedEnv(env, OPENCLAW_MEMORY_SESSION_KEY_ENV),
    activeProjectId: readTrimmedEnv(env, OPENCLAW_MEMORY_ACTIVE_PROJECT_ID_ENV),
    corpusBaseId: readTrimmedEnv(env, OPENCLAW_MEMORY_CORPUS_ID_ENV),
  };
}

export function buildMemoryLifecycleEnvVars(
  params: MemoryLifecycleRuntimeContext,
): Record<string, string> {
  const env: Record<string, string> = {};
  if (params.workspaceDir?.trim()) {
    env[OPENCLAW_MEMORY_WORKSPACE_DIR_ENV] = params.workspaceDir.trim();
  }
  if (params.agentId?.trim()) {
    env[OPENCLAW_MEMORY_AGENT_ID_ENV] = params.agentId.trim();
  }
  if (params.sessionKey?.trim()) {
    env[OPENCLAW_MEMORY_SESSION_KEY_ENV] = params.sessionKey.trim();
  }
  if (params.activeProjectId?.trim()) {
    env[OPENCLAW_MEMORY_ACTIVE_PROJECT_ID_ENV] = params.activeProjectId.trim();
  }
  if (params.corpusBaseId?.trim()) {
    env[OPENCLAW_MEMORY_CORPUS_ID_ENV] = params.corpusBaseId.trim();
  }
  return env;
}
