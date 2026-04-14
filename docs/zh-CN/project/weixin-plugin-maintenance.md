---
read_when:
  - 你要维护当前微信通道
  - 你怀疑微信定时任务失败和 token / contextToken 有关
  - 你准备升级或迁移本机安装的微信插件
summary: 微信外置插件维护手册
title: 微信插件维护
---

# 微信插件维护

## 维护事实

- 当前微信通道不是 `myclaw` 仓库内置代码直接实现的。
- 实际运行的是外置 npm 插件：
  - `@tencent-weixin/openclaw-weixin`
- 默认安装目录：
  - `~/.openclaw/extensions/openclaw-weixin`
- 当前线上已升级到：
  - `2.1.7`
- 当前仓库侧稳定快照：
  - `/root/gitsource/myclaw/patches/openclaw-weixin-backup/2026-04-09`
- 当前网关服务：
  - `openclaw-gateway.service`

## 运行态状态文件

- 账号索引：
  - `~/.openclaw/openclaw-weixin/accounts.json`
- bot token / account 资料：
  - `~/.openclaw/openclaw-weixin/accounts/<accountId>.json`
- 持久化会话上下文：
  - `~/.openclaw/openclaw-weixin/accounts/<accountId>.context-tokens.json`
- getUpdates 游标：
  - `~/.openclaw/openclaw-weixin/accounts/<accountId>.sync.json`
- 微信挂起提醒队列：
  - `~/.openclaw/openclaw-weixin/pending-reminders.json`
- 主日志：
  - `/tmp/openclaw/openclaw-YYYY-MM-DD.log`

## 故障判定

- `ret=-2`
  - 优先判定为“当前主动发送上下文无效”。
  - 常见诱因：
    - 用户很久没发消息，旧 `contextToken` 已不可用
    - 网关冷启动后内存还没恢复到磁盘里已有的 `contextToken`
  - 不要默认判定为 bot token 过期。
- `contextToken missing`
  - 先看磁盘文件里是否已经有对应用户的 token。
  - 如果盘上有、内存没恢复，优先检查插件恢复逻辑。
- `ret=-14` / `session expired`
  - 这才更接近 bot 会话失效。
  - 目前官方插件和我们本地补丁都没有 bot token 自动刷新能力。
  - 这类情况一般还是要重新扫码登录。

## 当前本地补丁覆盖点

- `ret=-2` 不再被当成成功发送。
- 出站查找 `contextToken` 时会懒恢复磁盘状态，减少冷启动后的假性 `contextToken missing`。
- 发送失败日志会明确区分：
  - `missing-context`
  - `stale-context`
  - `session-expired`
- 微信定时提醒失败后会入挂起队列，等待下次入站后补发。
- 挂起提醒按 `accountId + to` 做隔离，并只保留最新失败项。
- heartbeat / 调度侧的失败日志会保留失败原因，避免只看到“挂起了”却不知道是哪种失败。
- 保留本地 DM history 配置扩展。

## 本次升级保留的上游变更

- 基线从 `2.1.1` 升到 `2.1.7`。
- 保留了上游新增的：
  - `channelConfigUpdatedAt`
  - QR `get_bot_qrcode` 路径不再沿用旧超时限制
  - `StreamingMarkdownFilter`
  - `monitorWeixinProvider` 的懒加载

## 无感升级路径

目标不是直接把线上目录手改成“又一版私货”，而是固定一条可重复路径：

1. 先安装或升级官方最新版插件。
2. 再把仓库里的稳定快照覆盖到插件目录。
3. 重启网关并跑最小验证。

标准命令：

```bash
openclaw plugins install "@tencent-weixin/openclaw-weixin"
openclaw channels login --channel openclaw-weixin

cd /root/gitsource/myclaw/patches/openclaw-weixin-backup/2026-04-09
./apply.sh
systemctl --user restart openclaw-gateway.service
```

如果插件目录不是默认路径：

```bash
cd /root/gitsource/myclaw/patches/openclaw-weixin-backup/2026-04-09
OPENCLAW_WEIXIN_EXT_DIR=/path/to/openclaw-weixin ./apply.sh
systemctl --user restart openclaw-gateway.service
```

## 最小验证

```bash
cd ~/.openclaw/extensions/openclaw-weixin
npm test -- --run src/messaging/inbound.test.ts src/messaging/pending-reminders.test.ts src/messaging/process-message.test.ts src/messaging/send.test.ts src/config/config-schema.test.ts
systemctl --user status openclaw-gateway.service --no-pager
rg -n "openclaw-weixin|ret=-2|ret=-14|contextToken missing|session expired|restoreContextTokens|flushPendingRemindersForRecipient" /tmp/openclaw/openclaw-$(date +%F).log -S
```

## 现实约束

- 当前没有发现官方 `@tencent-weixin/openclaw-weixin` 提供长期 bot token 自动刷新。
- 现在能做的“长期可用”增强主要是：
  - 别把 `ret=-2` 误判成 token 过期
  - 尽量恢复已有 `contextToken`
  - 主动消息失败后挂起，等下一次入站刷新上下文再补发
- 如果真的出现 `ret=-14` / `session expired`，还是得重新扫码。

## 维护动作要求

- 任何直接改动 `~/.openclaw/extensions/openclaw-weixin` 后，都要同步回仓库快照。
- 现在默认只维护最新快照：
  - `patches/openclaw-weixin-backup/2026-04-09/`
- 同步时至少更新：
  - `patches/openclaw-weixin-backup/2026-04-09/package/`
  - `patches/openclaw-weixin-backup/2026-04-09/README.md`
  - `patches/openclaw-weixin-backup/2026-04-09/apply.sh`
- 如果结论已经稳定，不只放在 `diagnostics/`，还要同步到本文件。
