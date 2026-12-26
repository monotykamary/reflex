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

# A dedicated BetterDisplay screen is opt-in on the streaming Mac. Physical
# panels and existing virtual desktops are left in place. Keep the Voxl
# password and stdin watchdog private to this wrapper and its child.
viewer_owned=
viewer_cli() (
  unset VOXL_PASSWORD
  exec "$bd" "$@" </dev/null 3<&-
)
release_viewer() {
  if [ -n "$viewer_owned" ]; then
    viewer_cli set -objectType=virtualScreen "-tagID=$viewer_tag" -connected=off >/dev/null || :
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
      trap release_viewer EXIT
      viewer_cli set -objectType=virtualScreen "-tagID=$viewer_tag" -connected=on >/dev/null || return 1
      ;;
    on) ;;
    *) return 1 ;;
  esac
  # WindowServer publishes the ID and the available modes asynchronously.
  # Start at 1080p so Voxl's pixel budget admits narrow portrait modes.
  for delay in 0.25 0.5 1 1 1; do
    sleep "$delay"
    viewer_id=$(viewer_cli get -objectType=virtualScreen "-tagID=$viewer_tag" -identifier=displayID 2>/dev/null) || continue
    case "$viewer_id" in ''|0|*[!0-9]*) continue ;; esac
    [ -n "$viewer_owned" ] || return 0
    # BetterDisplay reports an already satisfied set as a failed command.
    mode=$(viewer_cli get -objectType=display "-displayID=$viewer_id" -resolution -hiDPI 2>/dev/null) || continue
    case "$mode" in 1920x1080,on|on,1920x1080) return 0 ;; esac
    viewer_cli set -objectType=display "-displayID=$viewer_id" -resolution=1920x1080 -hiDPI=on >/dev/null 2>&1 || :
  done
  return 1
}
for arg in "$@"; do
  [ "$arg" = --enable-resize ] || continue
  viewer_tag=$(/usr/bin/defaults read dev.reflex.app viewerScreenTag 2>/dev/null || :)
  case "$viewer_tag" in ''|0|*[!0-9]*) break ;; esac
  if ! start_viewer; then
    echo "VOXL_ERR:viewer_display" >&2
    exit 1
  fi
  set -- "$@" "--display=$viewer_id"
  break
done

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
