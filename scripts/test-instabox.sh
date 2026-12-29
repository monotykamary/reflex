#!/bin/sh
# instabox boxes as Reflex machines: the real script against stand-ins for
# instabox, hc and sleep; no box, herdr-core or profile is touched.
#   1. machine new --provider instabox: the size asked for, 15m idle pause
#      (with free-plan spec_not_allowed fallback), reached over `instabox ssh ID --`.
#   2. machine lapse: kept while its time runs, pauses after (even if legacy
#      ~/.reflex/held files exist); lanes default to 10m; boat sandboxes untouched.
#   3. machine state: instabox's words as boat's (paused, a lost host).
#   4. machine resume: paused resumed, stopped started, lost restarted (fresh 15m/10m ttl).
#   5. machine pause and off: suspended or stopped now.
#   6. manually added instabox boxes (`instabox ssh workbench`): managed for
#      extend, lapse, state, pause, resume, busy; refused by `machine rm`.
#   7. BUSY_PROBE: idle agy/opencode/amp in herdr-core terminals do not
#      count as background work; genuine background commands still do.
set -eu
HERE=$(cd "$(dirname "$0")" && pwd -P)
python3 "$HERE/test-machine-sessions.py"
W=$(mktemp -d "${TMPDIR:-/tmp}/reflex-ib.XXXXXX")
W=$(cd "$W" && pwd -P) # reflex.sh resolves the physical path, including macOS /var symlinks.
trap 'rm -rf "$W"' EXIT
mkdir -p "$W/bin" "$W/data/boat/machines" "$W/box" "$W/wb" "$W/lane"
echo running > "$W/state"
echo running > "$W/wb_state"
echo running > "$W/lane_state"

cat > "$W/bin/sleep" <<'EOF'
#!/bin/sh
exit 0
EOF
cat > "$W/bin/instabox" <<'EOF'
#!/bin/sh
echo "$*" >> "$W/calls"
case $1 in
  create)
    if [ "${FREE_PLAN:-0}" = 1 ] && printf '%s\n' "$*" | grep -q -- '--auto-suspend'; then
      echo '{"error":{"code":"spec_not_allowed","message":"free boxes keep 30m"}}'
      exit 5
    fi
    echo '{"id":"m_abcdefghijklmnop","name":"box-1234","state":"running"}' ;;
  get)
    f="$W/state"
    [ "$2" = workbench ] && f="$W/wb_state"
    [ "$2" = m_lane1234567890 ] && f="$W/lane_state"
    st=$(cat "$f"); un=false
    [ "$st" = lost ] && { st=running; un=true; }
    printf '{"id":"%s","state":"%s","runtime":{"hostUnreachable":%s}}\n' "$2" "$st" "$un" ;;
  suspend)
    f="$W/state"
    [ "$2" = workbench ] && f="$W/wb_state"
    [ "$2" = m_lane1234567890 ] && f="$W/lane_state"
    echo suspended > "$f" ;;
  stop)
    f="$W/state"
    [ "$2" = workbench ] && f="$W/wb_state"
    echo stopped > "$f" ;;
  resume|start|restart)
    f="$W/state"
    [ "$2" = workbench ] && f="$W/wb_state"
    [ "$2" = m_lane1234567890 ] && f="$W/lane_state"
    echo running > "$f" ;;
  rm) : ;;
esac
EOF
cat > "$W/bin/hc" <<'EOF'
#!/bin/sh
# Three machines: Reflex-made box, manually added workbench (by name), and a lane.
case "$1 $2" in
  "machine add") echo "machine add $*" >> "$W/calls"; echo '{}' ;;
  "machine ls")
    st=$(cat "$W/state"); case $st in running) s=connected ;; *) s=unreachable ;; esac
    wb=$(cat "$W/wb_state"); case $wb in running) ws=connected ;; *) ws=unreachable ;; esac
    ln=$(cat "$W/lane_state"); case $ln in running) ls_=connected ;; *) ls_=unreachable ;; esac
    printf '{"machines":[{"name":"instabox-abcdefgh","state":"%s","target":"instabox ssh m_abcdefghijklmnop --","temporary":true},{"name":"workbench","state":"%s","target":"instabox ssh workbench","temporary":false},{"name":"lane-demo","state":"%s","target":"instabox ssh m_lane1234567890 --","temporary":true}]}\n' "$s" "$ws" "$ls_" ;;
  "machine rm") : ;;
  exec*)
    target=""
    while [ $# -gt 0 ] && [ "$1" != -- ]; do
      [ "$1" = --on ] && target=$2
      shift
    done
    shift
    h="$W/box"
    [ "$target" = workbench ] && h="$W/wb"
    [ "$target" = lane-demo ] && h="$W/lane"
    HOME="$h" "$@" ;;
  *) exit 1 ;;
esac
EOF
chmod +x "$W/bin/"*

export REFLEX_HELPER=${REFLEX_HELPER:-"$HERE/../build/reflex-helper"}
rx() { HOME="$W/mac" W="$W" REFLEX_DATA="$W/data" PATH="$W/bin:$PATH" sh "$HERE/reflex.sh" "$@" 2>>"$W/err"; }
fail=0
check() { if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1"; printf '  want: %s\n  got:  %s\n' "$2" "$3"; fail=1; fi; }
now=$(date +%s)

# 1. A new box (15m default idle window).
name=$(rx machine new --provider instabox --type 8x16) || { cat "$W/err"; exit 1; }
check "named after its id" instabox-abcdefgh "$name"
check "the size asked for, 15m idle pause on" \
  "create --json --auto-suspend 15m --meta reflex=1 --vcpus 8 --mem-mib 16384 --name reflex-" "$(grep '^create' "$W/calls" | sed 's/reflex-[0-9a-f]*$/reflex-/')"
check "reached over instabox ssh" 1 "$(grep -c 'machine add --via sh -c .*reflex-stream.* instabox ssh m_abcdefghijklmnop -- --name instabox-abcdefgh --temp' "$W/calls")"
check "its record" m_abcdefghijklmnop "$(sed -n 1p "$W/data/boat/machines/instabox-abcdefgh")"
u=$(cat "$W/box/.reflex/until"); left=$((u - $(date +%s)))
check "15m time on a regular box" yes "$([ $left -ge 890 ] && [ $left -le 910 ] && echo yes || echo "no ($left)")"

# 1b. Free-plan spec_not_allowed fallback omits --auto-suspend and still succeeds.
: > "$W/calls"
name_free=$(REFLEX_STREAM=raw FREE_PLAN=1 rx machine new --provider instabox) || { cat "$W/err"; exit 1; }
check "raw opt-out uses the direct provider" 1 "$(grep -c 'machine add --via instabox ssh m_abcdefghijklmnop -- --name instabox-abcdefgh --temp' "$W/calls")"
check "free plan fallback creates box" instabox-abcdefgh "$name_free"
check "free plan fallback retried without --auto-suspend" 1 "$(grep -c '^create --json --meta reflex=1 --name reflex-' "$W/calls")"

# 2. Its time (no open-window hold pinning instabox; lanes default to 10m).
check "kept while its time runs" kept "$(rx machine lapse instabox-abcdefgh | cut -d' ' -f1)"
echo $((now - 10)) > "$W/box/.reflex/until"
mkdir -p "$W/box/.reflex/held"; echo t3 > "$W/box/.reflex/held/air"
: > "$W/calls"
check "past its time, even with legacy held file: paused" paused "$(rx machine lapse instabox-abcdefgh)"
check "paused by instabox" "suspend m_abcdefghijklmnop" "$(cat "$W/calls")"
check "legacy held dir cleared" no "$([ -d "$W/box/.reflex/held" ] && echo yes || echo no)"
echo bx_test > "$W/data/boat/machines/boat-test"
check "a boat sandbox: never" kept "$(rx machine lapse boat-test)"

# 2b. Lanes get 10m default fallback when until is missing.
echo m_lane1234567890 > "$W/data/boat/machines/lane-demo"
rm -f "$W/lane/.reflex/until"
check "lane lapse initializes until" kept "$(rx machine lapse lane-demo)"
lu=$(cat "$W/lane/.reflex/until"); lleft=$((lu - $(date +%s)))
check "lane gets 10m ttl" yes "$([ $lleft -ge 590 ] && [ $lleft -le 610 ] && echo yes || echo "no ($lleft)")"

# 3. Its state, in boat's words.
check "paused is suspended" suspended "$(rx machine state instabox-abcdefgh)"
echo lost > "$W/state"
check "a host that stopped answering is error" error "$(rx machine state instabox-abcdefgh)"

# 4. Back up (fresh 15m ttl on regular box, 10m on lane).
for st in suspended:resume stopped:start lost:restart; do
  echo "${st%%:*}" > "$W/state"; : > "$W/calls"; rm -f "$W/box/.reflex/until"
  rx machine resume instabox-abcdefgh >/dev/null || { cat "$W/err"; fail=1; }
  check "${st%%:*}: instabox ${st#*:}" "${st#*:} m_abcdefghijklmnop" "$(grep -v '^get' "$W/calls")"
  ru=$(cat "$W/box/.reflex/until"); rleft=$((ru - $(date +%s)))
  check "${st%%:*}: 15m time again" yes "$([ $rleft -ge 890 ] && [ $rleft -le 910 ] && echo yes || echo "no ($rleft)")"
done
echo suspended > "$W/lane_state"; rm -f "$W/lane/.reflex/until"
rx machine resume lane-demo >/dev/null || { cat "$W/err"; fail=1; }
lru=$(cat "$W/lane/.reflex/until"); lrleft=$((lru - $(date +%s)))
check "lane resume gets 10m ttl" yes "$([ $lrleft -ge 590 ] && [ $lrleft -le 610 ] && echo yes || echo "no ($lrleft)")"

# 5. Paused or turned off now.
mkdir -p "$W/box/.reflex/held"; echo t1 > "$W/box/.reflex/held/other-mac"
echo running > "$W/state"; : > "$W/calls"
check "pause: paused" paused "$(rx machine pause instabox-abcdefgh)"
check "pause: instabox suspend" "suspend m_abcdefghijklmnop" "$(cat "$W/calls")"
check "pause: no Mac holds it any more" none "$(ls "$W/box/.reflex/held" | head -n 1 | grep . || echo none)"
echo running > "$W/state"; : > "$W/calls"
check "off: stopped" stopped "$(rx machine off instabox-abcdefgh)"
check "off: instabox stop" "stop m_abcdefghijklmnop" "$(cat "$W/calls")"
check "off, then its state" stopped "$(rx machine state instabox-abcdefgh)"

# 5b. The real native supervisor drives the same isolated CLI. No provider
# command before readiness, no duplicate command after a repeated acknowledgment.
echo running > "$W/state"; : > "$W/calls"
HOME="$W/mac" W="$W" REFLEX_DATA="$W/data" PATH="$W/bin:$PATH" python3 - <<'PYTHON'
import json, os, subprocess, signal
from pathlib import Path
signal.alarm(20)
m = "instabox-abcdefgh"
info = dict(name=m, gcp=False, owner=True, ownerAround=False, instabox=True, state="connected",
            panes=[], agents=[], resumeArgs=[])
log = Path(os.environ["W"]) / "calls"
with subprocess.Popen([os.environ["REFLEX_HELPER"], "supervise"],
                      stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as p:
    def send(kind, **kwargs):
        print(json.dumps(dict(kind=kind, name=m, **kwargs)), file=p.stdin, flush=True)
    def expect(kind):
        event = json.loads(p.stdout.readline())
        assert event["kind"] == kind, event
        return event
    expect("sample")
    send("pause", samples=[info])
    token = expect("pause")["token"]
    send("ready", token=token+1)
    send("wake")
    expect("sample")
    assert not log.read_text()
    send("ready", token=token)
    send("ready", token=token)
    assert expect("manual")["value"] == "suspended"
    send("resume", samples=[info])
    expect("resuming")
    expect("connected")
    expect("back")
    expect("finished")
    p.stdin.close()
    assert p.wait(timeout=3) == 0
    calls = log.read_text().splitlines()
    assert calls.count("suspend m_abcdefghijklmnop") == 1, calls
    assert calls.count("resume m_abcdefghijklmnop") == 1, calls
print("ok   supervisor pause barrier, resume, reconciliation and EOF")
PYTHON

# 6. Manually added instabox box (not in boat/machines, named target `workbench`).
check "manual box: not ours (rm refused)" refused "$(rx machine rm workbench >/dev/null 2>&1 && echo ok || echo refused)"
rx machine extend workbench 900 >/dev/null
wbu=$(cat "$W/wb/.reflex/until"); wbleft=$((wbu - $(date +%s)))
check "manual box: extend sets until" yes "$([ $wbleft -ge 890 ] && [ $wbleft -le 910 ] && echo yes || echo "no ($wbleft)")"
echo $((now - 10)) > "$W/wb/.reflex/until"
: > "$W/calls"
check "manual box: lapse suspends by box name" paused "$(rx machine lapse workbench)"
check "manual box: suspend workbench" "suspend workbench" "$(cat "$W/calls")"
check "manual box: state is suspended" suspended "$(rx machine state workbench)"
: > "$W/calls"
rx machine resume workbench >/dev/null || { cat "$W/err"; fail=1; }
check "manual box: resume workbench" "resume workbench" "$(grep -v '^get' "$W/calls")"

# Process classification fixtures now exercise the Rust busy probe in helpers.
# A clean template stays unpaired, even with a provisioner configured.
mkdir -p "$W/mac/.reflex/link" "$W/app"
cp "$HERE/reflex.sh" "$HERE/reflex-stream" "$W/app/"
cat > "$W/mac/.reflex/link/enroll" <<'KEY'
#!/bin/sh
echo "$1" >> "$W/enrolled"
echo tskey-auth-test-only
KEY
cat > "$W/bin/sudo" <<'SUDO'
#!/bin/sh
[ "$1" = -n ] && shift
exec "$@"
SUDO
cat > "$W/bin/systemctl" <<'UNIT'
#!/bin/sh
echo "$*" >> "$W/units"
UNIT
cat > "$W/bin/tailscale" <<'TS'
#!/bin/sh
case "$1" in
  ip) cat "$HOME/ip" ;;
  up) [ "$(cat)" = tskey-auth-test-only ] || exit 1
      echo "$*" >> "$W/units"
      echo 100.65.2.3 > "$HOME/ip" ;;
esac
TS
cat > "$W/app/reflex-link" <<'LINK'
#!/bin/sh
d="$HOME/.reflex/link"
mkdir -p "$d/allowed" "$d/routes"
case "$1" in
  init) echo fake-cert ;;
  pair) echo "$3" > "$d/routes/$2.json" ;;
  allow) echo "\"$3\"" > "$d/allowed/$2.json" ;;
  probe) [ -f "$d/routes/$2.json" ] || exit 1
         echo "$2" >> "$W/probes"
         exit "${PROBE_EXIT:-0}" ;;
esac
LINK
chmod +x "$W/mac/.reflex/link/enroll" "$W/app/reflex-link" "$W/bin/"*
gzip -c "$W/app/reflex-link" > "$W/app/reflex-link-linux-amd64.gz"
cp "$W/app/reflex-link-linux-amd64.gz" "$W/app/reflex-link-linux-arm64.gz"
HERE="$W/app"
echo running > "$W/state"
rx machine new --provider instabox --no-link >/dev/null
check "template does not enroll" no "$([ -e "$W/enrolled" ] && echo yes || echo no)"
rx machine new --provider instabox >/dev/null
route=instabox-m_abcdefghijklmnop
check "provision once" "$route" "$(cat "$W/enrolled")"
check "private listener" 1 "$(grep -c 'serve 100.65.2.3:47825' "$W/box/.config/systemd/user/reflex-link.service")"
check "provider alias pinned" 100.65.2.3:47825 "$(cat "$W/mac/.reflex/link/routes/$route.json")"
check "fresh machine verified" "$route" "$(cat "$W/probes")"
rx machine link instabox-abcdefgh || { cat "$W/err"; exit 1; }
rx machine resume instabox-abcdefgh >/dev/null
check "no re-enrollment" "$route" "$(cat "$W/enrolled")"
check "verified on resume" 3 "$(grep -c "$route" "$W/probes")"
check "no key in logs or service" no "$(grep -q tskey-auth-test-only "$W/units" "$W/err" "$W/calls" && echo yes || echo no)"
PROBE_EXIT=75 rx machine resume instabox-abcdefgh >/dev/null || fail=1
if PROBE_EXIT=1 rx machine resume instabox-abcdefgh >/dev/null; then echo "FAIL pin mismatch"; fail=1; fi
echo '{"inputs":[]}' > "$W/manifest"
if rx snapshot instabox-abcdefgh --manifest "$W/manifest"; then echo "FAIL snapshot"; fail=1; fi
check "refuse enrolled snapshots" 1 "$(grep -c 'free of credentials' "$W/err")"
# A bare private-network-looking address must not authorize a listener.
echo '192.168.0.1' > "$W/wb/ip"
if rx machine link workbench; then echo "FAIL non-tailnet listener"; fail=1; fi
check "reject non-tailnet listener" 1 "$(grep -c 'no private Tailscale' "$W/err")"
check "no new device for existing IP" "$route" "$(cat "$W/enrolled")"
check "wrapper uses the receiving Mac's path" 1 "$(rx machine stream-via 'boat ssh bx_test' | grep -c "$W/app/reflex-stream.*boat ssh bx_test")"
exit $fail
