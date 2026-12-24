#!/bin/bash
# Finder opens .command files with Terminal. Stay compatible with Apple's Bash 3.2.
set -eu
umask 077
base="$(cd -P -- "$(dirname "$0")" && pwd)"
cd "$HOME"
mode="${1:-install}"
case "$mode" in
  install)   verb="安装"; message="请先保存工作并退出 Codex。安装后，重新打开 Codex 即可从侧栏进入 Git。" ;;
  uninstall) verb="卸载"; message="将移除此安装包登记的 Git 插件和本地插件源。项目文件和其他插件会保留。" ;;
  *) exit 2 ;;
esac
printf '\n  OpenIDEA Git  ·  Mac %s程序\n\n  %s\n\n' "$verb" "$message"
if [ -x /usr/bin/osascript ]; then
  answer="$(/usr/bin/osascript - "$verb" "$message" <<'APPLESCRIPT'
on run argv
  set actionName to item 1 of argv
  try
    display dialog (item 2 of argv) with title "OpenIDEA Git" buttons {"取消", actionName} default button 2 cancel button 1
    return "yes"
  on error number -128
    return "no"
  end try
end run
APPLESCRIPT
  )"
  [ "$answer" = yes ] || exit 0
else
  read -r -p "输入 y 确认$verb [y/N] " answer
  case "$answer" in y|Y) ;; *) exit 0 ;; esac
fi

runtime="$HOME/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin"
for node in "$runtime/node" /Applications/Codex.app/Contents/Resources/node \
  "$HOME/Applications/Codex.app/Contents/Resources/node" "$(type -P node || true)" \
  /opt/homebrew/bin/node /usr/local/bin/node /opt/homebrew/opt/node@*/bin/node \
  /usr/local/opt/node@*/bin/node "$HOME"/.nvm/versions/node/*/bin/node \
  "$HOME/.volta/bin/node" "$HOME/.local/share/fnm/aliases/default/bin/node"; do
  [[ "$node" = /* && -x "$node" && -f "$node" ]] || continue
  if "$node" -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||a===22&&b>=13?0:1)' 2>/dev/null; then
    export PATH="${node%/*}:$PATH"
    "$node" "$base/.installer/install.mjs" "$mode"
    if [ -x /usr/bin/osascript ]; then
      /usr/bin/osascript -e 'display dialog "操作完成。请重新打开 Codex 使更改生效。" with title "OpenIDEA Git" buttons {"好"} default button 1'
    fi
    exit 0
  fi
done
echo '未找到 Node.js 22.13 或更高版本。请安装 Node.js LTS 后重试。' >&2
exit 1
