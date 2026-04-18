import type { Command } from "commander";
import { captureDocpipeDocumentIngestToMemory } from "../memory-lifecycle/document-ingest-capture.js";
import { defaultRuntime, type RuntimeEnv } from "../runtime.js";
import {
  extractPrimaryCommandPassthroughArgs,
  resolveBundledSkillScriptPath,
  runBundledSkillScript,
} from "./bundled-skill-cli.js";

const DOCPIPE_COMMAND = "docpipe";
const DOCPIPE_SCRIPT_PATH = "skills/document-processing-pipeline/scripts/docpipe";

export function resolveDocpipeScriptPath(moduleUrl: string = import.meta.url): string {
  return resolveBundledSkillScriptPath(DOCPIPE_SCRIPT_PATH, moduleUrl);
}

function parseDocpipeIngestArgs(args: readonly string[]): {
  sourcePath: string;
  runDir: string;
  backend?: string;
  dryRun: boolean;
} | null {
  if (args[0] !== "ingest") {
    return null;
  }
  const sourcePath = args[1]?.trim();
  if (!sourcePath) {
    return null;
  }
  let runDir = "";
  let backend: string | undefined;
  let dryRun = false;
  for (let index = 2; index < args.length; index += 1) {
    const token = args[index]?.trim() ?? "";
    if (!token) {
      continue;
    }
    if (token === "--dry-run") {
      dryRun = true;
      continue;
    }
    if (token === "--run-dir" && args[index + 1]) {
      runDir = args[index + 1]!.trim();
      index += 1;
      continue;
    }
    if (token.startsWith("--run-dir=")) {
      runDir = token.slice("--run-dir=".length).trim();
      continue;
    }
    if (token === "--backend" && args[index + 1]) {
      backend = args[index + 1]!.trim();
      index += 1;
      continue;
    }
    if (token.startsWith("--backend=")) {
      backend = token.slice("--backend=".length).trim();
    }
  }
  return runDir
    ? {
        sourcePath,
        runDir,
        backend: backend?.trim() ? backend.trim() : undefined,
        dryRun,
      }
    : null;
}

export async function runDocpipeCliFromArgv(
  argv: readonly string[],
  deps: {
    spawn?: typeof import("node:child_process").spawnSync;
    runtime?: RuntimeEnv;
    env?: NodeJS.ProcessEnv;
    moduleUrl?: string;
  } = {},
): boolean {
  const forwardedArgs = extractPrimaryCommandPassthroughArgs(argv, DOCPIPE_COMMAND);
  if (!forwardedArgs) {
    return false;
  }

  const exitCode = runBundledSkillScript(resolveDocpipeScriptPath(deps.moduleUrl), forwardedArgs, {
    spawn: deps.spawn,
    runtime: deps.runtime,
    env: deps.env,
  });
  if (exitCode === 0) {
    const ingestArgs = parseDocpipeIngestArgs(forwardedArgs);
    if (ingestArgs) {
      await captureDocpipeDocumentIngestToMemory({
        sourcePath: ingestArgs.sourcePath,
        runDir: ingestArgs.runDir,
        backend: ingestArgs.backend,
        dryRun: ingestArgs.dryRun,
        env: deps.env,
      });
    }
  }
  if (exitCode !== 0) {
    (deps.runtime ?? defaultRuntime).exit(exitCode);
  }

  return true;
}

export function registerDocpipeCli(program: Command) {
  program
    .command(DOCPIPE_COMMAND)
    .description("Run the bundled document-processing pipeline CLI")
    .allowUnknownOption(true)
    .allowExcessArguments(true)
    .addHelpText(
      "after",
      [
        "",
        "Examples:",
        "  openclaw docpipe doctor",
        "  openclaw docpipe ingest ./input.pdf --run-dir ./work/run",
        "  openclaw docpipe assemble-markdown --run-dir ./work/run",
        "",
      ].join("\n"),
    )
    .action(async () => {
      if (!(await runDocpipeCliFromArgv(process.argv))) {
        defaultRuntime.exit(2);
      }
    });
}
