exec 3<&0
IFS= read -r VOXL_PASSWORD <&3 || exit 1
export VOXL_PASSWORD
PATH="$HOME/.cargo/bin:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
bin=${REFLEX_VOXL:-$(command -v voxl 2>/dev/null || true)}
[ -n "$bin" ] || { echo "VOXL_ERR:not_installed" >&2; exit 127; }
os=$(uname -s 2>/dev/null || echo "")
if [ "$os" = "Darwin" ] && [ -x /usr/bin/caffeinate ]; then
  /usr/bin/caffeinate -u -t 15 </dev/null >/dev/null 2>&1 3<&- &
fi
if [ "$os" = "Linux" ]; then
  if [ -z "${DISPLAY:-}" ]; then
    for xs in /tmp/.X11-unix/X*; do
      [ -S "$xs" ] || continue
      DISPLAY=":${xs##*/X}"
      export DISPLAY
      break
    done
  fi
  if command -v xrandr >/dev/null 2>&1; then
    cur=$(xrandr 2>/dev/null | sed -n "s/.*current \([0-9]*\) x \([0-9]*\).*/\1 \2/p" | head -n 1)
    cw=${cur%% *}; ch=${cur##* }
    if [ -n "$cw" ] && [ -n "$ch" ] && [ $(( (cw % 2) + (ch % 2) )) -ne 0 ]; then
      xrandr -s 1280x800 2>/dev/null || xrandr -s 1920x1080 2>/dev/null || true
    fi
  fi
fi
port=$1; title=$2; ro=$3; shift 3
if [ "$ro" = "1" ]; then
  "$bin" --addr=127.0.0.1 --port="$port" --allowed-hosts=127.0.0.1,localhost --title="$title" --read-only "$@" </dev/null 3<&- &
elif [ "$os" = "Linux" ]; then

micdir=
module=
cleanup_mic() {
  if [ -n "$module" ]; then pactl unload-module "$module" >/dev/null 2>&1 || :; fi
  if [ -n "$micdir" ]; then
    [ ! -p "$micdir/audio" ] || unlink "$micdir/audio"
    rmdir "$micdir" 2>/dev/null || :
  fi
}
trap cleanup_mic EXIT
if pactl info >/dev/null 2>&1 && micdir=$(mktemp -d /tmp/reflex-mic.XXXXXXXX); then
  module=$(pactl load-module module-pipe-source source_name=reflex_mic_$$ source_properties=device.description=Reflex_Microphone file="$micdir/audio" format=s16le rate=48000 channels=1 2>/dev/null)
  case "$module" in
    ''|*[!0-9]*) module= ;;
    *) set -- "$@" --microphone-enabled "--microphone-fifo=$micdir/audio" ;;
  esac
fi

  "$bin" --addr=127.0.0.1 --port="$port" --allowed-hosts=127.0.0.1,localhost --title="$title" --enable-resize "$@" </dev/null 3<&- &
else

# The helper owns a temporary display or app-only mirror for the lifetime of this launcher.
# Keep the Voxl password and watchdog private to this wrapper and its child.
viewer_owned=
viewer_id=
viewer_pid=
viewer_dir=
stop_temporary_viewer() {
  if [ -n "$viewer_pid" ]; then
    kill "$viewer_pid" 2>/dev/null || :
    wait "$viewer_pid" 2>/dev/null || :
    viewer_pid=
  fi
  if [ -n "$viewer_dir" ]; then
    unlink "$viewer_dir/id" 2>/dev/null || :
    rmdir "$viewer_dir" 2>/dev/null || :
    viewer_dir=
  fi
}
start_temporary_viewer() {
  helper=${REFLEX_VIEWER_HELPER:-/Applications/Reflex.app/Contents/Resources/reflex-viewer}
  [ -x "$helper" ] || return 1
  viewer_dir=$(mktemp -d /tmp/reflex-viewer.XXXXXXXX) || return 1
  : >"$viewer_dir/id" || return 1
  (unset VOXL_PASSWORD; exec "$helper" "$1" "$$" "${viewer_id:-0}" "$viewer_fps") </dev/null 3<&- >"$viewer_dir/id" &
  viewer_pid=$!
  count=0
  while [ "$count" -lt 40 ] && kill -0 "$viewer_pid" 2>/dev/null; do
    if IFS= read -r source < "$viewer_dir/id"; then
      case "$source" in ''|0|*[!0-9]*) break ;; esac
      [ -z "$viewer_id" ] || [ "$source" = "$viewer_id" ] || break
      # A numeric ID can also be a Voxl monitor index. Leave implicit main selection alone.
      [ "$1" = --hidpi ] || viewer_id=$source
      echo "REFLEX_VIEWER:temporary" >&2
      return 0
    fi
    sleep 0.1
    count=$((count + 1))
  done
  stop_temporary_viewer
  return 1
}
viewer_cli() (
  unset VOXL_PASSWORD
  exec "$bd" "$@" </dev/null 3<&-
)
release_viewer() {
  stop_temporary_viewer
  if [ -n "$viewer_owned" ]; then
    viewer_cli set -objectType=virtualScreen "-tagID=$viewer_tag" -connected=off >/dev/null || :
    viewer_owned=
  fi
}
start_viewer() {
  bd=/Applications/BetterDisplay.app/Contents/MacOS/BetterDisplay
  [ -x "$bd" ] || return 1
  # A cold launch needs time to register the CLI listener.
  if ! /usr/bin/pgrep -x -u "$(id -u)" BetterDisplay >/dev/null; then
    (unset VOXL_PASSWORD; /usr/bin/open -g /Applications/BetterDisplay.app </dev/null 3<&-) || return 1
    sleep 6
  fi
  state=$(viewer_cli get -objectType=virtualScreen "-tagID=$viewer_tag" -connected) || return 1
  case "$state" in
    off)
      viewer_owned=1
      viewer_cli set -objectType=virtualScreen "-tagID=$viewer_tag" -connected=on >/dev/null || return 1
      ;;
    on) ;;
    *) return 1 ;;
  esac
  # WindowServer publishes the ID and the available modes asynchronously.
  # Only the app-scoped helper may change the mode or density.
  for delay in 0.25 0.5 1 1 1; do
    sleep "$delay"
    viewer_id=$(viewer_cli get -objectType=virtualScreen "-tagID=$viewer_tag" -identifier=displayID 2>/dev/null) || continue
    case "$viewer_id" in ''|0|*[!0-9]*) continue ;; esac
    return 0
  done
  return 1
}
matched=0
viewer_fps=60
for arg in "$@"; do
  case "$arg" in
    --enable-resize) matched=1 ;;
    --framerate=*) viewer_fps=${arg#--framerate=} ;;
    --display|--display=*) matched=0; break ;;
  esac
done
if [ "$os" = Darwin ] && [ "$matched" = 1 ]; then
  trap release_viewer EXIT
  trap 'exit 1' INT TERM HUP
  require_viewer=
  viewer_tag=$(/usr/bin/defaults read dev.reflex.app viewerScreenTag 2>/dev/null || :)
  case "$viewer_tag" in
    ''|0|*[!0-9]*) ;;
    *)
      require_viewer=1
      if ! start_viewer; then
        # A stale BetterDisplay tag can use a fresh, temporary source.
        # Detach any partially connected display before testing eligibility.
        release_viewer
        viewer_id=
      fi
      ;;
  esac
  # Reuse a connected display without changing its existing arrangement.
  # Only a fresh display may become a temporary mirror source.
  if [ -z "$viewer_id" ] || [ -n "$viewer_owned" ]; then
    pref=$(/usr/bin/defaults read dev.reflex.app viewerMirror 2>/dev/null || :)
    [ "$pref" = 0 ] || start_temporary_viewer --hold || :
  fi
  if [ -n "$require_viewer" ] && [ -z "$viewer_id" ]; then
    echo "VOXL_ERR:viewer_display" >&2
    exit 1
  fi
  # For an existing main or selected display, prefer real 2× modes without
  # changing display arrangements or writing persistent BetterDisplay settings.
  [ -n "$viewer_pid" ] || start_temporary_viewer --hidpi || :
  [ -z "$viewer_id" ] || set -- "$@" "--display=$viewer_id"
fi

# Preserve the selected monitor's eligible mode list even with a quiet parent logger.
export RUST_LOG="${RUST_LOG:-info},voxl::mac::screen=info"
probe=/Library/Audio/Plug-Ins/HAL/ReflexMicrophone.driver/Contents/Helpers/ready
if [ -x "$probe" ] && "$probe" </dev/null; then
  set -- "$@" "--microphone-device=Reflex Microphone"
fi

  "$bin" --addr=127.0.0.1 --port="$port" --allowed-hosts=127.0.0.1,localhost --title="$title" --microphone-enabled "$@" </dev/null 3<&- &
fi
vpid=$!
trap 'kill "$vpid" 2>/dev/null; wait "$vpid" 2>/dev/null' INT TERM HUP
(cat <&3 >/dev/null 2>&1; kill "$vpid" 2>/dev/null) &
wpid=$!
exec 3<&-
wait "$vpid"
rc=$?
kill "$wpid" 2>/dev/null || true
exit "$rc"
