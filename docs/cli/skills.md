---
summary: "CLI reference for `openclaw skills` (search/install/update/list/info/check/validate)"
read_when:
  - You want to see which skills are available and ready to run
  - You want to search, install, or update skills from ClawHub
  - You want to debug missing binaries/env/config for skills
title: "skills"
---

# `openclaw skills`

Inspect local skills and install/update skills from ClawHub.

Related:

- Skills system: [Skills](/tools/skills)
- Skills config: [Skills config](/tools/skills-config)
- ClawHub installs: [ClawHub](/tools/clawhub)

## Commands

```bash
openclaw skills search "calendar"
openclaw skills install <slug>
openclaw skills install <slug> --version <version>
openclaw skills update <slug>
openclaw skills update --all
openclaw skills list
openclaw skills list --eligible
openclaw skills info <name>
openclaw skills check
openclaw skills validate
openclaw skills validate <name>
```

`search`/`install`/`update` use ClawHub directly and install into the active
workspace `skills/` directory. `list`/`info`/`check` still inspect the local
skills visible to the current workspace and config. `validate` audits
skill-side discovery metadata for catalog quality.

For capability-first skills, `list --json`, `info --json`, and `check --json`
also surface:

- `capabilities`
- `capabilitySummary`
- `disclosureMode`

Use that metadata to decide whether the next step should be
`openclaw capabilities describe/run` instead of reading a full `SKILL.md`
up front.

For skills that declare `metadata.openclaw.catalog`, `list --json` and
`info --json` now also include:

- `catalog.category`
- `catalog.tags`
- `catalog.interactionModes`
- `catalog.prerequisites`
- `catalog.examples`
- `catalog.security`
- `catalog.quality`

Use `openclaw skills validate` to check whether a skill has enough discovery
metadata to be searchable, self-describing, and safe to hand to other CLI or
agent-facing catalog surfaces.
