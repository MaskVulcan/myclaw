import type { Command } from "commander";
import {
  stewardAdjustMemoryPolicyCommand,
  stewardArchiveMemoryCommand,
  stewardCurateCommand,
  stewardCycleCommand,
  stewardDigestCommand,
  stewardEvaluateMemoryCommand,
  stewardFreshnessCommand,
  stewardIncubateSkillsCommand,
  stewardIngestCommand,
  stewardMaintainCommand,
  stewardMorningBriefCommand,
  stewardNightRoiCommand,
  stewardPromoteSkillsCommand,
  stewardRebuildGraphCommand,
} from "../../commands/steward.js";
import { defaultRuntime } from "../../runtime.js";
import { theme } from "../../terminal/theme.js";
import { runCommandWithRuntime } from "../cli-utils.js";
import { formatHelpExamples } from "../help-format.js";

export function registerStewardCommand(program: Command) {
  const steward = program
    .command("steward")
    .description("Automate memory and skill stewardship from recent sessions")
    .addHelpText(
      "after",
      () =>
        `\n${theme.heading("Examples:")}\n${formatHelpExamples([
          ["openclaw steward ingest", "Dry-run candidate extraction from recent sessions."],
          [
            "openclaw steward ingest --active 180 --recent 3 --apply",
            "Write staged memory/skill candidates for the last 3 active sessions.",
          ],
          [
            "openclaw steward ingest --agent work --json",
            "Emit machine-readable candidate planning for one agent.",
          ],
          [
            "openclaw steward ingest --workspace ~/vaults/main --apply",
            "Stage candidates into an explicit Obsidian/OpenClaw workspace.",
          ],
          [
            "openclaw steward curate --workspace ~/vaults/main --apply",
            "Promote staged memory inbox candidates into curated topic notes.",
          ],
          [
            "openclaw steward maintain --workspace ~/vaults/main --apply",
            "Split oversized evidence, rebuild MEMORY.md links, and clean malformed candidates.",
          ],
          [
            "openclaw steward evaluate-memory --workspace ~/vaults/main --apply",
            "Evaluate recall/promotion feedback and write memory policy recommendations.",
          ],
          [
            "openclaw steward adjust-memory-policy --workspace ~/vaults/main --apply",
            "Apply the latest memory policy recommendations into memory/policies/current.json.",
          ],
          [
            "openclaw steward archive-memory --workspace ~/vaults/main --apply",
            "Generate monthly/yearly archive rollups for older daily memory notes.",
          ],
          [
            "openclaw steward rebuild-graph --workspace ~/vaults/main --apply",
            "Rebuild the structured ontology/materialized graph view from narrative and structured sources.",
          ],
          [
            "openclaw steward digest --workspace ~/vaults/main --apply",
            "Generate the daily digest artifact from memory, meetings, projects, and corpus.",
          ],
          [
            "openclaw steward morning-brief --workspace ~/vaults/main --apply",
            "Generate the morning brief artifact from digests, open actions, and project state.",
          ],
          [
            "openclaw steward freshness --workspace ~/vaults/main --apply",
            "Generate memory freshness artifacts and stale-plane alerts.",
          ],
          [
            "openclaw steward night-roi --workspace ~/vaults/main --apply",
            "Summarize safe-ops productivity into a night ROI ledger and artifact.",
          ],
          [
            "openclaw steward incubate-skills --workspace ~/vaults/main --apply",
            "Cluster repeated skill candidates into incubator notes.",
          ],
          [
            "openclaw steward promote-skills --workspace ~/vaults/main --apply",
            "Promote ready incubator notes into real `skills/<slug>/SKILL.md` files.",
          ],
          [
            "openclaw steward cycle --workspace ~/vaults/main --apply",
            "Run ingest, curate, maintain, archive-memory, rebuild-graph, digest, morning-brief, evaluate-memory, adjust-memory-policy, freshness, night-roi, incubate-skills, and promote-skills as one pipeline.",
          ],
        ])}`,
    );

  steward
    .command("ingest")
    .description("Extract recent sessions into staged memory and skill candidates")
    .option("--store <path>", "Path to session store (default: resolved from config)")
    .option("--workspace <dir>", "Explicit workspace directory for steward outputs")
    .option("--agent <id>", "Agent id to inspect (default: configured default agent)")
    .option("--all-agents", "Aggregate sessions across all configured agents", false)
    .option("--active <minutes>", "Only inspect sessions updated within the past N minutes")
    .option("--recent <count>", "How many recent sessions to inspect", "5")
    .option("--apply", "Write candidates and steward ledger", false)
    .option("--json", "Output JSON", false)
    .action(async (opts) => {
      await runCommandWithRuntime(defaultRuntime, async () => {
        await stewardIngestCommand(
          {
            store: opts.store as string | undefined,
            workspace: opts.workspace as string | undefined,
            agent: opts.agent as string | undefined,
            allAgents: Boolean(opts.allAgents),
            active: opts.active as string | undefined,
            recent: opts.recent as string | undefined,
            apply: Boolean(opts.apply),
            json: Boolean(opts.json),
          },
          defaultRuntime,
        );
      });
    });

  steward
    .command("curate")
    .description("Promote steward inbox candidates into curated long-term topic notes")
    .option("--workspace <dir>", "Explicit workspace directory for steward outputs")
    .option(
      "--agent <id>",
      "Agent id whose workspace should be curated when --workspace is omitted",
    )
    .option("--limit <count>", "How many staged candidates to inspect", "20")
    .option("--apply", "Write curated notes, MEMORY.md links, and steward ledger", false)
    .option("--json", "Output JSON", false)
    .action(async (opts) => {
      await runCommandWithRuntime(defaultRuntime, async () => {
        await stewardCurateCommand(
          {
            workspace: opts.workspace as string | undefined,
            agent: opts.agent as string | undefined,
            limit: opts.limit as string | undefined,
            apply: Boolean(opts.apply),
            json: Boolean(opts.json),
          },
          defaultRuntime,
        );
      });
    });

  steward
    .command("maintain")
    .description("Maintain curated memory notes, evidence size, and steward candidate hygiene")
    .option("--workspace <dir>", "Explicit workspace directory for steward outputs")
    .option(
      "--agent <id>",
      "Agent id whose workspace should be maintained when --workspace is omitted",
    )
    .option("--apply", "Write maintained topic notes, cleanup deletions, and steward ledger", false)
    .option("--json", "Output JSON", false)
    .action(async (opts) => {
      await runCommandWithRuntime(defaultRuntime, async () => {
        await stewardMaintainCommand(
          {
            workspace: opts.workspace as string | undefined,
            agent: opts.agent as string | undefined,
            apply: Boolean(opts.apply),
            json: Boolean(opts.json),
          },
          defaultRuntime,
        );
      });
    });

  steward
    .command("evaluate-memory")
    .description("Evaluate recall usage, promotion outcomes, and memory policy pressure")
    .option("--workspace <dir>", "Explicit workspace directory for steward outputs")
    .option(
      "--agent <id>",
      "Agent id whose workspace should be evaluated when --workspace is omitted",
    )
    .option(
      "--lookback-days <count>",
      "How many recent days of recall/promotion ledgers to inspect",
      "14",
    )
    .option("--apply", "Write evaluation snapshots and policy-adjustment ledgers", false)
    .option("--json", "Output JSON", false)
    .action(async (opts) => {
      await runCommandWithRuntime(defaultRuntime, async () => {
        await stewardEvaluateMemoryCommand(
          {
            workspace: opts.workspace as string | undefined,
            agent: opts.agent as string | undefined,
            lookbackDays: opts.lookbackDays as string | undefined,
            apply: Boolean(opts.apply),
            json: Boolean(opts.json),
          },
          defaultRuntime,
        );
      });
    });

  steward
    .command("adjust-memory-policy")
    .description("Apply the latest evaluated memory policy recommendations")
    .option("--workspace <dir>", "Explicit workspace directory for steward outputs")
    .option(
      "--agent <id>",
      "Agent id whose workspace policy should be adjusted when --workspace is omitted",
    )
    .option("--apply", "Write memory policy state and policy-application ledgers", false)
    .option("--json", "Output JSON", false)
    .action(async (opts) => {
      await runCommandWithRuntime(defaultRuntime, async () => {
        await stewardAdjustMemoryPolicyCommand(
          {
            workspace: opts.workspace as string | undefined,
            agent: opts.agent as string | undefined,
            apply: Boolean(opts.apply),
            json: Boolean(opts.json),
          },
          defaultRuntime,
        );
      });
    });

  steward
    .command("archive-memory")
    .description("Generate monthly and yearly archive rollups for older daily memory")
    .option("--workspace <dir>", "Explicit workspace directory for steward outputs")
    .option(
      "--agent <id>",
      "Agent id whose workspace archive should be generated when --workspace is omitted",
    )
    .option("--apply", "Write archive rollups, archive artifacts, and ledgers", false)
    .option("--json", "Output JSON", false)
    .action(async (opts) => {
      await runCommandWithRuntime(defaultRuntime, async () => {
        await stewardArchiveMemoryCommand(
          {
            workspace: opts.workspace as string | undefined,
            agent: opts.agent as string | undefined,
            apply: Boolean(opts.apply),
            json: Boolean(opts.json),
          },
          defaultRuntime,
        );
      });
    });

  steward
    .command("rebuild-graph")
    .description("Rebuild the materialized ontology graph from narrative and structured memory")
    .option("--workspace <dir>", "Explicit workspace directory for steward outputs")
    .option(
      "--agent <id>",
      "Agent id whose workspace graph should be rebuilt when --workspace is omitted",
    )
    .option(
      "--apply",
      "Write materialized ontology graph, snapshots, artifacts, and ledgers",
      false,
    )
    .option("--json", "Output JSON", false)
    .action(async (opts) => {
      await runCommandWithRuntime(defaultRuntime, async () => {
        await stewardRebuildGraphCommand(
          {
            workspace: opts.workspace as string | undefined,
            agent: opts.agent as string | undefined,
            apply: Boolean(opts.apply),
            json: Boolean(opts.json),
          },
          defaultRuntime,
        );
      });
    });

  steward
    .command("digest")
    .description("Generate a daily digest artifact from unified memory planes")
    .option("--workspace <dir>", "Explicit workspace directory for steward outputs")
    .option(
      "--agent <id>",
      "Agent id whose workspace digest should be generated when --workspace is omitted",
    )
    .option("--apply", "Write digest artifacts and digest ledgers", false)
    .option("--json", "Output JSON", false)
    .action(async (opts) => {
      await runCommandWithRuntime(defaultRuntime, async () => {
        await stewardDigestCommand(
          {
            workspace: opts.workspace as string | undefined,
            agent: opts.agent as string | undefined,
            apply: Boolean(opts.apply),
            json: Boolean(opts.json),
          },
          defaultRuntime,
        );
      });
    });

  steward
    .command("morning-brief")
    .description("Generate a morning brief artifact from digest, action, and project memory")
    .option("--workspace <dir>", "Explicit workspace directory for steward outputs")
    .option(
      "--agent <id>",
      "Agent id whose workspace morning brief should be generated when --workspace is omitted",
    )
    .option("--apply", "Write morning brief artifacts and ledgers", false)
    .option("--json", "Output JSON", false)
    .action(async (opts) => {
      await runCommandWithRuntime(defaultRuntime, async () => {
        await stewardMorningBriefCommand(
          {
            workspace: opts.workspace as string | undefined,
            agent: opts.agent as string | undefined,
            apply: Boolean(opts.apply),
            json: Boolean(opts.json),
          },
          defaultRuntime,
        );
      });
    });

  steward
    .command("freshness")
    .description("Generate a freshness heartbeat for memory planes, jobs, and projects")
    .option("--workspace <dir>", "Explicit workspace directory for steward outputs")
    .option(
      "--agent <id>",
      "Agent id whose workspace freshness should be checked when --workspace is omitted",
    )
    .option("--apply", "Write freshness artifacts and freshness ledgers", false)
    .option("--json", "Output JSON", false)
    .action(async (opts) => {
      await runCommandWithRuntime(defaultRuntime, async () => {
        await stewardFreshnessCommand(
          {
            workspace: opts.workspace as string | undefined,
            agent: opts.agent as string | undefined,
            apply: Boolean(opts.apply),
            json: Boolean(opts.json),
          },
          defaultRuntime,
        );
      });
    });

  steward
    .command("night-roi")
    .description("Summarize automation ROI from safe-ops memory ledgers")
    .option("--workspace <dir>", "Explicit workspace directory for steward outputs")
    .option(
      "--agent <id>",
      "Agent id whose workspace ROI should be evaluated when --workspace is omitted",
    )
    .option("--lookback-days <count>", "How many recent days of safe-ops ledgers to inspect", "14")
    .option("--apply", "Write night ROI artifacts and ledger entries", false)
    .option("--json", "Output JSON", false)
    .action(async (opts) => {
      await runCommandWithRuntime(defaultRuntime, async () => {
        await stewardNightRoiCommand(
          {
            workspace: opts.workspace as string | undefined,
            agent: opts.agent as string | undefined,
            lookbackDays: opts.lookbackDays as string | undefined,
            apply: Boolean(opts.apply),
            json: Boolean(opts.json),
          },
          defaultRuntime,
        );
      });
    });

  steward
    .command("incubate-skills")
    .description("Cluster repeated staged skill candidates into incubator notes")
    .option("--workspace <dir>", "Explicit workspace directory for steward outputs")
    .option(
      "--agent <id>",
      "Agent id whose workspace should be incubated when --workspace is omitted",
    )
    .option("--limit <count>", "How many staged skill candidates to inspect", "50")
    .option("--apply", "Write incubator notes and steward ledger", false)
    .option("--json", "Output JSON", false)
    .action(async (opts) => {
      await runCommandWithRuntime(defaultRuntime, async () => {
        await stewardIncubateSkillsCommand(
          {
            workspace: opts.workspace as string | undefined,
            agent: opts.agent as string | undefined,
            limit: opts.limit as string | undefined,
            apply: Boolean(opts.apply),
            json: Boolean(opts.json),
          },
          defaultRuntime,
        );
      });
    });

  steward
    .command("promote-skills")
    .description("Promote ready incubator notes into workspace skills")
    .option("--workspace <dir>", "Explicit workspace directory for steward outputs")
    .option(
      "--agent <id>",
      "Agent id whose workspace should be promoted when --workspace is omitted",
    )
    .option("--limit <count>", "How many incubator notes to inspect", "50")
    .option("--min-candidates <count>", "Minimum clustered candidates required for promotion", "2")
    .option("--apply", "Write promoted skills and steward ledger", false)
    .option("--json", "Output JSON", false)
    .action(async (opts) => {
      await runCommandWithRuntime(defaultRuntime, async () => {
        await stewardPromoteSkillsCommand(
          {
            workspace: opts.workspace as string | undefined,
            agent: opts.agent as string | undefined,
            limit: opts.limit as string | undefined,
            minCandidates: opts.minCandidates as string | undefined,
            apply: Boolean(opts.apply),
            json: Boolean(opts.json),
          },
          defaultRuntime,
        );
      });
    });

  steward
    .command("cycle")
    .description("Run the full steward automation pipeline in sequence")
    .option("--store <path>", "Path to session store (default: resolved from config)")
    .option("--workspace <dir>", "Explicit workspace directory for steward outputs")
    .option("--agent <id>", "Agent id to inspect (default: configured default agent)")
    .option("--all-agents", "Aggregate sessions across all configured agents", false)
    .option("--active <minutes>", "Only inspect sessions updated within the past N minutes")
    .option("--recent <count>", "How many recent sessions to inspect", "5")
    .option("--curate-limit <count>", "How many staged memory candidates to inspect", "20")
    .option(
      "--evaluate-lookback-days <count>",
      "How many recent days of memory recall/promotion ledgers to evaluate",
      "14",
    )
    .option("--incubate-limit <count>", "How many staged skill candidates to inspect", "50")
    .option("--promote-limit <count>", "How many incubator notes to inspect", "50")
    .option("--min-candidates <count>", "Minimum clustered candidates required for promotion", "2")
    .option("--apply", "Write the full steward pipeline to disk", false)
    .option("--json", "Output JSON", false)
    .action(async (opts) => {
      await runCommandWithRuntime(defaultRuntime, async () => {
        await stewardCycleCommand(
          {
            store: opts.store as string | undefined,
            workspace: opts.workspace as string | undefined,
            agent: opts.agent as string | undefined,
            allAgents: Boolean(opts.allAgents),
            active: opts.active as string | undefined,
            recent: opts.recent as string | undefined,
            curateLimit: opts.curateLimit as string | undefined,
            evaluateLookbackDays: opts.evaluateLookbackDays as string | undefined,
            incubateLimit: opts.incubateLimit as string | undefined,
            promoteLimit: opts.promoteLimit as string | undefined,
            minCandidates: opts.minCandidates as string | undefined,
            apply: Boolean(opts.apply),
            json: Boolean(opts.json),
          },
          defaultRuntime,
        );
      });
    });
}
