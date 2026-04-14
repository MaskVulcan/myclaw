#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PACKAGE_DIR="$ROOT_DIR/package"
TARGET_DIR="${OPENCLAW_WEIXIN_EXT_DIR:-$HOME/.openclaw/extensions/openclaw-weixin}"

if [[ ! -d "$TARGET_DIR" ]]; then
  echo "target extension dir not found: $TARGET_DIR" >&2
  echo "install @tencent-weixin/openclaw-weixin first, then rerun this script." >&2
  exit 1
fi

if [[ ! -f "$PACKAGE_DIR/package.json" ]]; then
  echo "snapshot package dir is incomplete: $PACKAGE_DIR" >&2
  exit 1
fi

mkdir -p "$TARGET_DIR"

if command -v rsync >/dev/null 2>&1; then
  rsync -a "$PACKAGE_DIR"/ "$TARGET_DIR"/
else
  cp -a "$PACKAGE_DIR"/. "$TARGET_DIR"/
fi

SNAPSHOT_VERSION="$(
  node -e 'const fs = require("node:fs"); const pkg = JSON.parse(fs.readFileSync(process.argv[1], "utf8")); process.stdout.write(pkg.version);' \
    "$PACKAGE_DIR/package.json"
)"

echo "restored merged openclaw-weixin snapshot into: $TARGET_DIR"
echo "snapshot version: $SNAPSHOT_VERSION"
echo "next step: systemctl --user restart openclaw-gateway.service"
