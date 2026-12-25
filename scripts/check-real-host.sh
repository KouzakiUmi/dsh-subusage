#!/usr/bin/env bash
# 真实 Host 组件回归：安装固定版本到独立临时目录，不执行安装脚本、不读本机账号。
set -euo pipefail
repo="$(cd "$(dirname "$0")/.." && pwd)"
core="${1:?usage: check-real-host.sh <core version>}"
case "$core" in
  0.2.0-rc.2) cordis=4.0.4 ;;
  0.2.2-rc.1) cordis=4.1.0 ;;
  0.3.0-rc.4|0.3.0-rc.5) cordis=4.2.1 ;;
  0.4.0-alpha.1) cordis=4.2.2-alpha.3 ;;
  *) echo "unsupported fixture version: $core" >&2; exit 2 ;;
esac
work="$(mktemp -d)"
trap 'rm -rf -- "$work"' EXIT
cd "$work"
printf '{"private":true,"type":"module"}\n' > package.json
npm install --ignore-scripts --no-audit --no-fund \
  "@deepseek-ai/cordis@$cordis" \
  "@deepseek-ai/dsh-typert-protocol@$core" \
  "@deepseek-ai/dsh-tools@$core" \
  "@deepseek-ai/dsh-credentials@$core" \
  "@deepseek-ai/dsh-launch-environment@$core" \
  "@deepseek-ai/dsh-api-gateway@$core" \
  "@deepseek-ai/dsh-typert-registry@$core"
run_fixture() {
  local target="$1"
  mkdir -p "$target"
  # A cold-cache check needs a separate settings/snapshot store even when
  # two mixed-dependency fixtures share the same module directory.
  local home
  home="$(mktemp -d "$target/home.XXXXXX")"
  cp -r "$repo/lib" "$target/"
  cp "$repo/tests/real-host.mjs" "$work/"
  local entry="./lib/index.js"
  if [[ "$target" != "$work" ]]; then entry="./mixed/lib/index.js"; fi
  (cd "$work"; env -i PATH="$PATH" HOME="$home" DSH_HOME="$home/.dsh" node real-host.mjs "$entry")
}
echo "=== Core $core / Cordis $cordis (clean) ==="
run_fixture "$work"
if [[ "$core" == 0.3.* || "$core" == 0.4.* ]]; then
  # 模拟 Profile 旧版 Typert 副本优先于宿主内置依赖，保留真实 Cordis 4.2。
  old="$work/mixed/node_modules/@deepseek-ai/dsh-typert-protocol"
  mkdir -p "$old"
  archive="$(npm pack @deepseek-ai/dsh-typert-protocol@0.2.2-rc.1 --ignore-scripts --silent)"
  tar -xzf "$archive" -C "$old" --strip-components=1
  echo "=== Core $core / Cordis $cordis (mixed 0.2.2-rc.1 Typert) ==="
  run_fixture "$work/mixed"
  # 另一种残留：插件同时解析到旧 Cordis Service，Host 仍由 4.2.1 创建。
  old_cordis="$work/mixed/node_modules/@deepseek-ai/cordis"
  mkdir -p "$old_cordis"
  archive="$(npm pack @deepseek-ai/cordis@4.1.0 --ignore-scripts --silent)"
  tar -xzf "$archive" -C "$old_cordis" --strip-components=1
  echo "=== Core $core (mixed 0.2.2-rc.1 Typert and Cordis 4.1.0) ==="
  run_fixture "$work/mixed"
fi
