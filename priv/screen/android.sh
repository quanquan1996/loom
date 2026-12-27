#!/system/bin/sh
# The remote screen on a rooted Android device, run by Loom.Nodes.Screen:
# `android.sh check|install`. Beside it, for install: loom-android-screen and
# scrcpy-server.jar. Answers in lines of key=value.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
to=/data/adb/loom-node/screen
service=/data/adb/service.d/loom-screen.sh

# This loom-node's config, of the profile it runs as.
work=${LOOM_WORK:-$HOME/.local/state/loom-node/work}
node=$(basename "$(dirname "$work")")
config="${work%/.local/state/*}/.config/$node/config.json"
allowed() { tr -d '\n' < "$config" | grep -Eq '"forward_ports": *\[([^]]*[^0-9])?5960([^0-9]|\])'; }

case "$1" in
check)
  # Capturing the screen and putting in touches takes root, and a start at
  # boot takes the root manager's service.d.
  if [ "$(id -u)" != 0 ] || [ ! -d /data/adb/service.d ]; then echo "unsupported=yes"; exit 0; fi
  if [ -f "$to/loom-android-screen" ] && [ -f "$to/scrcpy-server.jar" ]; then
    echo "hash=$(sha256sum "$to/loom-android-screen" | cut -d' ' -f1)"
  fi
  if allowed; then echo "port=yes"; fi
  ;;
install)
  mkdir -p "$to"
  if [ -f "$to/supervisor.pid" ]; then kill "$(cat "$to/supervisor.pid")" 2>/dev/null || true; fi
  pkill -f "$to/loom-android-screen" 2>/dev/null || true
  chmod 755 "$here/loom-android-screen"
  mv -f "$here/loom-android-screen" "$here/scrcpy-server.jar" "$to/"
  cat > "$service" <<'SERVICE'
#!/system/bin/sh
# At boot: loom-android-screen (Loom's remote screen, on 127.0.0.1:5960), kept running.
D=/data/adb/loom-node/screen
PID=$D/supervisor.pid
if [ -f "$PID" ] && kill -0 "$(cat $PID)" 2>/dev/null; then exit 0; fi
(
  while [ "$(getprop sys.boot_completed)" != "1" ]; do sleep 2; done
  while true; do
    for f in $D/screen.log $D/scrcpy.log; do
      [ "$(stat -c %s $f 2>/dev/null || echo 0)" -gt 1048576 ] && tail -n 300 $f > $f.t && mv $f.t $f
    done
    $D/loom-android-screen >> $D/screen.log 2>&1
    sleep 3
  done
) </dev/null >/dev/null 2>&1 &
echo $! > "$PID"
SERVICE
  chmod 755 "$service"
  rm -f "$to/supervisor.pid"
  # Out of this command's own process group, which ends with it.
  setsid sh "$service" </dev/null >/dev/null 2>&1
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
