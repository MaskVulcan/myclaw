# Upstream Sync Record

This file tracks which `openclaw/openclaw` upstream commits have already been
reviewed or integrated into `myclaw`, so future sync passes can start from a
known baseline instead of re-checking the same history.

## 2026-03-31

- Upstream remote: `upstream`
- Baseline checked on `upstream/main`: `f263d0c4f37417715dae10e9337375d538708886`
- Baseline subject: `fix(docs): remove broken Xfinity SSL troubleshooting links from FAQ (#56500)`
- At record time: `git rev-list --left-right --count main...upstream/main` = `11 0`
- Meaning: `myclaw/main` already contains all `upstream/main` commits through the
  baseline above; next sync only needs to review commits after that baseline, plus
  any new side-branch fixes not yet merged upstream.

### Extra Upstream Commits Already Integrated

These were pulled in from upstream side branches / not-yet-main commits and do
not need to be re-reviewed unless upstream reworks them materially.

| Upstream commit                            | Local commit | Summary                                                                 |
| ------------------------------------------ | ------------ | ----------------------------------------------------------------------- |
| `aff9a4986d368d6211f8d8e25b632b384a28cdb1` | `957637d4cf` | `fix(agents): fail over and sanitize Codex server_error payloads`       |
| `4aa8316c5c3e3c54330b84b24c9c787381b8d508` | `91e0045615` | `fix(agents): narrow Codex payload sanitization fallback`               |
| `f41d0ea6e70cd091c78f3c71d08f93f719d6c2c4` | `caf6dbb276` | `fix(acp): deliver final result text as fallback when no blocks routed` |
| `b26b46b6a148b00e381ced9f3d49d9114d09f3b7` | `33c8880097` | `fix: tighten ACP final fallback semantics (#53692)`                    |
| `6357282ae11c64b05185fd5d73bacc82ef48dc60` | `767fc3fc1a` | `fix(channels): pin outbound adapter registry`                          |

### Reviewed But Already Equivalent

These were checked during this sync pass, but the required behavior was already
present locally after conflict resolution, so they were not added as new commits.

- `a912fd8356bdbe6c5a1b58feb763183ab5b65a60`
  `fix(errors): omit request IDs from UI error copy`
- `5e7c26d3490950894bcfcb8f27389b1521d6a0bd`
  `fix(agents): preserve Codex overflow guidance`

### Deferred For Later Review

These were intentionally left out in this pass because they looked higher-risk
or less aligned with the current `myclaw` direction.

- `c3838ba15a49e64cf3f8bcfb90d7cdb9d8a6b9e9` trusted-proxy / local-direct auth hardening
- `e1c6604a25bd18484671b93a11f5ebc2066fecf9` trusted-proxy follow-up hardening

### Next Sync Starting Rule

1. Start from upstream main commits after
   `f263d0c4f37417715dae10e9337375d538708886`.
2. Skip the side-branch commits listed in `Extra Upstream Commits Already Integrated`.
3. Re-check the deferred items only if we decide to take the behavior change.

## 2026-04-02

- Review source: local sibling repo fetched as `openclaw-local/main`
- History note: upstream rewrote history after the 2026-03-31 record; the old
  baseline commit
  `f263d0c4f37417715dae10e9337375d538708886` now maps to rewritten commit
  `840b806c2f7b04f5b76410d75b81459a807809ec`
  with the same subject
  `fix(docs): remove broken Xfinity SSL troubleshooting links from FAQ (#56500)`.
- Reviewed head on `openclaw-local/main`:
  `a5cd9210536879cf94cde8dc2ea95aa446d019c2`
- Reviewed head subject: `revert: remove TinyFish bundled plugin`
- Review scope: subject-level scan of the full range
  `840b806c2f7b04f5b76410d75b81459a807809ec..a5cd9210536879cf94cde8dc2ea95aa446d019c2`,
  then selective integration of low-risk ACP / auto-reply / memory fixes that
  fit `myclaw`.

### Integrated In `sync/openclaw-20260402`

| Upstream commit                            | Local commit | Summary                                                                                     |
| ------------------------------------------ | ------------ | ------------------------------------------------------------------------------------------- |
| `17479ceb439aebe8c73de66698f07904d6720d89` | `65d39a072e` | `fix(auto-reply): suppress JSON-wrapped NO_REPLY payloads before channel delivery (#56612)` |
| `468185d1b507aa58fda7f6a871d58ce593faaa0e` | `729b2a1a82` | `fix(agents): handle unhandled stop reasons gracefully instead of crashing (#56639)`        |
| `c14b169a1b9be959c02702db15ea865d8f4caa85` | `a31ae200a7` | `fix(acp): repair stale bindings after runtime exits (#56476)`                              |
| `4e74e7e26cfdff5474533da5bba73252754ac7c2` | `84a45e3242` | `fix(memory): resolve slugified qmd search paths (#50313)`                                  |
| `19e52a1ba23eeeb619366384ff016720436364ca` | `24739e0e15` | `fix(memory/qmd): honor embedInterval independent of update interval`                       |
| `971ecabe80b632180edddb81f5652436de13ffed` | `9ff467a406` | `fix(memory): account for CJK characters in QMD memory chunking`                            |
| `a5147d4d88f1e2db82568efe9414a41e02cd429d` | `66b59370e4` | `fix: address bot review — surrogate-pair counting and CJK line splitting`                  |
| `3b95aa8804fb6dd99b0a2302a914ddf50271be0d` | `d6c079001b` | `fix: address second-round review — Latin backward compat and emoji consistency`            |
| `f8547fcae4c05147a6648ed4765dcd1a2026bc72` | `bc74cc95f8` | `fix: guard fine-split against breaking UTF-16 surrogate pairs`                             |
| `3ce48aff660a0dca487fb195132d53e6e0e404ed` | `53e3689d1b` | `Memory: add configurable FTS5 tokenizer for CJK text support (openclaw#56707)`             |

### Deferred This Round

- Broad feature trains not merged in this pass:
  xAI / `x_search` / `code_execution`, task-flow registry work, bundled-plugin
  architecture refactors, and large channel-specific trains (Matrix, LINE,
  Discord, Slack, QQ, gateway/security surface changes).
- These were reviewed at the subject level but left out because the change sets
  were broader, touched areas already customized in `myclaw`, or needed a
  dedicated pass rather than a stability sync.

### Next Sync Starting Rule

1. For new upstream review, start from commits after
   `a5cd9210536879cf94cde8dc2ea95aa446d019c2`.
2. Treat the ten upstream commits in `Integrated In sync/openclaw-20260402` as
   already landed locally.
3. Revisit the deferred broad trains only when we intentionally plan a larger
   upstream rebase / feature-sync pass.

## 2026-04-13

- Review source: local sibling repo `openclaw/main`
- Previous explicit review anchor:
  `06dea262c4fd82de0a3c58e77d5674ab8842bce2`
- Reviewed head on `openclaw/main`:
  `ed1744bcaacba502ad06e1bad5d24a09f5cbd2a4`
- Reviewed head subject:
  `test(heartbeat): cover isolated cron event consumption`
- Review scope: subject-level scan of
  `06dea262c4fd82de0a3c58e77d5674ab8842bce2..ed1744bcaacba502ad06e1bad5d24a09f5cbd2a4`,
  then manual ports of the overlapping security, auto-reply, cron, and gateway
  fixes that fit the current `myclaw` customization surface.
- Sync-state note:
  this is a selective refresh to the reviewed upstream head above, not a
  wholesale mirror of every upstream commit in the range.

### Integrated In This Pass

- `4938b2cc43ecc30edae3ed4f2e282ac027214ac7`
  `fix: Provider-supplied OAuth URLs inject Windows cmd.exe via openUrl (#64161)`
- `f3b636481f2a17208fc0ac1671813e549649a5d7`
  `fix(gateway): reject known-weak example auth credentials at startup (#64586)`
- `f1b693470085331155949be5dacd05e1201fdfda`
  `fix: prefer target entry for reply directives`
- `8f94032dc117f722eb25d0dcce63bd489b390de9`
  `fix: prefer target entry for inline abort cutoff`
- `1fb8a8cdff3d8307df21bd2803e898135fa2a9a4`
  `fix: prefer target entry for inline command dispatch`
- `2fe860b8035cea3a1bafdafe342d21816e63739f`
  `fix: prefer target entry for status wrapper`
- `ef5b257c30cdb0ad2ca920b40df1308dcea8ce65`
  `fix: prefer target entry for tools wrapper`
- `e5e95f30ea8a1a082fc643d7a7d78a906a5e1712`
  `fix: prefer target entry for compact counters`
- `f6f81960f3d9cd7857b33e53cc136f17af66844e`
  `fix: prefer target entry for fast status`
- `84fb20aa52105dc861378adfcd773b02a2c2c4bd`
  `fix: prefer target entry for inline status`
- `4360a59c6d3f705ae86aebf6fefa19d3de595b20`
  `fix: prefer target entry for usage footer`
- `50375ab31a98fb40401c96c48bb94654f2357281`
  `Fix cron sessionFile persistence for isolated runs (#65203)`
- `a1d484d87706eec24640dd3e59d6d78bfcbb2d4b`
  `fix(cron): preserve isolated agent workspace on reload (#65085)`
- `10cd000f608589c8ea85ee8771a767bb3dd3c46c`
  `gateway: always send idempotencyKey on plugin subagent run (#65354)`

### Deferred This Round

- The upstream plugin manifest / activation-planning train was reviewed but not
  merged into `myclaw` in this pass because it is broad, loader-heavy, and
  overlaps areas already customized locally:
  `79c3dbecd12833ffa35b31c77d1caf10e5e065d5`,
  `a9c7c2e1edf56dcdbc9c6b31c3410cbbaa6f1d60`,
  `12db6dfc8df6037d07d77748e70336445153ce72`,
  `b7b384679379871f9025f7d0c5e584124860789c`.
- Follow-up plugin fixes tied to the same runtime/loader reshaping were left for
  the same dedicated pass:
  `6a189eec0b1caa0a5e1930419b527f1d122472ec`,
  `8f156df4ac83380568da23c6e73dcad6ba8d19f4`,
  `a5689accc4a47f18865992008e18afbe546d308b`,
  `aff8a0c0e759cced832016158aeb99d7c2536882`,
  `5fde14b844019621a32ee1a43d7510b7931fc384`.
- The rest of the reviewed range was mainly docs, tests, platform-specific app
  work, or larger trains without a clear low-risk payoff for the current
  `myclaw` branch.

### Validation

- Passed:
  - `git diff --check -- <targeted sync files>`
  - `pnpm vitest run src/commands/onboard-helpers.test.ts src/gateway/startup-auth.test.ts src/auto-reply/reply/commands-info.tools.test.ts src/auto-reply/reply/get-reply-inline-actions.skip-when-config-empty.test.ts src/cron/isolated-agent/session.test.ts src/gateway/server-cron.test.ts src/gateway/server-plugins.test.ts`

### Next Sync Starting Rule

1. Start from upstream commits after
   `ed1744bcaacba502ad06e1bad5d24a09f5cbd2a4`.
2. Treat the fourteen upstream commits listed in `Integrated In This Pass` as
   already landed locally once this worktree is committed.
3. Revisit the deferred plugin manifest-loading train only as a dedicated
   plugin-runtime sync, not as a routine stability sweep.
