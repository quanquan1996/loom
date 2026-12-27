#!/bin/sh
# The remote screen on a Mac, run by Loom.Nodes.Screen: `mac.sh check|install|ask`.
# Beside it, for install: loom-mac-screen.tgz. Answers in lines of key=value.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
app="$HOME/Applications/LoomMacScreen.app"
exe="$app/Contents/MacOS/loom-mac-screen"
agents="$HOME/Library/LaunchAgents"
me="gui/$(id -u)"

# This loom-node's config, of the profile it runs as.
work=${LOOM_WORK:-$HOME/.local/state/loom-node/work}
node=$(basename "$(dirname "$work")")
config="${work%/.local/state/*}/.config/$node/config.json"
allowed() { tr -d '\n' < "$config" | grep -Eq '"forward_ports": *\[([^]]*[^0-9])?5960([^0-9]|\])'; }

# What macOS has yet to allow it: asked of the app itself, opened as one.
missing() {
  out=$(mktemp)
  open -n -g -W "$app" --args --permissions "$out" "$@" 2>/dev/null || true
  echo "missing=$(tr '\n' ' ' < "$out")"
  rm -f "$out"
}

agent() { # LABEL PORT LOG [ARGUMENT]
  plist="$agents/$1.plist"
  cat > "$plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$1</string>
  <key>ProgramArguments</key><array><string>$exe</string>${4:+<string>$4</string>}</array>
  <key>Sockets</key><dict>
    <key>Listeners</key><dict>
      <key>SockNodeName</key><string>127.0.0.1</string>
      <key>SockServiceName</key><string>$2</string>
      <key>SockType</key><string>stream</string>
      <key>SockFamily</key><string>IPv4</string>
    </dict>
  </dict>
  <key>ProcessType</key><string>Interactive</string>
  <key>StandardErrorPath</key><string>$HOME/Library/Logs/$3.log</string>
</dict></plist>
PLIST
  # The one before may take a moment to be gone.
  for i in 1 2 3 4 5 6 7 8 9 10; do
    launchctl bootstrap "$me" "$plist" 2>/dev/null && return
    sleep 0.5
  done
  launchctl bootstrap "$me" "$plist"
}

case "$1" in
check)
  if [ "$(sw_vers -productVersion | cut -d. -f1)" -lt 14 ]; then echo "blocked=macos"; fi
  if [ -f "$exe" ]; then
    hash=$(shasum -a 256 "$exe" | cut -d' ' -f1)
    echo "hash=$hash"
    # One from before `--permissions` would not know the question.
    if [ "$hash" = "${2:-}" ]; then missing; fi
  fi
  if allowed; then echo "port=yes"; fi
  ;;
install)
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  tar xzf "$here/loom-mac-screen.tgz" -C "$tmp"
  codesign --verify --strict "$tmp/LoomMacScreen.app"
  mkdir -p "$HOME/Applications" "$agents" "$HOME/Library/Logs"
  for l in cloud.loom.mac-screen cloud.loom.mac-phone; do launchctl bootout "$me/$l" 2>/dev/null || true; done
  rm -rf "$app"
  ditto "$tmp/LoomMacScreen.app" "$app"
  xattr -cr "$app" 2>/dev/null || true
  agent cloud.loom.mac-screen 5960 loom-mac-screen
  agent cloud.loom.mac-phone 5961 loom-mac-phone --phone
  rm -f "$here/loom-mac-screen.tgz"
  ;;
ask)
  missing ask
  ;;
esac
if [ "$1" = install ] && ! allowed; then
  umask 077
  tr -d '\n' < "$config" | sed -E -e 's/"forward_ports": *null/"forward_ports": [5900]/' \
    -e '/"forward_ports"/!s/^\{/{"forward_ports": [5900],/' \
    -e 's/"forward_ports": *\[/&5960, /' -e 's/("forward_ports": *\[5960), *\]/\1]/' > "$config.new"
  mv "$config.new" "$config"
  echo "changed=yes"
fi
