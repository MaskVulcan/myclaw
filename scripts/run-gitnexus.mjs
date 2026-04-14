#!/usr/bin/env node

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, "..");
const defaultBin = process.platform === "win32" ? "gitnexus.cmd" : "gitnexus";
const localBin = path.join(repoRoot, "node_modules", ".bin", defaultBin);
const command = existsSync(localBin) ? localBin : defaultBin;

const child = spawn(command, process.argv.slice(2), {
  stdio: "inherit",
  env: {
    ...process.env,
    GIT_DIR: process.env.GIT_DIR ?? path.join(repoRoot, ".git"),
    GIT_WORK_TREE: process.env.GIT_WORK_TREE ?? repoRoot,
  },
});

child.on("exit", (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 1);
});

child.on("error", (error) => {
  console.error(`Failed to start GitNexus (${command}): ${error.message}`);
  process.exit(1);
});
