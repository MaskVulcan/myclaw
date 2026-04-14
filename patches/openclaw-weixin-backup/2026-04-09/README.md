# Weixin extension backup

This snapshot preserves the merged Weixin extension currently deployed on
`2026-04-09`.

Target extension root:

- Default: `~/.openclaw/extensions/openclaw-weixin`

Merged baseline:

- official npm package: `@tencent-weixin/openclaw-weixin`
- upstream version: `2.1.7`
- local runtime backup before deploy:
  - `~/.openclaw/extensions/openclaw-weixin.backup-20260409-130024`

Why this snapshot exists:

- keep upstream `2.1.7` changes without losing local Weixin reliability fixes
- keep `ret=-2` classified as failed proactive send, not silent success
- lazily restore persisted `contextToken` state before deciding that context is missing
- queue failed scheduled reminders and flush them after the next inbound message
- isolate pending reminders per `accountId + to` and keep only the newest failed item
- preserve local DM history config extensions

Important diagnosis rules:

- `ret=-2`
  - usually means proactive conversation context is invalid
  - do not diagnose this as bot token expiry by default
- `contextToken missing`
  - first inspect
    `~/.openclaw/openclaw-weixin/accounts/<accountId>.context-tokens.json`
  - if the token exists on disk but outbound still says missing, verify restore logic
- `ret=-14` or `session expired`
  - this is the stronger signal that the bot login really expired
  - current upstream still does not provide automatic bot token refresh; QR re-login is still required

Upstream `2.1.7` changes intentionally kept in this merged snapshot:

- `channelConfigUpdatedAt` support in config schema
- QR `get_bot_qrcode` path without the old client timeout limit
- `StreamingMarkdownFilter` on outbound / processed message text
- lazy import for `monitorWeixinProvider`

Snapshot layout:

- `package/`
  - full merged extension source, excluding `node_modules` and local coverage output
- `apply.sh`
  - overlays `package/` onto an official install

Replay after installing the official plugin:

```bash
openclaw plugins install "@tencent-weixin/openclaw-weixin"
openclaw channels login --channel openclaw-weixin

cd /root/gitsource/myclaw/patches/openclaw-weixin-backup/2026-04-09
./apply.sh
systemctl --user restart openclaw-gateway.service
```

Replay to a custom extension directory:

```bash
OPENCLAW_WEIXIN_EXT_DIR=/path/to/openclaw-weixin ./apply.sh
systemctl --user restart openclaw-gateway.service
```

Minimal validation after replay:

```bash
cd ~/.openclaw/extensions/openclaw-weixin
npm test -- --run src/messaging/inbound.test.ts src/messaging/pending-reminders.test.ts src/messaging/process-message.test.ts src/messaging/send.test.ts src/config/config-schema.test.ts
systemctl --user status openclaw-gateway.service --no-pager
rg -n "openclaw-weixin|ret=-2|ret=-14|contextToken missing|session expired|restoreContextTokens|flushPendingRemindersForRecipient" /tmp/openclaw/openclaw-$(date +%F).log -S
```

Operational note:

- This snapshot gives us a stable overlay path for "install latest official, then reapply our merged package".
- It does not solve long-term bot token expiry automatically. When Weixin invalidates the bot session and logs show `ret=-14` / `session expired`, we still need QR re-login.
