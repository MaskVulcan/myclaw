# openclaw-weixin local backup

This directory stores repo-side snapshots of the installed
`@tencent-weixin/openclaw-weixin` extension whenever production fixes must be
kept outside the upstream npm package.

The latest snapshot is the source of truth for the Weixin extension currently
running from `~/.openclaw/extensions/openclaw-weixin`. If the live extension is
patched again, sync the changed files back into the newest snapshot, update its
`README.md`, and keep the maintenance doc in sync.

Current snapshots:

- `2026-04-09/`
- `2026-04-03/` (legacy pre-upgrade snapshot based on `2.1.1`)

Use the snapshot-local `README.md` and `apply.sh` to replay the merged package
onto a fresh official install.
