#!/bin/sh
# reflex: take a session to another machine. Reflex's move button and @boat
# use these steps; so does the reflex skill, which an agent follows to build
# your template the first time.
#
#   reflex amp install | run [ARGS...] | orb PROJECT PROMPT | follow THREAD PROMPT | import SPEC ID [--upload-to EMAIL]
#   reflex machine new [--provider boat|instabox] [--template | --from SNAPSHOT]
#                      [--type T] [--name N] [--no-link]   (instabox's T: VCPUSxGB, "8x16")
#   reflex machine link NAME       pair a connected sandbox over Tailscale
#   reflex machine rm NAME          reflex machine ls
#   reflex machine extend NAME SECONDS | state NAME | resume NAME
#   reflex machine lapse NAME       an instabox box past its time, no window
#                                   open on it anywhere: paused
#   reflex machine pause NAME       now: an instabox box paused (its programs
#                                   kept, only its disk costs); a boat sandbox
#                                   stopped (boat can't pause)
#   reflex machine off NAME         now: stopped (programs end, its disk stays)
#   reflex lane new NAME [--desktop] [--repo DIR] [--branch B] [--base REF] [--from M]
#                  [--size VxG]     a box of its own for one worktree: a fork of
#                                   M (a clean Instabox box with every
#                                   repo and build as they are), else a new box
#                                   with the repo; the worktree made there on B
#                                   (lane/NAME) from REF. Prints the machine
#                                   (lane-NAME) and the worktree's path.
#   reflex lane ls | fetch NAME [--into M] | rm NAME [--force]
#                                   lanes; NAME's branch back into the repo it
#                                   came from; removed only once its work is
#                                   back (fetched or pushed) and nothing is
#                                   left uncommitted, unless --force
#   (In a session on a box with no instabox login, lane asks the Reflex that
#   moved it, which makes the box with its own.)
#   reflex mesh sync                every machine here, in your other Macs' too
#                                   its sandbox's lifetime, state, restart
#   reflex where MACHINE PATH       the path there (~/x here is ~/x there,
#                                   /tmp/x is /tmp/x)
#   (MACHINE "." is this Mac; --from SRC reads from another machine, so a
#   move can go from anywhere to anywhere, through this Mac)
#   reflex sync MACHINE [DIR] [--include PATH]... [--from SRC]
#                                   the project's files (git's view: tracked
#                                   and untracked but not ignored, plus .git),
#                                   and any ignored PATH you name
#   reflex copy MACHINE PATH... [--from SRC]
#                                   files or folders as they are (Downloads,
#                                   notes, data): each to the same path there
#   reflex creds MACHINE [--claude] [--any]
#   reflex session MACHINE KIND SESSION CWD [--from SRC] [--profile NAME]
#                                   again: only what's new since the last time
#   reflex snapshot MACHINE --manifest FILE
#   reflex template [--provider P] [--json|--keep]
#                                   exit 0 current, 1 changed, 2 none
#                                   (--keep: what's here now is current)
#   reflex move self --to MACHINE [PATH...]
#                                   asks Reflex to move this session, and what
#                                   its work needs; you approve it in the app
#   reflex list PATH [--from SRC]   what's in a folder there
#   reflex run-at [--from SRC] [--cwd DIR] [--timeout S] -- COMMAND
#   reflex bring MACHINE PATH... [--from SRC]
#                                   repositories (sync) and anything else (copy)
#   reflex home fetch PATH... | home ls PATH | home machines
#   reflex home run [--cwd DIR] [--timeout S] COMMAND
#   reflex on NAME fetch|ls|run ...  the same, on another machine (home --on NAME)
#                                   from a session Reflex moved: ask the Reflex
#                                   that moved it, over herdr-core's line
#   reflex bus listen MACHINE | bus reply MACHINE ID   (Reflex's side)
#   reflex id                       this machine's Reflex id
#   reflex skill install [--on MACHINE]
#   reflex install                  link this script as ~/.local/bin/reflex
#   reflex post TITLE [OPTS...]     post a non-blocking update, decision, review, or blocker to the shared board
#   reflex feed [SUBCOMMAND...]     read your personalized For You feed (for agents and you), reply, or resolve
#   reflex run [--bg] [--on MACHINE] [--cwd DIR] [--name NAME] SPEC [ARG...]
#                                   run a profile here or start a child with feed updates
#   reflex gate log|deferred|state  inspect persisted permission decisions & deferred actions
#   reflex permissions [ARGS...]    shortcut for `reflex gate log` (works on remote boxes too)
#   reflex keys install             this Mac: reflex-keys (the login holder) and its service
#   reflex keys send MACHINE        reflex-keys there, to receive logins
#   reflex keys ARGS...             reflex-keys itself (seed SPEC, hold SPEC --on M, status)
#   reflex profile new|login|relogin|run|exec|ls|default|shell|adopt|rm ...
#                                   another account for one harness: claude[NAME],
#                                   codex[NAME], agy[NAME], pi[NAME], pi-fabric[NAME],
#                                   opencode, amp, grok (bare claude:
#                                   your own). Its own login and sessions, your
#                                   settings, skills and everything else shared
#     new SPEC                      made (login, run and exec make it too)
#     login SPEC [PROVIDER]         sign it in (pi / pi-fabric: which provider)
#     run SPEC [ARG...]             the harness in it;  exec SPEC COMMAND...
#     ls                            rm SPEC --yes (its sessions and login go)
#     default SPEC                  what a bare harness starts as on this machine
#                                   (claude[] again: your own)
#
# Machines are herdr-core's (`hc machine ls`); `machine new` makes an instabox
# box (or, --provider boat, a boat.dev sandbox) and adds it as a temporary one. Nothing here
# prints a secret.
set -eu

# (boat's installer, and Reflex giving a Mac your login, put it here.)
[ -d "$HOME/.ascii/bin" ] && case ":$PATH:" in *":$HOME/.ascii/bin:"*) ;; *) PATH="$PATH:$HOME/.ascii/bin" ;; esac
# (instabox's installer puts it here.)
[ -d "$HOME/.local/bin" ] && case ":$PATH:" in *":$HOME/.local/bin:"*) ;; *) PATH="$PATH:$HOME/.local/bin" ;; esac
export INSTABOX_NO_UPDATE_CHECK=1
DATA=${REFLEX_DATA:-"$HOME/Library/Application Support/Reflex"}
DIR="$DATA/boat"
TEMPLATE=${REFLEX_TEMPLATE:-reflex-template}
# The service new machines and the template are on: instabox (instabox.sh,
# ids m_..., the default) or boat (boat.dev, ids bx_...). A machine's own is
# its id's.
PROVIDER=${REFLEX_PROVIDER:-instabox}
# (Where this script really is: ~/.local/bin/reflex is a link to it.)
_self=$0
while [ -L "$_self" ]; do
  _l=$(readlink "$_self")
  case $_l in /*) _self=$_l ;; *) _self=$(dirname "$_self")/$_l ;; esac
done
HERE=$(cd "$(dirname "$_self")" && pwd -P)
case ${1:-} in
  cua) shift; exec python3 -I "$HERE/reflex-cua.py" "$@" ;;
  _cuaBus) exec python3 -I "$HERE/reflex-cua.py" _bus "$2" "$3" ;;
esac
if [ "${1:-}" = link ]; then
  shift
  exec "${REFLEX_LINK_BIN:-$HERE/reflex-link}" "$@"
fi
T=$(mktemp -d "${TMPDIR:-/tmp}/reflex.XXXXXX")
trap 'rm -rf "$T"' EXIT

die() { echo "reflex: $*" >&2; exit 1; }
say() { echo "$*" >&2; }
q() { printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"; }

# A JSON value at a key path, read with the perl every Mac has.
jget() {
  perl -MJSON::PP -0777 -e '
    my $v = eval { JSON::PP->new->decode(<STDIN>) } // exit 1;
    for my $k (@ARGV) { $v = ref $v eq "HASH" ? $v->{$k} : ref $v eq "ARRAY" ? $v->[$k] : undef; }
    exit 1 unless defined $v;
    print ref $v ? JSON::PP->new->canonical->encode($v) : $v;' "$@"
}

. "$HERE/reflex-provision.sh"

# Machines
# --------

record() { echo "$DIR/machines/$1"; }
provider_of_id() { case $1 in m_*) echo instabox ;; *) echo boat ;; esac; }
boat_id() { [ -f "$(record "$1")" ] && sed -n 1p "$(record "$1")"; }
ours() { [ -f "$(record "$1")" ]; }
# Default idle window (seconds) for an instabox box: 10m for lanes, 15m for others.
instabox_ttl() { case $1 in lane-*) echo 600 ;; *) echo 900 ;; esac; }
# How herdr-core here reaches a machine (its --via command).
target_of() { # target_of NAME
  hc machine ls --json 2>/dev/null | NAME=$1 perl -MJSON::PP -0777 -ne '
    for (@{ JSON::PP->new->decode($_)->{machines} // [] }) { if ($_->{name} eq $ENV{NAME}) { print $_->{target} // ""; exit 0 } }
    exit 1'
}
# A sandbox this Mac looks after: one it made, one another Mac shared, or any
# instabox box added to herdr-core (`instabox ssh ID-OR-NAME`). Sets _sp
# (instabox|boat) and _sid (id or instabox box name).
sandbox_info() { # sandbox_info NAME
  _sp="" _sid=""
  if ours "$1"; then
    _sid=$(boat_id "$1")
    [ -n "$_sid" ] || return 1
    _sp=$(provider_of_id "$_sid")
    return 0
  fi
  _st=$(target_of "$1") || return 1
  _ib=$(printf '%s' "$_st" | perl -ne 'print $1 if /(?:^|\s)\S*instabox\s+ssh\s+([A-Za-z0-9._-]+)/' | head -n 1)
  if [ -n "$_ib" ]; then
    _sp=instabox _sid=$_ib
    return 0
  fi
  [ -f "$DIR/shared/$1" ] || return 1
  _bx=$(printf '%s' "$_st" | perl -ne 'print $1 if /(?:^|\s)\S*boat\s+ssh\s+(bx_\w+)/' | head -n 1)
  if [ -n "$_bx" ]; then
    _sp=boat _sid=$_bx
    return 0
  fi
  return 1
}
sandbox_id() { # sandbox_id NAME
  sandbox_info "$1" || return 1
  printf '%s' "$_sid"
}

# Run a shell line there, stdin passed through, its exit code back. "."
# is this Mac. (Helpers keep to their own _names: sh has no locals.)
rsh() { if [ "$1" = . ]; then (cd "$HOME" && sh -c "$2") < "${3:-/dev/null}"; else hc exec --on "$1" -i --timeout 600 -- sh -c "$2" < "${3:-/dev/null}"; fi; }
rsh_in() { if [ "$1" = . ]; then (cd "$HOME" && sh -c "$2"); else hc exec --on "$1" -i --timeout 600 -- sh -c "$2"; fi; }

# Where files come from: this Mac, or SRC (--from), read through herdr-core.
SRC=.
S_HOME=$HOME
from_src() { # from_src SRC: what follows reads from SRC
  SRC=$1
  if [ "$SRC" = . ]; then S_HOME=$HOME; else S_HOME=$(remote_home "$SRC"); fi
}
# What a shell line prints on SRC, into a local file: gzipped there, read
# back in pieces (hc gives back at most 8 MB at a time).
pull() { # pull SRC LINE OUT
  if [ "$1" = . ]; then (cd "$HOME" && sh -c "$2") > "$3"; return; fi
  _pt=$(rsh "$1" "t=\$(mktemp -d \"\${TMPDIR:-/tmp}/reflex.XXXXXX\") && { $2 ; } | gzip -c > \"\$t/all.gz\" && cd \"\$t\" && split -b 7000000 all.gz p. && rm all.gz && printf %s \"\$t\"") || die "can't read from $1"
  : > "$T/pull.gz"
  for _pp in $(rsh "$1" "ls $(q "$_pt")"); do
    rsh "$1" "cat $(q "$_pt/$_pp")" >> "$T/pull.gz" || die "reading from $1 failed"
  done
  rsh "$1" "rm -rf $(q "$_pt")" >/dev/null
  gunzip -c "$T/pull.gz" > "$3"
  rm -f "$T/pull.gz"
}
# tar's flags for where it runs: macOS's would add ._ files and xattrs.
TARF='$(tar --version 2>/dev/null | grep -q bsdtar && echo --no-mac-metadata --no-xattrs)'

remote_home() {
  [ "$1" = . ] && { printf '%s' "$HOME"; return; }
  _h=$(rsh "$1" 'printf %s "$HOME"') || die "can't reach $1 (hc machine ls)"
  [ -n "$_h" ] || die "$1 has no \$HOME"
  printf '%s' "$_h"
}

# ~/x where it is (this Mac, or SRC) is ~/x there, and a temporary folder
# (a worktree in /tmp, say) is the same one there; nothing else outside
# your home moves.
where() {
  case $2 in
    "$S_HOME") remote_home "$1" ;;
    "$S_HOME"/*) printf '%s%s' "$(remote_home "$1")" "${2#"$S_HOME"}" ;;
    /private/tmp/*) printf '/tmp/%s' "${2#/private/tmp/}" ;;
    /tmp/*) printf '%s' "$2" ;;
    *) die "$2 is outside your home folder: only folders under ~ (and /tmp) move" ;;
  esac
}

# The same mapping inside files that name paths (a worktree's .git): a
# perl program (sed -i differs between macOS and Linux).
repath() { # repath MACHINE
  printf 's#\\Q%s/\\E#%s/#g; s#/private/tmp/#/tmp/#g' "$S_HOME" "$(remote_home "$1")"
}

connected() {
  [ "$1" = . ] && return 0
  hc machine ls --json 2>/dev/null | perl -MJSON::PP -0777 -e '
    my $j = JSON::PP->new->decode(<STDIN>);
    for (@{$j->{machines}}) { exit 0 if $_->{name} eq $ARGV[0] && $_->{state} eq "connected" } exit 1' "$1"
}

# instabox's size as Settings names it ("8x16": vCPUs x GiB): its flags.
instabox_size() {
  case $1 in
    *x*) _v=${1%x*} _g=${1#*x}
      case $_v$_g in *[!0-9]*|'') die "an instabox size is VCPUSxGB (8x16), not $1" ;; esac
      printf -- '--vcpus %s --mem-mib %s' "$_v" "$((_g * 1024))" ;;
    '') ;;
    *) die "an instabox size is VCPUSxGB (8x16), not $1" ;;
  esac
}

# An instabox box's time: until when it stays up (epoch seconds, on the box,
# so every Mac that looks after it agrees). `machine lapse` pauses it after.
UNTIL='mkdir -p "$HOME/.reflex" && echo $(( $(date +%s) + $1 )) > "$HOME/.reflex/until"'

machine_new() {
  # Idle window: 15m for instabox boxes (10m for lanes), 1h for boat sandboxes.
  # Reflex renews it while an agent works or a user types there.
  from="" type="" name="" ttl="" tmpl=0 meta="" idle=""
  while [ $# -gt 0 ]; do
    case $1 in
      --provider) PROVIDER=$2; shift 2 ;;
      --no-link) no_link=1; shift ;;
      --template) tmpl=1; shift ;;
      --from) from=$2; shift 2 ;;
      --size|--type) type=$2; shift 2 ;;
      --name) name=$2; shift 2 ;;
      --ttl) ttl=$2; shift 2 ;;
      --meta) meta="$meta --meta $2"; shift 2 ;;
      --idle) idle=$2; shift 2 ;;
      *) die "machine new: unknown $1" ;;
    esac
  done
  [ $tmpl = 1 ] && { from=$(template_field snapshot) || die "no $PROVIDER template yet: build one with the reflex skill"; }
  mkdir -p "$DIR/machines"
  case $PROVIDER in
    instabox)
      command -v instabox >/dev/null || die "the instabox CLI isn't installed (https://instabox.sh)"
      sz=$(instabox_size "$type") || exit 1
      idle=${idle:-${REFLEX_INSTABOX_IDLE:-15m}}
      ttl=${ttl:-$(instabox_ttl "${name:-}")}
      say "Starting an instabox box${from:+ from $from}..."
      # Its own idle pause stays on (15m default, 10m for lanes; free plan falls
      # back to instabox's 30m default): with no Mac connected it pauses itself;
      # while one is, Reflex pauses it (machine lapse).
      # shellcheck disable=SC2086
      # (Its name is unique in the account: yours, else reflex- and 8 hex.)
      _box=${name:-reflex-$(od -An -N4 -tx1 /dev/urandom | tr -d ' \n')}
      out=$(instabox create --json --auto-suspend "$idle" ${meta:---meta reflex=1} ${from:+--snapshot "$from"} $sz \
        --name "$_box" 2>/dev/null) || {
        if printf '%s' "$out" | grep -q 'spec_not_allowed'; then
          out=$(instabox create --json ${meta:---meta reflex=1} ${from:+--snapshot "$from"} $sz \
            --name "$_box" 2>/dev/null) || die "instabox create failed: $(printf '%s' "$out" | grep -o '"message": *"[^"]*"' | head -n 1)"
        else
          die "instabox create failed: $(printf '%s' "$out" | grep -o '"message": *"[^"]*"' | head -n 1)"
        fi
      }
      id=$(printf '%s' "$out" | jget id 2>/dev/null) || true
      case $id in m_*) ;; *) die "instabox create gave no box id: $(printf '%s' "$out" | tail -n 3)" ;; esac
      _short=$(printf '%s' "${id#m_}" | cut -c1-8)
      name=${name:-instabox-$_short}
      via="instabox ssh $id --" ;;
    boat)
      command -v boat >/dev/null || die "the boat CLI isn't installed (https://docs.boat.dev/cli-reference)"
      ttl=${ttl:-3600}
      say "Starting a boat sandbox${from:+ from $from}..."
      out=$(boat new --json --no-update ${from:+--from "$from"} ${type:+--type "$type"} ${ttl:+--ttl "$ttl"} \
        --name "${name:-reflex}" 2>&1) || die "boat new failed: $(printf '%s' "$out" | tail -n 3)"
      id=$(printf '%s' "$out" | grep -o '"id":"bx_[A-Za-z0-9]*"' | tail -n 1 | cut -d'"' -f4)
      [ -n "$id" ] || die "boat new gave no sandbox id: $(printf '%s' "$out" | tail -n 3)"
      name=${name:-boat-${id#bx_}}
      via="boat ssh $id" ;;
    *) die "machine new: no provider $PROVIDER (boat or instabox)" ;;
  esac
  machine_join "$name" "$id" "$via" "${from:-}" "$ttl"
  echo "$name"
}

stream_via() (
  via=$1
  if [ "${REFLEX_STREAM:-compressed}" != raw ] && [ -x "$HERE/reflex-stream" ]; then
    # A saved route must survive a moved app or missing local Python.
    _relay='helper=$1; shift; if [ -x "$helper" ] && python3 -I -c "import zlib" 2>/dev/null; then exec python3 -I "$helper" "$@"; fi; exec "$@"'
    via="sh -c $(q "$_relay") reflex-stream $(q "$HERE/reflex-stream") $via"
  fi
  printf %s "$via"
)

# A box or sandbox just made, as a machine of herdr-core's: Reflex's record of
# it, connected, its time set, the skill there, your other Macs told.
machine_join() { # machine_join NAME ID VIA FROM TTL
  name=$1 id=$2 via=$3 from=$4 ttl=$5
  printf '%s\n%s\n' "$id" "$from" > "$(record "$name")"
  say "Adding $id to herdr-core as $name..."
  # (A sandbox just ready can take a while to answer ssh.)
  a=0
  via=$(stream_via "$via")
  until r=$(hc machine add --via "$via" --name "$name" --temp --install --json 2>&1); do
    a=$((a + 1))
    if [ $a -ge 4 ]; then
      say "hc machine add failed: $r"
      hc machine rm "$name" >/dev/null 2>&1 || true
      delete_sandbox "$id" >/dev/null 2>&1 || true
      rm -f "$(record "$name")"
      exit 1
    fi
    say "$id isn't answering ssh yet; again in 5 s"
    sleep 5
  done
  i=0
  until connected "$name"; do
    i=$((i + 1))
    [ $i -lt 90 ] || die "$name didn't connect (hc machine ls)"
    sleep 1
  done
  [ "$(provider_of_id "$id")" = instabox ] && { rsh_in "$name" "set -- $ttl; $UNTIL" >/dev/null 2>&1 || true; }
  # Bootstrap only new machines under an explicit enrollment policy.
  # Reconnect this fresh registration before any terminals or transfers.
  if [ "${no_link:-0}" = 0 ] && [ -x "$LINK_HOME/enroll" ] && [ "${REFLEX_STREAM:-compressed}" != raw ] && [ -x "$HERE/reflex-stream" ]; then
    probe_link "$name" "$id" || die "Cannot verify the saved Link route for $name"
    if provision_link "$name" "$id"; then
      hc machine rm "$name" >/dev/null || die "could not reconnect $name over Link"
      hc machine add --via "$via" --name "$name" --temp --install --json >/dev/null || die "could not reconnect $name"
      i=0
      until connected "$name"; do
        i=$((i + 1))
        [ $i -lt 90 ] || die "$name didn't reconnect (hc machine ls)"
        sleep 1
      done
    else
      say "$name remains on provider transport. Retry with reflex machine link $name"
    fi
  fi
  # This version of the skill (a template keeps the one it was built with).
  skill install --on "$name" >/dev/null 2>&1 || say "the reflex skill isn't on $name: reflex setup skill --on $name"
  # (Your other Macs see its sessions too.)
  ( mesh_sync ) >/dev/null 2>&1 || true
}

delete_sandbox() { # delete_sandbox ID
  case $(provider_of_id "$1") in
    instabox) instabox rm --yes "$1" >/dev/null 2>&1 ;;
    *) boat delete --yes --no-update "$1" >/dev/null 2>&1 ;;
  esac
}

machine_rm() {
  name=$1
  ours "$name" || die "$name isn't a machine Reflex made: remove it with hc machine rm"
  id=$(boat_id "$name")
  hc machine rm "$name" >/dev/null 2>&1 || true
  ( machine_unshare "$name" ) >/dev/null 2>&1 || true
  delete_sandbox "$id" || say "deleting $id failed: delete it with $(provider_of_id "$id")"
  rm -f "$(record "$name")"
  rm -rf "$DIR/sent/$name"
  echo "removed $name ($id)"
}

# Its sandbox: how long it stays up, its state, and back up again. boat's
# own clock stops it; an instabox box's time is a file on it, and Reflex
# pauses it once that passes (machine lapse): a pause keeps its memory and
# programs, so it comes back as it was.
machine_extend() { # machine_extend NAME SECONDS
  sandbox_info "$1" || die "$1 isn't a sandbox Reflex manages"
  case $_sp in
    instabox) rsh "$1" "set -- $(q "$2"); $UNTIL" >/dev/null || die "setting $1's time failed" ;;
    *) boat extend "$_sid" --ttl "$2" --json --no-update >/dev/null 2>&1 || die "boat extend $_sid failed" ;;
  esac
}
# An instabox box past its time: paused (memory and programs kept). Open
# windows do not pin instabox boxes awake; any legacy ~/.reflex/held files are
# cleared so an older Reflex cannot pin a box indefinitely.
machine_lapse() { # machine_lapse NAME [FALLBACK_SECONDS]
  sandbox_info "$1" || die "$1 isn't a sandbox Reflex manages"
  [ "$_sp" = instabox ] || { echo kept; return 0; }
  _fb=${2:-$(instabox_ttl "$1")}
  _lr=$(rsh "$1" 'rm -rf "$HOME/.reflex/held" 2>/dev/null || true
    u=$(cat "$HOME/.reflex/until" 2>/dev/null); now=$(date +%s)
    if [ -z "$u" ]; then set -- '"$_fb"'; '"$UNTIL"'; echo kept
    elif [ "$now" -ge "$u" ]; then echo due
    else echo "kept $((u - now))"; fi') || { echo unreachable; return 0; }
  if [ "$_lr" = due ]; then
    instabox suspend "$_sid" >/dev/null 2>&1 || die "instabox suspend $_sid failed"
    echo paused
  else
    echo "$_lr"
  fi
}
# Asked for now, whatever holds it: an instabox box paused (memory and
# programs kept, only its disk costs) or turned off (stopped: programs end,
# disks stay); a boat sandbox stopped either way (boat keeps its disk 14
# days, and has no pause). Every Mac's hold on it goes first, so it doesn't
# keep itself up. Prints what it is now.
machine_sleep() { # machine_sleep NAME pause|off
  sandbox_info "$1" || die "$1 isn't a sandbox Reflex manages"
  if connected "$1"; then
    rsh "$1" 'rm -f "$HOME/.reflex/held"/* 2>/dev/null; systemctl --user stop reflex-keep >/dev/null 2>&1; true' >/dev/null 2>&1 || true
  fi
  case $_sp:$2 in
    instabox:pause) instabox suspend "$_sid" >/dev/null 2>&1 || die "instabox suspend $_sid failed"; echo paused ;;
    instabox:off) instabox stop "$_sid" >/dev/null 2>&1 || die "instabox stop $_sid failed"; echo stopped ;;
    boat:pause|boat:off) boat stop "$_sid" --json --no-update >/dev/null 2>&1 || die "boat stop $_sid failed"; echo stopped ;;
    *) die "machine pause|off NAME" ;;
  esac
}
# Work an agent left running there while it waits (a waiter on a remote run,
# a build, a loop): the agents look idle, the sandbox isn't. Two kinds:
# what runs under an agent but started 90 s or more after it (what starts
# with it, MCP servers and such, is its own), and your own processes that
# went to init (nohup, setsid) more than 10 minutes after boot. Linux: the
# sandboxes. Prints "none", or how many and the first few.
BUSY_PROBE='up=$(cut -d" " -f1 /proc/uptime 2>/dev/null | cut -d. -f1)
[ -n "$up" ] || { echo none; exit 0; }
ps -eo pid=,ppid=,etimes=,user=,tty=,args= 2>/dev/null | awk -v me="$(id -un)" -v up="$up" '"'"'
function walk(p, born,   n, i, k, ks) {
  n = split(kids[p], ks, " ")
  for (i = 1; i <= n; i++) {
    k = ks[i]
    if (k in agent) continue
    if (born - age[k] >= 90 && args[k] !~ helper) { found(k); continue }
    walk(k, born)
  }
}
function holds(p,   n, i, ks) {
  if (p in agent) return 1
  n = split(kids[p], ks, " ")
  for (i = 1; i <= n; i++) if (holds(ks[i])) return 1
  return 0
}
function found(p) { if (p in got) return; got[p] = 1; count++; if (count <= 3) shown = shown "\n" substr(args[p], 1, 120) }
{
  p = $1; ppid[p] = $2; age[p] = $3; user[p] = $4; tty[p] = $5
  a = $0; sub(/^ *[0-9]+ +[0-9]+ +[0-9]+ +[^ ]+ +[^ ]+ +/, "", a); args[p] = a
  kids[$2] = kids[$2] " " p
}
END {
  helper = "mcp|language-server|tsserver|lsp|cua-driver|reflex-keys"
  base = "herdr-core|sshd|systemd|dbus|ibus|at-spi|pulseaudio|pipewire|wireplumber|sunshine|ascii|ssh-agent|gpg-agent|bus listen|reflex-keys|instabox"
  harnesses = "^(pi|pi-fabric|pi-fabric-tty(-[a-z0-9-]+)?|claude|codex|agy|antigravity|opencode|amp|grok|droid|cursor-agent|copilot|qwen|aider|goose|crush|kimi)$"
  for (p in args) {
    split(args[p], w, " "); c = w[1]; sub(/.*\//, "", c)
    if (c ~ harnesses || ((c == "node" || c == "bun") && args[p] ~ /\/(pi|pi-fabric|claude|codex|agy|antigravity|opencode|amp|grok|droid|cursor-agent|copilot|qwen|aider|goose|crush|kimi)( |$)/)) agent[p] = 1
  }
  for (p in agent) walk(p, age[p])
  for (p in args) if (ppid[p] == 1 && user[p] == me && up - age[p] > 600 && args[p] !~ base) found(p)
  # What runs in herdr-core terminals besides the agents (hc run --bg, a
  # command typed in a shell there): a program itself, or what its shell
  # runs. (A terminal has a tty; what herdr-core execs, Reflex asking, not.
  # One with an agent in it belongs to that agent.)
  shell = "^-?(/[^ ]*/)?(ba|z|da|fi)?sh( (-[il]+|--login))*$"
  for (p in args) {
    q = ppid[p]; split(args[q], w, " "); c = w[1]; sub(/.*\//, "", c)
    if (c != "herdr-core" || tty[p] == "?" || user[p] != me || holds(p)) continue
    if (args[p] !~ shell) { found(p); continue }
    n = split(kids[p], ks, " ")
    for (i = 1; i <= n; i++) found(ks[i])
  }
  if (count == 0) print "none"; else printf "%d%s\n", count, shown
}'"'"
# Its CPUs working (over 3 s) is work too, whatever runs it: three
# quarters of a core or more busy is never idle.
CPU_PROBE='if [ -r /proc/stat ]; then
  set -- $(awk "/^cpu /{print \$2+\$3+\$4+\$5+\$6+\$7+\$8+\$9, \$5+\$6; exit}" /proc/stat); t1=$1 i1=$2
  sleep 3
  set -- $(awk "/^cpu /{print \$2+\$3+\$4+\$5+\$6+\$7+\$8+\$9, \$5+\$6; exit}" /proc/stat); t2=$1 i2=$2
  n=$(getconf _NPROCESSORS_ONLN 2>/dev/null || echo 1)
  b=$(awk -v t="$((t2 - t1))" -v i="$((i2 - i1))" -v n="$n" "BEGIN { if (t > 0) printf \"%.1f\", (t - i) / t * n; else print 0 }")
  if awk -v b="$b" "BEGIN { exit !(b >= 0.75) }"; then printf "1\ncpu: %s of %s cores busy\n" "$b" "$n"; exit 0; fi
fi
'
machine_busy() { # machine_busy NAME: "none", or the background work there
  sandbox_info "$1" || die "$1 isn't a sandbox Reflex manages"
  rsh "$1" "$CPU_PROBE$BUSY_PROBE"
}

# A window on one of your Macs has sessions there open: it never stops
# while one does. Each Mac's hold is a file there (~/.reflex/held/HOLDER,
# its panes), and the sandbox renews itself while any is left, so a Mac
# asleep or gone still holds it. No panes: this Mac lets go.
KEEP='id=$1; d="$HOME/.reflex/held"
PATH="$HOME/.ascii/bin:$HOME/.local/bin:/usr/local/bin:$PATH"
while ls "$d"/* >/dev/null 2>&1; do
  boat extend "$id" --ttl 3600 --json --no-update >/dev/null 2>&1 || boat extend "$id" --ttl 3600 --json --no-update >/dev/null 2>&1
  sleep 600
done'
# The agent sessions running there in terminals, whoever started them (Reflex
# or an agent), so a sandbox boat lost can have them all again: Claude's
# from its own record (~/.claude/sessions/PID.json); pi's (its process
# hides its arguments) the newest of its folder's sessions written since it
# started, one per pi there, else the one its command named. Linux (the
# sandboxes). {"up": seconds since boot, "agents": [{kind, cwd, session}]}.
# Its folder as it was started in (its PWD), when that is the folder it is
# in: one started before boat's disk handover is in the same folder seen
# through /var/lib/ascii-lazy/retired/home, a path the next boot won't have.
SESSIONS_PROBE='import glob, json, os, re, shutil, subprocess
home = os.path.expanduser("~"); me = os.getuid(); found = []; pis = {}
def environ(p):
    try: return open("/proc/%s/environ" % p, "rb").read().split(b"\0")
    except OSError: return []
def getenv(p, k):
    for e in environ(p):
        if e.startswith(k.encode() + b"="): return e[len(k) + 1:].decode(errors="replace")
    return ""
def where(p, cwd):
    env = environ(p)
    for e in env:
        if not e.startswith(b"PWD="): continue
        w = e[4:].decode(errors="replace").rstrip("/")
        try:
            if w != cwd and os.path.isdir(w) and (os.path.samefile(w, cwd) or (w.startswith(home + "/") and cwd.endswith(w[len(home):]))): return w
        except OSError: pass
    return cwd
def argv(p):
    try: return [x.decode(errors="replace") for x in open("/proc/%s/cmdline" % p, "rb").read().split(b"\0") if x]
    except OSError: return []
def core_session(p, kind):
    pane = getenv(p, "HC_TERMINAL_ID") or getenv(p, "HERDR_PANE_ID")
    if not re.fullmatch(r"t[0-9a-z]+", pane): return ""
    path = home + "/.local/bin:" + os.environ.get("PATH", "")
    cli = shutil.which("herdr-core", path=path) or shutil.which("hc", path=path)
    if not cli: return ""
    try:
        term = json.loads(subprocess.check_output([cli, "get", pane, "--json"], stderr=subprocess.DEVNULL, timeout=2))
        labels = term.get("labels") or {}
        if term.get("state") != "finished" and labels.get("reflex.kind") == kind:
            return labels.get("reflex.session") or ""
    except (OSError, ValueError, subprocess.SubprocessError): pass
    return ""
def named(xs, kind):
    for i, x in enumerate(xs[:-1]):
        if kind == "amp":
            if i and xs[i - 1:i + 1] == ["threads", "continue"] and re.fullmatch(r"T-[a-fA-F0-9-]+", xs[i + 1]): return xs[i + 1]
            continue
        if kind == "codex" and x == "resume" and not xs[i + 1].startswith("-"): return xs[i + 1]
        if x in ("--session", "--resume", "--session-id", "-r"): return xs[i + 1]
    return ""
for p in os.listdir("/proc"):
    if not p.isdigit(): continue
    try:
        if os.stat("/proc/" + p).st_uid != me: continue
        # Amp can receive its initial prompt on stdin while stdout owns the PTY.
        if not any("/dev/pts/" in os.readlink("/proc/%s/fd/%s" % (p, fd)) for fd in (0, 1)): continue
        a = argv(p); c = os.path.basename(a[0]) if a else ""
        if c == "node" and len(a) > 1: c = os.path.basename(a[1])
        if c.startswith("pi-fabric-tty-"): c = "pi-fabric"
        if c not in ("pi", "pi-fabric", "claude", "codex", "amp"): continue
        # (One an agent started, a helper of it, is not a session of its own.)
        q, helper = p, False
        for _ in range(4):
            q = open("/proc/%s/stat" % q).read().rsplit(")", 1)[1].split()[1]
            b = argv(q); n = os.path.basename(b[0]) if b else ""
            if n == "node" and len(b) > 1: n = os.path.basename(b[1])
            if n in ("pi", "pi-fabric", "claude", "codex", "amp") or n.startswith("pi-fabric-tty-"): helper = True; break
            if n in ("herdr-core", "systemd", "init") or q in ("0", "1"): break
        if helper: continue
        cwd = where(p, os.readlink("/proc/%s/cwd" % p)); start = os.stat("/proc/" + p).st_mtime
        hint = named(a, c) or named(argv(open("/proc/%s/stat" % p).read().rsplit(")", 1)[1].split()[1]), c)
        if c == "amp" or (c == "codex" and not hint):
            # Switching Amp threads changes its label but not its original argv.
            hint = core_session(p, c) or hint
    except (OSError, IndexError): continue
    # The harness profile it runs in ("claude[tom]": tom; none for your own).
    spec = getenv(p, "REFLEX_HARNESS_PROFILE"); prof = spec[spec.find("[") + 1:-1] if spec.endswith("]") and "[" in spec else ""
    if c == "pi":
        try: exe_base = os.path.basename(os.readlink("/proc/%s/exe" % p))
        except OSError: exe_base = ""
        if spec.startswith("pi-fabric[") or exe_base.startswith("pi-fabric-tty-"): c = "pi-fabric"
    if c == "claude":
        try: hint = json.load(open("%s/sessions/%s.json" % (getenv(p, "CLAUDE_CONFIG_DIR") or home + "/.claude", p))).get("sessionId") or hint
        except (OSError, ValueError): pass
        if hint: found.append({"kind": c, "cwd": cwd, "session": hint, "profile": prof})
    elif c in ("pi", "pi-fabric"):
        adir = getenv(p, "PI_CODING_AGENT_DIR") or (home + "/.pi/agent")
        pis.setdefault((c, prof, adir, cwd), []).append((start, hint))
    elif hint: found.append({"kind": c, "cwd": cwd, "session": hint, "profile": prof})
for (kind, prof, adir, cwd), ps in pis.items():
    d = "%s/sessions/--%s--" % (adir, cwd.strip("/").replace("/", "-"))
    since = min(s for s, _ in ps) - 5
    files = sorted((f for f in glob.glob(d + "/*.jsonl") if os.path.getmtime(f) >= since), key=os.path.getmtime, reverse=True)
    ids = [re.sub(r"^.*?_", "", os.path.basename(f))[:-6] for f in files[:len(ps)]]
    for _, h in ps:
        if len(ids) >= len(ps): break
        if h and h not in ids and not any(h.endswith(i) or i.endswith(h) for i in ids): ids.append(h)
    found += [{"kind": kind, "cwd": cwd, "session": i, **({"profile": prof} if prof else {})} for i in ids]
print(json.dumps({"up": int(float(open("/proc/uptime").read().split()[0])), "agents": found}))'
machine_sessions() { # machine_sessions NAME: the agent sessions running there, as JSON
  rsh "$1" "python3 -I -c $(q "$SESSIONS_PROBE")"
}
machine_terminals() { # machine_terminals NAME: its herdr-core's terminals, as JSON
  rsh "$1" 'PATH="$HOME/.local/bin:$PATH"; herdr-core ls --json'
}
machine_hold() { # machine_hold NAME HOLDER [PANE...]
  sandbox_info "$1" || die "$1 isn't a sandbox Reflex manages"
  # Instabox boxes pause cleanly with memory kept; open windows do not hold them.
  if [ "$_sp" = instabox ]; then
    rsh "$1" 'rm -rf "$HOME/.reflex/held" 2>/dev/null || true' >/dev/null 2>&1 || true
    echo free
    return 0
  fi
  _id=$_sid
  _hn=$1 _hh=$2; shift 2
  case $_hh in ''|*/*|.*) die "hold: a holder name" ;; esac
  _hp=""; for _x in "$@"; do _hp="$_hp $(q "$_x")"; done
  # (herdr-core ends what an exec started: the loop is a unit of its own.)
  printf '%s\n' "$KEEP" | rsh_in "$_hn" "d=\"\$HOME/.reflex/held\"; mkdir -p \"\$d\"
    cat > \"\$HOME/.reflex/reflex-keep\"
    if [ -n $(q "$_hp") ]; then printf '%s\n'$_hp > \"\$d\"/$(q "$_hh"); else rm -f \"\$d\"/$(q "$_hh"); fi
    ls \"\$d\"/* >/dev/null 2>&1 || { systemctl --user stop reflex-keep >/dev/null 2>&1; echo free; exit 0; }
    if command -v systemd-run >/dev/null 2>&1; then
      systemctl --user is-active -q reflex-keep 2>/dev/null || { systemctl --user reset-failed reflex-keep >/dev/null 2>&1; systemd-run --user --unit=reflex-keep --collect sh \"\$HOME/.reflex/reflex-keep\" $(q "$_id") >/dev/null 2>&1; }
    else
      pgrep -f reflex-keep >/dev/null 2>&1 || (setsid nohup sh \"\$HOME/.reflex/reflex-keep\" $(q "$_id") </dev/null >/dev/null 2>&1 &)
    fi
    echo held"
}
# instabox's words as boat's: paused is "suspended", a box whose host
# stopped answering is "error" (lost), starting and resuming are "starting".
IB_STATE='my $m = eval { JSON::PP->new->decode(<STDIN>) } or exit 1;
  my $s = $m->{state} // ""; my $r = $m->{runtime} // {};
  $s = "error" if $s eq "running" && $r->{hostUnreachable};
  $s = "suspended" if $s eq "paused";
  $s = "starting" if $s =~ /^(creating|starting|resuming|restarting)$/;
  print $s'
machine_state() { # machine_state NAME: the service's word for it (running, idle, stopped...)
  sandbox_info "$1" || die "$1 isn't a sandbox Reflex manages"
  case $_sp in
    instabox) instabox get "$_sid" --json 2>/dev/null | perl -MJSON::PP -0777 -e "$IB_STATE" || die "instabox get $_sid failed" ;;
    *) boat info "$_sid" --json --no-update 2>/dev/null | jget sandbox state || die "boat info $_sid failed" ;;
  esac
  echo
}
machine_resume() (
  resume_provider "$@" >/dev/null || exit 1
  probe_link "$1" "$_sid" || exit 1
  echo "$1"
)

resume_provider() { # machine_resume NAME [--type T]: running (at that size) and connected again
  sandbox_info "$1" || die "$1 isn't a sandbox Reflex manages"
  _id=$_sid
  _rt=""; case ${2:-} in --size|--type) _rt=${3:-} ;; esac
  [ "$_sp" = instabox ] && { instabox_resume "$1" "$_id"; return; }
  # (Added again the way it was reached, should its herdr-core be a new one.)
  _via=$(target_of "$1" 2>/dev/null || true); [ -n "$_via" ] || _via="boat ssh $_id"
  # (Already running, after all: nothing to resume.)
  _st=$(machine_state "$1" 2>/dev/null || true)
  # boat lost its machine (unreachable, `error`): power-cycled where boat
  # can, else stopped to a snapshot and resumed (below) like any stopped one.
  if [ "$_st" = error ]; then
    say "boat lost $_id's machine; power-cycling it..."
    if boat recover "$_id" --json --no-update >/dev/null 2>&1; then
      i=0
      until case "$(machine_state "$1" 2>/dev/null || true)" in running|idle|ready|busy) true ;; *) false ;; esac; do
        i=$((i + 1)); [ $i -lt 100 ] || die "$_id was power-cycled but hasn't come back after 5 minutes"
        sleep 3
      done
      _st=running
    else
      say "$_id can't be power-cycled there: stopping it to a snapshot..."
      boat stop "$_id" --json --no-update >/dev/null 2>&1 || true
      _st=stopping
    fi
  fi
  if [ "$_st" = stopping ]; then
    say "$_id is still saving; waiting for it to stop..."
    i=0 _forced=""
    while :; do
      _st=$(machine_state "$1" 2>/dev/null || true)
      [ "$_st" = stopping ] || [ "$_st" = error ] || break
      # A stop that failed (its machine never answered): only then forced,
      # keeping its last good snapshot (what it wrote after is lost).
      _ss=$(boat info "$_id" --json --no-update 2>/dev/null | jget sandbox stop status 2>/dev/null || true)
      if [ -z "$_forced" ] && { [ "$_ss" = failed ] || [ "$_ss" = failing ]; }; then
        say "$_id couldn't be saved; stopping it at its last good snapshot"
        boat stop "$_id" --force --json --no-update >/dev/null 2>&1 || true
        _forced=1
      fi
      i=$((i + 1)); [ $i -lt 600 ] || die "$_id is still stopping after 30 minutes"
      sleep 3
    done
    case $_st in stopped|archived|suspended) _st=stopped ;; esac
  fi
  case $_st in
    running|idle|ready|busy) ;;
    *)
      say "Resuming $_id${_rt:+ as $_rt}..."
      boat resume "$_id" --ttl 3600 ${_rt:+--type "$_rt"} --json --no-update >/dev/null 2>&1 || die "boat resume $_id failed"
      ;;
  esac
  i=0
  until connected "$1"; do
    i=$((i + 1))
    # On a different machine size its herdr-core is a new one, which hc
    # won't take for the old: added again, same name.
    if [ $i = 20 ] && hc machine ls --json 2>/dev/null | grep -q "different core answers"; then
      say "$1 came back with a new herdr-core: adding it again"
      hc machine rm "$1" >/dev/null 2>&1 || true
      hc machine add --via "$_via" --name "$1" --temp --install --json >/dev/null 2>&1 || die "hc machine add $1 failed"
    fi
    [ $i -lt 180 ] || die "$1 is running again but herdr-core hasn't reconnected (hc machine ls)"
    sleep 1
  done
  # (Another size is another herdr-core there: your other Macs again too.)
  [ -n "$_rt" ] && { ( mesh_sync ) >/dev/null 2>&1 || true; }
  echo "$1"
}

# An instabox box back: a paused one resumed (its programs as they were), a
# stopped one started, one whose host stopped answering power-cycled; then
# connected again, with a fresh idle window (15m, or 10m for lanes).
instabox_resume() { # instabox_resume NAME ID
  _st=$(machine_state "$1" 2>/dev/null || true)
  case $_st in
    running) ;;
    suspended) say "Resuming $2..."; instabox resume "$2" >/dev/null 2>&1 || die "instabox resume $2 failed" ;;
    stopped) say "Starting $2..."; instabox start "$2" >/dev/null 2>&1 || die "instabox start $2 failed" ;;
    error) say "$2's host stopped answering; restarting it..."; instabox restart "$2" >/dev/null 2>&1 || die "instabox restart $2 failed: its host may still be down" ;;
    *) say "$2 is $_st; waiting for it..." ;;
  esac
  i=0
  until [ "$(machine_state "$1" 2>/dev/null || true)" = running ]; do
    i=$((i + 1)); [ $i -lt 200 ] || die "$2 hasn't come back after 10 minutes"
    sleep 3
  done
  i=0
  until connected "$1"; do
    i=$((i + 1)); [ $i -lt 180 ] || die "$1 is running again but herdr-core hasn't reconnected (hc machine ls)"
    sleep 1
  done
  rsh "$1" "set -- $(instabox_ttl "$1"); $UNTIL" >/dev/null 2>&1 || true
  echo "$1"
}

# Your other Macs with Reflex (herdr-core's machines that stay, connected).
peers() {
  hc machine ls --json 2>/dev/null | perl -MJSON::PP -0777 -e '
    my $j = JSON::PP->new->decode(<STDIN>);
    for (@{$j->{machines}}) { print "$_->{name}\n" if $_->{state} eq "connected" && !$_->{temporary} }'
}
SHARED='$HOME/Library/Application Support/Reflex/boat/shared'
BOAT_LOGIN="$HOME/Library/Application Support/ascii/boat/config.json"

# The boat CLI on PEER when it's logged in there (its path), else nothing.
peer_boat() { # peer_boat PEER
  rsh "$1" 'b=$(PATH="$HOME/.ascii/bin:$HOME/.local/bin:/opt/homebrew/bin:$PATH" command -v boat) && PATH="$(dirname "$b"):$PATH" boat status --check --no-update >/dev/null 2>&1 && printf %s "$b"' 2>/dev/null || true
}

# The instabox CLI on PEER when it's signed in there (its path), else nothing.
peer_instabox() { # peer_instabox PEER
  rsh "$1" 'b=$(PATH="$HOME/.local/bin:/opt/homebrew/bin:$PATH" command -v instabox) && INSTABOX_NO_UPDATE_CHECK=1 "$b" whoami >/dev/null 2>&1 && printf %s "$b"' 2>/dev/null || true
}

# Your boat login (and the CLI, if it's missing) on another of your Macs
# that has none: it reaches your sandboxes itself, and keeps them up and
# resumes them while this Mac is off. A login of its own is left alone.
give_boat() { # give_boat PEER BOAT
  [ -f "$BOAT_LOGIN" ] || return 1
  rsh "$1" '[ ! -f "$HOME/Library/Application Support/ascii/boat/config.json" ]' >/dev/null 2>&1 || return 1
  if ! rsh "$1" 'PATH="$HOME/.ascii/bin:$HOME/.local/bin:/opt/homebrew/bin:$PATH" command -v boat' >/dev/null 2>&1; then
    put "$1" "$2" .ascii/bin/boat && rsh "$1" 'chmod 700 "$HOME/.ascii/bin/boat"' >/dev/null 2>&1 || return 1
  fi
  put "$1" "$BOAT_LOGIN" "Library/Application Support/ascii/boat/config.json" || return 1
  say "$1 has your boat login now"
}

# The mesh: every machine this Mac's herdr-core reaches, in each other Mac's
# too (each Reflex shares its own, so they all converge). A boat sandbox
# goes through that Mac's own boat login when it has one; anything else is
# relayed through this Mac, the shell line quoted so all of it runs there.
# One that stopped connecting there (a sandbox resumed at another size is a
# new herdr-core) is added again; one this Mac no longer has goes.
mesh_sync() {
  _me=$(scutil --get LocalHostName 2>/dev/null || hostname -s)
  _boat=$(command -v boat 2>/dev/null || true)
  _ib=$(command -v instabox 2>/dev/null || true)
  hc machine ls --json > "$T/mine.json" 2>/dev/null || die "herdr-core isn't answering"
  for p in $(peers); do
    rsh "$p" "[ -d \"\$HOME/Library/Application Support/Reflex\" ]" >/dev/null 2>&1 || continue
    rsh "$p" 'export PATH="$HOME/.local/bin:$PATH"; hc machine ls --json' > "$T/theirs.json" 2>/dev/null || continue
    _from=$(rsh "$p" "cd \"$SHARED\" 2>/dev/null && grep -lx $(q "$_me") * 2>/dev/null; true" 2>/dev/null || true)
    _pb=$(peer_boat "$p")
    _pi=$(peer_instabox "$p")
    if [ -z "$_pb" ] && [ -n "$_boat" ] && boat status --check --no-update >/dev/null 2>&1; then
      give_boat "$p" "$_boat" && _pb=$(peer_boat "$p")
    fi
    ME="$_me" PEER="$p" PB="$_pb" BOAT="$_boat" PI="$_pi" IB="$_ib" FROM="$_from" perl -MJSON::PP -e '
      sub load { local $/; open my $f, "<", shift or return []; JSON::PP->new->decode(<$f>)->{machines} // [] }
      my @mine = @{ load($ARGV[0]) }; my @theirs = @{ load($ARGV[1]) };
      my %from = map { $_ => 1 } grep { length } split /\n/, $ENV{FROM};
      my ($peer) = grep { $_->{name} eq $ENV{PEER} } @mine;
      my ($back) = grep { lc($_->{host} // "") eq lc($ENV{ME}) && !$_->{temporary} } @theirs;
      my %theirs = map { $_->{name} => $_ } @theirs;
      my %hosts = map { (lc($_->{host} // "") => 1) } grep { $_->{state} eq "connected" } @theirs;
      my %mine = map { $_->{name} => 1 } @mine;
      for my $m (@mine) {
        next unless $m->{state} eq "connected";
        next if $m->{name} eq $ENV{PEER} || lc($m->{host} // "") eq lc($peer->{host} // "-");
        # (Shared with this Mac by another: that one shares it.)
        next if -e "$ENV{HOME}/Library/Application Support/Reflex/boat/shared/$m->{name}";
        my $t = $theirs{$m->{name}};
        # Recognize the direct provider behind a Reflex compression wrapper.
        my $target = $m->{target} // "";
        $target =~ s/^sh -c .* reflex-stream .*? (?=\S*(?:boat|instabox) ssh )//;
        my ($id) = $target =~ /^\S*boat ssh (bx_\w+)$/;
        my ($ib) = $target =~ /^\S*instabox ssh (m_\w+) --$/;
        # A sandbox it reaches through this Mac, now that it has a boat (or
        # instabox) login: directly (it stays reachable with this Mac off).
        my $own = $id ? $ENV{PB} : $ib ? $ENV{PI} : "";
        my $redo = $t && length $own && $from{$m->{name}} && ($t->{target} // "") =~ /\srelay$/;
        unless ($redo) {
          # Reached there already, short-lived and not yet marked: its Reflex
          # shows it once marked shared.
          if ($t && $t->{state} eq "connected" && $m->{temporary} && !$from{$m->{name}}) { print "mark\t$m->{name}\n"; next }
          next if $t && ($t->{state} eq "connected" || !$from{$m->{name}});
          next if !$t && $hosts{lc($m->{host} // "")};
        }
        my $via;
        if ($id) {
          if (length $ENV{PB}) { $via = "$ENV{PB} ssh $id" }
          elsif ($back && length $ENV{BOAT}) { $via = qq{sh -c '"'"'exec ssh -T -o BatchMode=yes $back->{name} $ENV{BOAT} ssh $id "\$(printf %q "\$1")"'"'"' relay} }
        } elsif ($ib) {
          if (length $ENV{PI}) { $via = "$ENV{PI} ssh $ib --" }
          elsif ($back && length $ENV{IB}) { $via = qq{sh -c '"'"'exec ssh -T -o BatchMode=yes $back->{name} $ENV{IB} ssh $ib -- "\$(printf %q "\$1")"'"'"' relay} }
        } elsif ($back && !$m->{via}) {
          $via = qq{sh -c '"'"'exec ssh -T -o BatchMode=yes $back->{name} "ssh -T -o BatchMode=yes $m->{target} \$(printf %q "\$(printf %q "\$1")")"'"'"' relay};
        }
        next unless $via;
        print join("\t", "add", $m->{name}, $via, $m->{temporary} ? "--temp" : ""), "\n";
      }
      for my $n (sort keys %from) { print "drop\t$n\n" unless $mine{$n} }
    ' "$T/mine.json" "$T/theirs.json" > "$T/plan"
    while IFS="$(printf '\t')" read -r _do _n _via _temp; do
      case $_do in
        add)
          # Let the receiving Mac resolve its own bundled helper path.
          case $_via in
            *"instabox ssh "*|*"boat ssh "*)
              case $_via in
                *" relay") ;;
                *) _wrapped=$(rsh "$p" "PATH=\"\$HOME/.local/bin:\$PATH\" reflex machine stream-via $(q "$_via")" 2>/dev/null || true)
                   [ -z "$_wrapped" ] || _via=$_wrapped ;;
              esac ;;
          esac
          rsh "$p" "export PATH=\"\$HOME/.local/bin:\$PATH\"; hc machine rm $(q "$_n") >/dev/null 2>&1; hc machine add --via $(q "$_via") --name $(q "$_n") $_temp --install --json >/dev/null 2>&1 && mkdir -p \"$SHARED\" && echo $(q "$_me") > \"$SHARED/\"$(q "$_n")" >/dev/null 2>&1 \
            && say "$p reaches $_n now" || say "couldn't share $_n with $p" ;;
        mark)
          rsh "$p" "mkdir -p \"$SHARED\" && echo $(q "$_me") > \"$SHARED/\"$(q "$_n")" >/dev/null 2>&1 && say "$p shows $_n now" || true ;;
        drop)
          rsh "$p" "export PATH=\"\$HOME/.local/bin:\$PATH\"; hc machine rm $(q "$_n") >/dev/null 2>&1; rm -f \"$SHARED/\"$(q "$_n")" >/dev/null 2>&1 \
            && say "$p no longer has $_n" || true ;;
      esac
    done < "$T/plan"
  done
}

# A machine gone from here (removed): gone from the Macs it was shared with.
machine_unshare() { # machine_unshare NAME
  _me=$(scutil --get LocalHostName 2>/dev/null || hostname -s)
  for p in $(peers); do
    rsh "$p" "export PATH=\"\$HOME/.local/bin:\$PATH\"; [ \"\$(cat \"$SHARED/\"$(q "$1") 2>/dev/null)\" = $(q "$_me") ] || exit 0; hc machine rm $(q "$1") >/dev/null 2>&1; rm -f \"$SHARED/\"$(q "$1")" >/dev/null 2>&1 || true
  done
}

machine_ls() {
  [ -d "$DIR/machines" ] || return 0
  for f in "$DIR/machines"/*; do
    [ -f "$f" ] || continue
    printf '%s\t%s\t%s\n' "$(basename "$f")" "$(sed -n 1p "$f")" "$(sed -n 2p "$f")"
  done
}

# Lanes
# -----
#
# One worktree, one box. A lead agent gives each piece of work a machine of
# its own instead of one more worktree beside its own: the work can't step on
# another's files, CPUs or memory, and the lead's machine stays light. A lane
# made from a clean Instabox box is a fork of it (its disks copied on its host in
# seconds: every repository, dependency and build already there, at the same
# paths). Other sources, including enrolled boxes, use a new box with the repository
# copied. It pauses itself after 10 idle minutes (instabox's own), costing
# only its disk, and resumes in seconds. What each box is lives on it
# (metadata reflex=lane and lane=NAME; ~/.reflex/lane says where its work
# came from), so any Mac, or an agent on any machine, finds the lanes.

LANE_MAX=${REFLEX_LANE_MAX:-10}
LANE_IDLE=${REFLEX_LANE_IDLE:-10m}

instabox_ok() { command -v instabox >/dev/null 2>&1 && INSTABOX_NO_UPDATE_CHECK=1 instabox whoami >/dev/null 2>&1; }

# The lanes instabox has, a line each: NAME, box id, state.
lane_list() {
  instabox ls --meta reflex=lane --json 2>/dev/null | perl -MJSON::PP -0777 -e '
    my $l = eval { JSON::PP->new->decode(<STDIN>) } // exit 1;
    $l = $l->{sandboxes} // $l->{machines} // [] if ref $l eq "HASH";
    for (@$l) { printf "%s\t%s\t%s\n", $_->{metadata}{lane} // $_->{name}, $_->{id}, $_->{state} }'
}

# The instabox box a machine is (id or box name), or nothing.
box_of() { # box_of MACHINE
  [ "$1" = . ] && return 1
  sandbox_info "$1" 2>/dev/null && [ "$_sp" = instabox ] && [ -n "$_sid" ] && { printf '%s' "$_sid"; return 0; }
  return 1
}

lane_name() {
  case $1 in ''|-*|*[!a-z0-9-]*) die "a lane's name is a-z, 0-9 and - (not \"$1\")" ;; esac
  [ ${#1} -le 26 ] || die "a lane's name is at most 26 characters"
}

lane_new() {
  _ln=${1:-}; [ $# -gt 0 ] && shift
  lane_name "$_ln"
  _lr="" _lb="" _lbase="" _lsz="" _desktop=0
  while [ $# -gt 0 ]; do
    case $1 in
      --repo) _lr=$2; shift 2 ;;
      --branch) _lb=$2; shift 2 ;;
      --base) _lbase=$2; shift 2 ;;
      --from) from_src "$2"; shift 2 ;;
      --desktop) _desktop=1; shift ;;
      --size) _lsz=$2; shift 2 ;;
      *) die "lane new: unknown $1" ;;
    esac
  done
  m=lane-$_ln
  lane_list > "$T/lanes" || die "instabox ls failed"
  ! cut -f1 "$T/lanes" | grep -qx "$_ln" || die "there's a lane $_ln already (reflex lane ls; a paused one comes back with reflex machine resume $m)"
  # (A cap on the boxes up at once, whoever asks: paused ones cost only disk.)
  _live=$(awk -F '\t' '$3 != "paused" && $3 != "suspended" && $3 != "stopped"' "$T/lanes" | wc -l | tr -d ' ')
  [ "$_live" -lt "$LANE_MAX" ] || die "$_live lanes are up already (at most $LANE_MAX: REFLEX_LANE_MAX); pause or remove one first"
  if [ -z "$_lr" ]; then [ "$SRC" = . ] || die "lane new --from $SRC: name the repository there (--repo DIR)"; _lr=$PWD; fi
  case $_lr in ("~") _lr=$S_HOME ;; ("~/"*) _lr="$S_HOME/${_lr#"~/"}" ;; esac
  [ "$SRC" = . ] && { _lr=$(cd "$_lr" 2>/dev/null && pwd -P) || die "no folder $_lr"; }
  # The repository there: its main folder, the commit to start from, and,
  # when DIR is a worktree of it, that worktree and its branch.
  _info=$(rsh "$SRC" "cd $(q "$_lr") && c=\$(git rev-parse --path-format=absolute --git-common-dir) && g=\$(git rev-parse --path-format=absolute --git-dir) &&
    printf '%s\n%s\n' \"\$(cd \"\$c/..\" && pwd -P)\" \"\$(git rev-parse --verify $(q "${_lbase:-HEAD}^{commit}"))\" &&
    if [ \"\$g\" != \"\$c\" ]; then printf '%s\n%s\n' \"\$(git rev-parse --show-toplevel)\" \"\$(git branch --show-current)\"; fi") \
    || die "no git repository at $_lr on $SRC (or no commit ${_lbase:-HEAD})"
  _top=$(printf '%s\n' "$_info" | sed -n 1p) _base=$(printf '%s\n' "$_info" | sed -n 2p)
  _wsrc=$(printf '%s\n' "$_info" | sed -n 3p) _wbr=$(printf '%s\n' "$_info" | sed -n 4p)
  # Its own worktree there (the repo-NAME beside the repository, on lane/NAME),
  # unless DIR is a worktree and no branch was named: then that one.
  if [ -n "$_wsrc" ] && [ -z "$_lb" ]; then _lb=$_wbr; else _wsrc=""; _lb=${_lb:-lane/$_ln}; fi
  [ -n "$_lb" ] || die "$_lr is a worktree on no branch: name one (--branch B)"
  _srcbox=$(box_of "$SRC" || true)
  # Always start desktop lanes from the fresh agent-browser default.
  if [ "$_desktop" = 1 ]; then _srcbox=""; fi
  if [ -n "$_srcbox" ] && ! clean_identity "$SRC"; then
    say "Using a clean sandbox and sync to avoid cloning credentials or machine identity"
    _srcbox=""
  fi
  if [ -n "$_srcbox" ]; then
    sz=$(instabox_size "$_lsz") || exit 1
    say "Forking $SRC ($_srcbox) as $m..."
    # shellcheck disable=SC2086
    out=$(instabox fork "$_srcbox" --name "$m" --json --auto-suspend "$LANE_IDLE" --meta reflex=lane --meta lane="$_ln" \
      --meta from="$SRC" $sz 2>&1) || {
      if printf '%s' "$out" | grep -q 'spec_not_allowed'; then
        out=$(instabox fork "$_srcbox" --name "$m" --json --meta reflex=lane --meta lane="$_ln" \
          --meta from="$SRC" $sz 2>&1) || die "instabox fork failed: $(printf '%s' "$out" | grep -o '"message": *"[^"]*"' | head -n 1)"
      else
        die "instabox fork failed: $(printf '%s' "$out" | grep -o '"message": *"[^"]*"' | head -n 1)"
      fi
    }
    id=$(printf '%s' "$out" | grep -o '"id": *"m_[a-z0-9]*"' | head -n 1 | grep -o 'm_[a-z0-9]*' || true)
    [ -n "$id" ] || die "instabox fork gave no box id: $(printf '%s' "$out" | tail -n 3)"
    # A copy of its source's disk, not of what makes the source itself: its
    # herdr-core (identity, kept terminals: they'd start the source's agents
    # here), the Macs holding it, its line home, its id and its time.
    instabox exec "$id" --timeout 120 -- sh -c 'systemctl --user stop "hc-serve-*.service" >/dev/null 2>&1
      rm -rf "$HOME/.local/state/herdr-core" "$HOME/.reflex/held" "$HOME/.reflex/bus" "$HOME/.reflex/id" "$HOME/.reflex/until" \
        "$HOME/.reflex/lane" "$HOME/.reflex/lane-fetched" "$HOME/.reflex/lane-start"; true' >/dev/null 2>&1 || say "couldn't clear $SRC's own state on $m"
    machine_join "$m" "$id" "instabox ssh $id --" "fork:$SRC" 600
    _rtop=$_top
    _wt=${_wsrc:-$(dirname "$_top")/$(basename "$_top")-$_ln}
  else
    _tm=""; PROVIDER=instabox template_field snapshot >/dev/null 2>&1 && _tm=--template
    if [ "$_desktop" = 1 ]; then _tm=""; fi
    ( machine_new --provider instabox $_tm ${_lsz:+--type "$_lsz"} --name "$m" --idle "$LANE_IDLE" --ttl 600 \
      --meta reflex=lane --meta lane="$_ln" --meta from="$SRC" ) >/dev/null || exit 1
    _rtop=$( ( sync "$m" "$_top" --from "$SRC" ) | tail -n 1) || die "copying $_top to $m failed"
    if [ -n "$_wsrc" ]; then
      _wt=$( ( sync "$m" "$_wsrc" --from "$SRC" ) | tail -n 1) || die "copying $_wsrc to $m failed"
    else
      _wt=$(dirname "$_rtop")/$(basename "$_rtop")-$_ln
    fi
  fi
  if [ -z "$_wsrc" ]; then
    # (On a fork the branch may be checked out in the source's worktree: a
    # copy nobody works in here.)
    rsh "$m" "cd $(q "$_rtop") && if git show-ref --verify -q $(q "refs/heads/$_lb"); then git worktree add -f $(q "$_wt") $(q "$_lb"); else git worktree add -b $(q "$_lb") $(q "$_wt") $(q "$_base"); fi" >&2 \
      || die "making the worktree on $m failed ($m is up: reflex lane rm $_ln --force)"
  fi
  perl -MJSON::PP -e 'print JSON::PP->new->canonical->encode({ name => $ARGV[0], from => $ARGV[1], repo => $ARGV[2],
      worktree => $ARGV[3], branch => $ARGV[4], base => $ARGV[5], there => $ARGV[6], repo_there => $ARGV[7] }), "\n"' \
    "$_ln" "$SRC" "$_top" "$_wsrc" "$_lb" "$_base" "$_wt" "$_rtop" | rsh_in "$m" 'mkdir -p "$HOME/.reflex" && cat > "$HOME/.reflex/lane"'
  # (How its repository is now: what it changes is told against this.)
  rsh "$m" "set -- $(q "$_rtop"); { $LANE_STATE; } > \"\$HOME/.reflex/lane-start\"" >/dev/null || die "recording lane-$_ln's start failed"
  if [ "$_desktop" = 1 ]; then
    say "Preparing the desktop on $m..."
    rsh "$m" 'python3 -I - provision' "$HERE/cua-worker.py" >&2 || die "driver setup failed on $m"
    rsh "$m" 'set -e
      export PATH="$HOME/.cargo/bin:$HOME/.local/bin:$PATH"
      if ! command -v voxl >/dev/null; then
        sudo -n apt-get -qq update
        sudo -n env DEBIAN_FRONTEND=noninteractive apt-get -qq install -y libx264-dev libopus-dev libyuv-dev libx11-dev libxfixes-dev libxdamage-dev libxrandr-dev libxtst-dev libxi-dev libxext-dev libpulse-dev libclang-dev clang esbuild pkg-config
        cargo install --locked voxl-server
      fi' >&2 || die "desktop streaming setup failed on $m"
    say "Use reflex cua --on $m request and review it in Desktops."
  fi
  echo "$m"
  echo "$_wt"
}

# What a lane says it is (~/.reflex/lane), the lane back up first if it's
# paused or off.
# A lane is a box, not one worktree: its agent may start more there (a few
# agents, each in a worktree of its own, with hc run --on). What a lane
# changed is told against how its repository was when it was made
# (~/.reflex/lane-start): each branch's last commit, and what each worktree
# had uncommitted. ($1: the repository there.)
LANE_STATE='cd "$1" || exit 1
git for-each-ref --format="branch %(refname:short) %(objectname)" refs/heads
git worktree list --porcelain | sed -n "s/^worktree //p" | while IFS= read -r w; do
  [ -d "$w" ] || continue
  printf "dirty %s %s\n" "$(git -C "$w" status --porcelain 2>/dev/null | { sha256sum 2>/dev/null || shasum -a 256; } | cut -c1-16)" "$w"
done'
# What changed since: "branch NAME TIP" for each branch new or moved,
# "dirty PATH" for each worktree whose uncommitted changes are new (a clean
# one isn't), "fetched" or "pushed" after a branch once that's where it is.
LANE_CHANGES='s="$HOME/.reflex/lane-start" f="$HOME/.reflex/lane-fetched"; touch "$f"
clean=$(printf "" | { sha256sum 2>/dev/null || shasum -a 256; } | cut -c1-16)
('"$LANE_STATE"') | while read -r k a b; do
  case $k in
    branch) grep -qxF "branch $a $b" "$s" && continue
      w=""; grep -qxF "$a $b" "$f" && w=" fetched"
      [ -n "$w" ] || [ -z "$(git -C "$1" for-each-ref --contains "$b" refs/remotes | head -n 1)" ] || w=" pushed"
      echo "branch $a $b$w" ;;
    dirty) [ "$a" = "$clean" ] || grep -qxF "dirty $a $b" "$s" || echo "dirty $b" ;;
  esac
done'

# What a lane says it is (~/.reflex/lane), the lane back up first if it's
# paused or off.
lane_record() { # lane_record NAME
  connected "lane-$1" || { say "Resuming lane-$1..."; ( machine_resume "lane-$1" ) >/dev/null || die "lane-$1 didn't come back"; }
  rsh "lane-$1" 'cat "$HOME/.reflex/lane"' 2>/dev/null || die "lane-$1 isn't a lane (no ~/.reflex/lane there)"
}

# Every branch the lane made or moved, into the repository it came from (or
# M's): as a branch of the same name, or as lane-NAME/BRANCH when that one is
# checked out there or has moved on there too, to merge as a remote's.
lane_fetch() { # lane_fetch NAME [--into M]
  _ln=${1:-}; [ $# -gt 0 ] && shift; lane_name "$_ln"
  _into=""; [ "${1:-}" = --into ] && _into=${2:-}
  _rec=$(lane_record "$_ln")
  _rt=$(printf '%s' "$_rec" | jget repo_there) _from=$(printf '%s' "$_rec" | jget from) _repo=$(printf '%s' "$_rec" | jget repo)
  _into=${_into:-$_from}
  # (Another machine: the same ~ path there.)
  [ "$_into" = "$_from" ] || { from_src "$_from"; _repo=$(where "$_into" "$_repo"); }
  _ch=$(rsh "lane-$_ln" "set -- $(q "$_rt"); $LANE_CHANGES") || die "couldn't read lane-$_ln's branches"
  _brs=$(printf '%s\n' "$_ch" | awk '$1 == "branch" && $4 != "fetched" { print $2 }')
  printf '%s\n' "$_ch" | awk '$1 == "dirty" { print "  uncommitted (not fetched): " $2 }' >&2
  [ -n "$_brs" ] || { echo "lane $_ln has nothing new to fetch"; return 0; }
  # (One bundle: what the branches have that the repository had when the lane was made.)
  pull "lane-$_ln" "cd $(q "$_rt") && b=\$(mktemp) && git bundle create \"\$b\" $(printf '%s\n' "$_brs" | while read -r x; do printf '%s ' "$(q "refs/heads/$x")"; done) --not \$(awk '\$1 == \"branch\" { print \$3 }' \"\$HOME/.reflex/lane-start\") >/dev/null 2>&1 && cat \"\$b\"; s=\$?; rm -f \"\$b\"; exit \$s" "$T/lane.bundle"
  [ -s "$T/lane.bundle" ] || die "bundling lane-$_ln's branches failed"
  if [ "$_into" = . ]; then _bf=$T/lane.bundle
  else
    _gz=$(send "$_into" "$T/lane.bundle")
    _bf=$(rsh "$_into" "b=\$(mktemp) && gunzip -c $(q "$_gz") > \"\$b\" && rm -f $(q "$_gz") && printf %s \"\$b\"") || die "copying the bundle to $_into failed"
  fi
  _got=$(rsh "$_into" "cd $(q "$_repo") || exit 1
    for br in $(printf '%s\n' "$_brs" | while read -r x; do printf '%s ' "$(q "$x")"; done); do
      if ! git worktree list --porcelain | grep -qxF \"branch refs/heads/\$br\" && git fetch -q $(q "$_bf") \"refs/heads/\$br:refs/heads/\$br\" 2>/dev/null; then echo \"\$br \$br\"
      elif git fetch -q $(q "$_bf") \"+refs/heads/\$br:refs/remotes/lane-$_ln/\$br\"; then echo \"\$br lane-$_ln/\$br\"
      else echo \"\$br -\"; fi
    done
    [ $(q "$_into") = . ] || rm -f $(q "$_bf")") || die "fetching into $_repo on $_into failed"
  # (Fetched: marked on the lane, so lane rm knows that work is safe.)
  printf '%s\n' "$_ch" | awk '$1 == "branch" { print $2, $3 }' | while read -r b t; do
    printf '%s\n' "$_got" | grep -q "^$b [^-]" && printf '%s %s\n' "$b" "$t"
  done | rsh_in "lane-$_ln" 'cat >> "$HOME/.reflex/lane-fetched"' >/dev/null
  printf '%s\n' "$_got" | while read -r b r; do
    if [ "$r" = - ]; then echo "$b: fetching it failed"; else echo "$b from lane $_ln is $r in $_repo$([ "$_into" = . ] || echo " on $_into")"; fi
  done
}

# Gone, once nothing would go with it: no worktree there with new
# uncommitted changes, and every branch it made or moved fetched (lane
# fetch) or on a remote (pushed). --force: whatever is left.
lane_rm() { # lane_rm NAME [--force]
  _ln=${1:-}; [ $# -gt 0 ] && shift; lane_name "$_ln"
  _force=0; [ "${1:-}" = --force ] && _force=1
  m=lane-$_ln
  _lid=$(lane_list | awk -F '\t' -v n="$_ln" '$1 == n { print $2 }')
  [ -n "$_lid" ] || ours "$m" || die "no lane $_ln (reflex lane ls)"
  if [ $_force = 0 ]; then
    _rt=$(lane_record "$_ln" | jget repo_there)
    _left=$(rsh "$m" "set -- $(q "$_rt"); $LANE_CHANGES" | awk '
      $1 == "dirty" { print "uncommitted changes in " $2 }
      $1 == "branch" && $4 == "" { print $2 " not fetched or pushed" }') || die "couldn't check lane-$_ln's work"
    [ -z "$_left" ] || die "lane $_ln still has work ($(printf '%s\n' "$_left" | head -n 3 | paste -sd ';' - | sed 's/;/; /g')): reflex lane fetch $_ln, or reflex lane rm $_ln --force"
  fi
  if ours "$m"; then machine_rm "$m"; return; fi
  hc machine rm "$m" >/dev/null 2>&1 || true
  delete_sandbox "$_lid" || die "deleting $_lid failed: delete it with instabox rm"
  echo "removed $m ($_lid)"
}

lane_home() { # lane_home SUB ARGS...
  _hs=$1; shift
  _n=$#
  while [ $_n -gt 0 ]; do
    a=$1; shift; _n=$((_n - 1))
    case $a in --force) die "lane rm --force only from a Mac: it can lose work" ;; esac
    set -- "$@" "$a"
    if [ "$a" = --repo ] && [ $_n -gt 0 ]; then
      r=$1; shift; _n=$((_n - 1)); r=$(cd "$r" 2>/dev/null && pwd -P) || die "no folder $r"; set -- "$@" "$r"
    fi
  done
  [ "$_hs" = new ] && { case " $* " in *" --repo "*) ;; *) set -- "$@" --repo "$(git rev-parse --show-toplevel 2>/dev/null || pwd -P)" ;; esac; }
  ask_home lane 1800 -- "$_hs" "$@"
}

lane() {
  _sub=${1:-}; [ $# -gt 0 ] && shift
  case $_sub in new|ls|fetch|rm) ;; *) die "lane new NAME [--desktop] [--repo DIR] [--branch B] [--base REF] [--from M] [--size VxG] | ls | fetch NAME [--into M] | rm NAME [--force]" ;; esac
  instabox_ok || { lane_home "$_sub" "$@"; return; }
  case $_sub in
    new) lane_new "$@" ;;
    ls) lane_list | while IFS="$(printf '\t')" read -r _n _i _s; do printf '%s\tlane-%s\t%s\n' "$_n" "$_n" "$_s"; done ;;
    fetch) lane_fetch "$@" ;;
    rm) lane_rm "$@" ;;
  esac
}

# Files
# -----

sync() {
  m=$1; shift
  d="" includes="" missing=0
  while [ $# -gt 0 ]; do
    case $1 in
      --include) [ $# -ge 2 ] || die "sync: --include needs a path"; includes="$includes
$2"; shift 2 ;;
      --if-missing) missing=1; shift ;;
      --from) [ $# -ge 2 ] || die "sync: --from needs a machine"; from_src "$2"; shift 2 ;;
      -*) die "sync: unknown $1" ;;
      *) d=$1; shift ;;
    esac
  done
  if [ "$SRC" = . ]; then
    d=$(cd "${d:-$PWD}" && pwd -P)
    top=$(git -C "$d" rev-parse --show-toplevel 2>/dev/null || printf '%s' "$d")
  else
    [ -n "$d" ] || die "sync --from $SRC: name the folder there"
    # ~/x (or this Mac's home) is ~/x there.
    case $d in ("~") d=$S_HOME ;; ("~/"*) d="$S_HOME/${d#"~/"}" ;; ("$HOME") d=$S_HOME ;; ("$HOME"/*) d="$S_HOME/${d#"$HOME"/}" ;; esac
    top=$(rsh "$SRC" "cd $(q "$d") && { git rev-parse --show-toplevel 2>/dev/null || pwd -P; }") || die "no folder $d on $SRC"
  fi
  dest=$(where "$m" "$top")
  if [ $missing = 1 ] && rsh "$m" "[ -d $(q "$dest") ]" >/dev/null; then echo "$dest"; return 0; fi
  say "Copying $SRC:$top to $m:$dest..."
  # Ignored files you named: relative to the project, or a path in it.
  extra=$(printf '%s\n' "$includes" | while IFS= read -r i; do
    [ -n "$i" ] || continue
    case $i in ("$top"/*) printf '%s\n' "${i#"$top"/}" ;; (/*) die "sync: $i isn't in $top" ;; (*) printf '%s\n' "$i" ;; esac
  done) || exit 1
  if [ "$SRC" = . ] && [ -n "$extra" ]; then
    printf '%s\n' "$extra" | while IFS= read -r i; do [ -e "$top/$i" ] || die "sync: no $i in $top"; done || exit 1
  fi
  # The project as git sees it (tracked, untracked, .git), and those.
  inc=$(printf '%s\n' "$extra" | while IFS= read -r i; do [ -z "$i" ] || printf "printf '%%s\\\\0' %s; " "$(q "$i")"; done)
  pull "$SRC" "cd $(q "$top") && export COPYFILE_DISABLE=1 && if git rev-parse --git-dir >/dev/null 2>&1; then { git ls-files -co --exclude-standard -z; printf '.git\\0'; $inc } | tar $TARF --null -T - -cf - 2>/dev/null; else tar $TARF --exclude node_modules --exclude .DS_Store -cf - . 2>/dev/null; fi" "$T/tree.tar"
  unpack "$m" "$T/tree.tar" "$dest"
  fixgit "$m" "$dest"
  echo "$dest"
}

# Git names folders by path in a few small files: a worktree's .git, the
# repository's list of its worktrees, a submodule's alternates (where its
# objects are) and remotes, in the project and any repository inside it.
# Those paths there.
fixgit() { # fixgit MACHINE DEST
  rsh "$1" "cd $(q "$2") || exit 0
    find . -name node_modules -prune -o -name .git -print | while IFS= read -r g; do
      if [ -f \"\$g\" ]; then echo \"\$g\"
      else find \"\$g\" \\( -name gitdir -o -name alternates -o -name config -o -name commondir \\) -type f -size -64k; fi
    done |
      while IFS= read -r f; do grep -qE $(q "$S_HOME/|/private/tmp/") \"\$f\" && perl -pi -e $(q "$(repath "$1")") \"\$f\"; done; true" >/dev/null
}

# Anything, as it is: each file or folder to the same path there.
copy() {
  m=$1; shift
  paths=""
  while [ $# -gt 0 ]; do
    case $1 in
      --from) [ $# -ge 2 ] || die "copy: --from needs a machine"; from_src "$2"; shift 2 ;;
      *) paths="$paths
$1"; shift ;;
    esac
  done
  [ -n "$paths" ] || die "copy MACHINE PATH... [--from SRC]"
  printf '%s\n' "$paths" | while IFS= read -r p; do
    [ -n "$p" ] || continue
    case $p in ("~") p=$S_HOME ;; ("~/"*) p="$S_HOME/${p#"~/"}" ;; esac
    [ "$SRC" = . ] || case $p in ("$HOME") p=$S_HOME ;; ("$HOME"/*) p="$S_HOME/${p#"$HOME"/}" ;; esac
    if [ "$SRC" = . ]; then
      [ -e "$p" ] || die "copy: no $p"
      a=$(cd "$(dirname "$p")" && pwd -P)/$(basename "$p")
    else
      a=$(rsh "$SRC" "[ -e $(q "$p") ] && cd \"\$(dirname $(q "$p"))\" && printf '%s/%s' \"\$(pwd -P)\" \"\$(basename $(q "$p"))\"") || die "copy: no $p on $SRC"
    fi
    dest=$(where "$m" "$a")
    say "Copying $SRC:$a to $m:$dest..."
    pull "$SRC" "cd \"\$(dirname $(q "$a"))\" && COPYFILE_DISABLE=1 tar $TARF --exclude .DS_Store -cf - \"\$(basename $(q "$a"))\"" "$T/copy.tar"
    unpack "$m" "$T/copy.tar" "$(dirname "$dest")"
    echo "$dest"
  done
}

# A local file to a new temp file there, gzipped; its path there. In
# pieces: hc takes at most 8 MB on stdin.
send() {
  if [ "${3:-}" = gzip ]; then cat "$2" > "$T/send.gz"
  else gzip -c "$2" > "$T/send.gz"; fi
  _sr=$(rsh "$1" 'mktemp "${TMPDIR:-/tmp}/reflex.XXXXXX"') || die "can't reach $1"
  rm -f "$T"/piece.*
  split -b 7000000 "$T/send.gz" "$T/piece."
  for _c in "$T"/piece.*; do
    [ -f "$_c" ] || continue
    rsh "$1" "cat >> $(q "$_sr")" "$_c" >/dev/null || die "copying to $1 failed"
  done
  rm -f "$T"/piece.* "$T/send.gz"
  printf '%s' "$_sr"
}

put() { # put MACHINE LOCAL REL: the file as ~/REL there, readable only by you
  _pr=$(send "$1" "$2")
  rsh "$1" "umask 077; mkdir -p \"\$HOME\"/$(q "$(dirname "$3")") && gunzip -c $(q "$_pr") > \"\$HOME\"/$(q "$3"); s=\$?; rm -f $(q "$_pr"); exit \$s" >/dev/null
}

# A tarball made here, unpacked in DEST there.
unpack() { # unpack MACHINE TARBALL DEST
  _ur=$(send "$1" "$2")
  # (GNU tar's warnings about macOS headers aside; macOS's tar has no such flag.)
  rsh "$1" "mkdir -p $(q "$3") && w=\$(tar --version 2>/dev/null | grep -q GNU && echo --warning=no-unknown-keyword); gunzip -c $(q "$_ur") | { tar \$w -xf - -C $(q "$3") 2>/dev/null || true; }; rm -f $(q "$_ur")" >/dev/null
}

creds() {
  m=$1; shift
  claude=0 any=0
  for a in "$@"; do
    case $a in --claude) claude=1 ;; --any) any=1 ;; *) die "creds: unknown $a" ;; esac
  done
  ours "$m" || [ $any = 1 ] || die "$m isn't a machine Reflex made: pass --any once the user says to copy their logins there"
  ours "$m" && PROVIDER=$(provider_of_id "$(boat_id "$m")")
  # (boat gives a sandbox Claude's login; an instabox box has none: this
  # Mac's, unless cswap's accounts go there below.)
  [ "$PROVIDER" = instabox ] && ours "$m" && ! command -v cswap >/dev/null 2>&1 && claude=1
  rh=$(remote_home "$m")
  copied=""
  # The harnesses' logins, and the files the template's manifest calls
  # secret (an extension's key file): never in the template, copied to each.
  extra=$(template_field manifest secrets 2>/dev/null | perl -MJSON::PP -0777 -ne 'print join "\n", @{decode_json($_)}' 2>/dev/null || true)
  # (A login reflex-keys holds isn't copied: copies of one refresh token log
  # each other out. The holder pushes it there instead, below.)
  held() { [ -f "$HOME/.reflex/keys/profiles/$1.json" ]; }
  pushed=""
  for rel in .pi/agent/auth.json .codex/auth.json .mcporter/credentials.json $(printf '%s\n' "$extra" | sed -n 's#^~/##p'); do
    case $rel in
      .pi/agent/auth.json) if held pi || held pi-fabric; then held pi && pushed="$pushed pi"; held pi-fabric && pushed="$pushed pi-fabric"; continue; fi ;;
      .codex/auth.json) held codex && { pushed="$pushed codex"; continue; } ;;
    esac
    if [ -f "$HOME/$rel" ]; then
      put "$m" "$HOME/$rel" "$rel"
    elif [ -d "$HOME/$rel" ]; then   # a folder: as it is, yours alone there
      COPYFILE_DISABLE=1 tar -C "$(dirname "$HOME/$rel")" --no-mac-metadata --no-xattrs -cf "$T/secret.tar" "$(basename "$rel")"
      _sd="$rh/$(dirname "$rel")"
      _sr=$(send "$m" "$T/secret.tar")
      rsh "$m" "umask 077; mkdir -p $(q "$_sd") && gunzip -c $(q "$_sr") | tar -xf - -C $(q "$_sd"); s=\$?; rm -f $(q "$_sr"); exit \$s" >/dev/null || die "copying ~/$rel to $m failed"
    else
      continue
    fi
    copied="$copied $rel"
  done
  # boat's own login, the account's (the sandbox's token sees only that
  # sandbox) lets Boat reach your images and machines.
  # The sandbox's token stays beside it.
  bc="$HOME/Library/Application Support/ascii/boat/config.json"
  if [ -f "$bc" ] && ours "$m"; then
    rsh "$m" 'c="$HOME/.config/ascii/boat"; [ -f "$c/config.json" ] && [ ! -f "$c/sandbox.json" ] && cp -p "$c/config.json" "$c/sandbox.json"; true' >/dev/null
    put "$m" "$bc" .config/ascii/boat/config.json
    copied="$copied .config/ascii/boat/config.json"
  fi
  # Claude accounts kept with cswap (claude-swap): installed there, the
  # accounts imported (export file readable only by you, gone after), and
  # claude there takes cswap's account rather than boat's injected login.
  if command -v cswap >/dev/null 2>&1 && ours "$m"; then
    # (The account active here, active there too.)
    _ca=$(cswap status --json 2>/dev/null | jget active number 2>/dev/null || true)
    if (umask 077; cswap export "$T/cswap.json" >/dev/null 2>&1); then
      put "$m" "$T/cswap.json" .reflex/cswap.json
      rm -f "$T/cswap.json"
      rsh "$m" 'export PATH="$HOME/.local/bin:$PATH"
        command -v cswap >/dev/null || uv tool install claude-swap >/dev/null 2>&1 || { rm -f "$HOME/.reflex/cswap.json"; exit 4; }
        cswap import "$HOME/.reflex/cswap.json" </dev/null >/dev/null 2>&1; s=$?
        [ -n "'"$_ca"'" ] && cswap switch '"$_ca"' </dev/null >/dev/null 2>&1
        rm -f "$HOME/.reflex/cswap.json"
        line="[ -f \"\$HOME/.reflex/cswap\" ] && unset CLAUDE_CODE_OAUTH_TOKEN"
        for f in .bashrc .profile .zshrc; do [ -f "$HOME/$f" ] || [ $f = .profile ] || continue; grep -qF "$line" "$HOME/$f" 2>/dev/null || printf "%s\n" "$line" >> "$HOME/$f"; done
        : > "$HOME/.reflex/cswap"
        exit $s' >/dev/null || say "cswap's accounts didn't import on $m"
      copied="$copied cswap"
    fi
  fi
  # mcporter's servers name their commands by path: ~ here is ~ there.
  if [ -f "$HOME/.mcporter/mcporter.json" ]; then
    sed "s#$HOME/#$rh/#g" "$HOME/.mcporter/mcporter.json" > "$T/mcporter.json"
    put "$m" "$T/mcporter.json" .mcporter/mcporter.json
    copied="$copied .mcporter/mcporter.json"
  fi
  [ $claude = 1 ] && held claude && { claude=0; pushed="$pushed claude"; }
  if [ -n "$pushed" ]; then
    keys_send "$m"
    command -v reflex-keys >/dev/null 2>&1 && reflex-keys tick --quiet >/dev/null 2>&1 || say "reflex-keys couldn't push$pushed to $m yet; its next run will"
    copied="$copied (held:$pushed)"
  fi
  if [ $claude = 1 ]; then
    tmp="$T/claude.json"
    if security find-generic-password -s "Claude Code-credentials" -w > "$tmp" 2>/dev/null; then
      put "$m" "$tmp" .claude/.credentials.json
      copied="$copied .claude/.credentials.json"
    else
      say "Claude's login isn't readable from the Keychain: claude there uses boat's"
    fi
  fi
  # A machine with your logins never becomes a template.
  printf '%s\n' $copied | rsh_in "$m" 'mkdir -p "$HOME/.reflex" && cat > "$HOME/.reflex/creds"'
  echo "copied:${copied:- nothing}"
}

# Sessions
# --------

claude_dir() { printf '%s' "$1" | sed -e 's#[/.]#-#g'; }
pi_dir() { printf -- '--%s--' "$(printf '%s' "$1" | sed -e 's#^/##' -e 's#/#-#g')"; }

# Only the cwd fields: a transcript's text is left alone (Claude signs its
# thinking, and a changed byte there fails the resume).
# Every cwd under ~ (the agent may have worked in other folders too).
recwd() { OLD=$1 NEW=$2 perl -pe 's/"cwd":"\Q$ENV{OLD}\E(?=["\/])/"cwd":"$ENV{NEW}/g'; }

# What a session sent to a machine already: Reflex copies a session while
# the agent is still where it is (which can take minutes) and again once
# it's closed, when only what it wrote since goes.
sent() { printf '%s/sent/%s/%s' "$DIR" "$1" "$(printf '%s' "$SRC:$2" | tr '/' '_')"; }

# Perl on SRC (every Mac and Linux has it).
src_perl() { # src_perl SCRIPT ARGS...
  _sp=$1; shift
  if [ "$SRC" = . ]; then perl -e "$_sp" "$@"; else
    _sa=""; for _x in "$@"; do _sa="$_sa $(q "$_x")"; done
    rsh "$SRC" "perl -e $(q "$_sp")$_sa"
  fi
}
# Where the last whole line of FILE ends, in bytes.
line_end() {
  src_perl 'open F, "<", $ARGV[0] or die; my $s = -s F; my $b = $s < 65536 ? $s : 65536;
    seek F, $s - $b, 0; read F, my $t, $b; my $i = rindex($t, "\n"); print $i < 0 ? 0 : $s - $b + $i + 1' "$1"
}
# The 4 KB of FILE before OFFSET, hashed: the part sent is unchanged.
before() {
  src_perl 'use Digest::SHA qw(sha256_hex); open F, "<", $ARGV[0] or die; my $o = $ARGV[1]; my $b = $o < 4096 ? $o : 4096;
    seek F, $o - $b, 0; read F, my $t, $b; print sha256_hex($t)' "$1" "$2"
}
# LEN bytes of FILE from FROM (0-based), into OUT here.
src_range() { # src_range FILE FROM LEN OUT
  pull "$SRC" "tail -c +$(($2 + 1)) $(q "$1") | head -c $3" "$4"
}

# A transcript (it only grows) as ~/REL there, cwd fields mapped: whole the
# first time, then the lines added since.
send_log() { # send_log MACHINE FILE REL
  _ls=$(sent "$1" "$3")
  _le=$(line_end "$2")
  _lf=0 _lz=0
  if [ -f "$_ls" ]; then
    _lo=$(sed -n 1p "$_ls")
    [ "$_lo" -le "$_le" ] && [ "$(before "$2" "$_lo")" = "$(sed -n 2p "$_ls")" ] && _lf=$_lo _lz=$(sed -n 3p "$_ls")
  fi
  _lh=$(remote_home "$1")
  if [ "$_lf" -gt 0 ]; then
    src_range "$2" "$_lf" "$((_le - _lf))" "$T/raw"
    recwd "$S_HOME" "$_lh" < "$T/raw" > "$T/log"
    _ln=$(wc -c < "$T/log" | tr -d ' ')
    _lr=$(send "$1" "$T/log")
    # Only onto the copy as it was left: one gone or written to there since
    # (the session went on there) gets the whole of it, below.
    if rsh "$1" "f=\"\$HOME\"/$(q "$3"); [ -f \"\$f\" ] && [ \"\$(wc -c < \"\$f\")\" -eq $_lz ] || { rm -f $(q "$_lr"); exit 3; }; gunzip -c $(q "$_lr") >> \"\$f\"; s=\$?; rm -f $(q "$_lr"); exit \$s" >/dev/null; then
      _lz=$((_lz + _ln))
    else
      _lf=0
    fi
  fi
  if [ "$_lf" = 0 ]; then
    src_range "$2" 0 "$_le" "$T/raw"
    recwd "$S_HOME" "$_lh" < "$T/raw" > "$T/log"
    _lz=$(wc -c < "$T/log" | tr -d ' ')
    put "$1" "$T/log" "$3"
  fi
  rm -f "$T/raw" "$T/log"
  mkdir -p "$(dirname "$_ls")"
  printf '%s\n%s\n%s\n' "$_le" "$(before "$2" "$_le")" "$_lz" > "$_ls"
}

# A folder (PARENT/NAME, on SRC) into DEST there: whole the first time, then
# the files changed since (a minute's overlap: a few go twice, none missed).
send_dir() { # send_dir MACHINE PARENT NAME DEST
  rsh "$SRC" "[ -d $(q "$2/$3") ]" >/dev/null 2>&1 || return 0
  _ds=$(sent "$1" "$2/$3")
  _dn=$(date +%s)   # before the copy: what changes during it goes next time
  if [ -f "$_ds" ]; then
    _dm=$(( ($_dn - $(sed -n 1p "$_ds")) / 60 + 2 ))
    _dl="find $(q "$3") -type f -mmin -$_dm -print0"
  else
    _dl="printf '%s\\0' $(q "$3")"
  fi
  pull "$SRC" "cd $(q "$2") && n=\$($_dl | tr -cd '\\0' | wc -c) && [ \$n -gt 0 ] && $_dl | COPYFILE_DISABLE=1 tar $TARF --null -T - -cf - || true" "$T/dir.tar"
  [ -s "$T/dir.tar" ] && unpack "$1" "$T/dir.tar" "$4"
  rm -f "$T/dir.tar"
  mkdir -p "$(dirname "$_ds")"
  echo "$_dn" > "$_ds"
}

# The Reflex a session's machine answers to (reflex home), and where its
# files came from, as that Reflex names it.
mark_home() { # mark_home MACHINE
  printf '{"home":"%s","origin":"%s"}\n' "$(self_id)" "$SRC" | rsh_in "$1" 'mkdir -p "$HOME/.reflex" && cat > "$HOME/.reflex/home"'
}

session() {
  m=$1 kind=$2 id=$3 cwd=$4 sprof=
  shift 4
  while [ $# -gt 0 ]; do
    case $1 in --from) from_src "$2"; shift 2 ;; --profile) sprof=$2; shift 2 ;; *) die "session: unknown $1" ;; esac
  done
  case $sprof in *[!a-z0-9._-]*|.*) die "session: no profile $sprof" ;; esac
  # The harness's folder, under the home on both sides: yours, or the
  # profile's (`reflex profile`), which keeps the session in the same one there.
  case $kind:$sprof in
    claude:) hb=.claude ;; codex:) hb=.codex ;; pi:|pi-fabric:) hb=.pi/agent ;;
    *) hb=".reflex/profiles/$kind/$sprof/$kind" ;;
  esac
  rcwd=$(where "$m" "$cwd")
  rsh "$m" "mkdir -p $(q "$rcwd")" >/dev/null
  case $kind in
    claude)
      f="$S_HOME/$hb/projects/$(claude_dir "$cwd")/$id.jsonl"
      rsh "$SRC" "[ -f $(q "$f") ]" >/dev/null 2>&1 || die "no claude${sprof:+[$sprof]} session $id for $cwd on $SRC"
      rel="$hb/projects/$(claude_dir "$rcwd")"
      send_log "$m" "$f" "$rel/$id.jsonl"
      # Its subagents' transcripts and saved tool output, and Claude's
      # memory for the project.
      send_dir "$m" "$(dirname "$f")" "$id" "$(remote_home "$m")/$rel"
      send_dir "$m" "$(dirname "$f")" memory "$(remote_home "$m")/$rel"
      # Trusted there as it is here: no folder-trust question on resume.
      # (A profile's .claude.json is in its folder.)
      _cj='/.claude.json'; [ -n "$sprof" ] && _cj="/$hb/.claude.json"
      rsh "$m" "command -v node >/dev/null && node -e '
        const fs = require(\"fs\"), p = process.env.HOME + \"$_cj\";
        fs.mkdirSync(require(\"path\").dirname(p), { recursive: true });
        let j = {}; try { j = JSON.parse(fs.readFileSync(p, \"utf8\")) } catch {}
        j.projects = j.projects || {}; const d = process.argv[1];
        j.projects[d] = Object.assign(j.projects[d] || {}, { hasTrustDialogAccepted: true });
        j.hasCompletedOnboarding = true;
        fs.writeFileSync(p, JSON.stringify(j, null, 2));' $(q "$rcwd") || true" >/dev/null
      out=$id
      ;;
    pi|pi-fabric)
      case $id in
        /*) f=$id ;;
        *) f=$(rsh "$SRC" "ls -t $(q "$S_HOME/$hb/sessions/$(pi_dir "$cwd")")/*$(q "$id")*.jsonl 2>/dev/null | head -n 1") || f="" ;;
      esac
      [ -n "$f" ] && rsh "$SRC" "[ -f $(q "$f") ]" >/dev/null 2>&1 || die "no $kind session $id for $cwd on $SRC"
      rel="$hb/sessions/$(pi_dir "$rcwd")/$(basename "$f")"
      send_log "$m" "$f" "$rel"
      # A path names the file there; an id is the same id.
      case $id in /*) out="$(remote_home "$m")/$rel" ;; *) out=$id ;; esac
      ;;
    codex)
      f=$(rsh "$SRC" "find \"\$HOME\"/$(q "$hb/sessions") -name $(q "*$id*.jsonl") 2>/dev/null | head -n 1") || f=""
      [ -n "$f" ] || die "no codex session $id on $SRC"
      rel="$hb/sessions/${f#"$S_HOME/$hb/sessions/"}"
      send_log "$m" "$f" "$rel"
      out=$id
      ;;
    *) die "Reflex can't move a $kind session (claude, pi, pi-fabric and codex only)" ;;
  esac
  [ "$m" = . ] || mark_home "$m"
  printf '%s\t%s\n' "$rcwd" "$out"
}

# The template
# ------------

# Each service has its own template (a snapshot lives in one account).
template_file() { case $PROVIDER in instabox) echo "$DIR/template-instabox.json" ;; *) echo "$DIR/template.json" ;; esac; }
template_field() {
  [ -f "$(template_file)" ] || return 1
  jget "$@" < "$(template_file)"
}

# What a template input amounts to, hashed. A JSON file without what changes
# by itself (the model last picked, changelog and last-used markers, a
# device id, anything about tokens, logins or sessions); anything else as
# it is. (Version 2 of this; templates built before get a fresh baseline.)
DIGEST='
  use JSON::PP; use Digest::SHA qw(sha256_hex);
  my $volatile = qr/(token|secret|auth|login|session|device|changelog|^last|updated|^recent|history|^default(model|provider|thinking))/i;
  sub strip { my $v = shift;
    if (ref $v eq "HASH") { return { map { ($_ => strip($v->{$_})) } grep { $_ !~ $volatile } keys %$v } }
    if (ref $v eq "ARRAY") { return [ map { strip($_) } @$v ] }
    return $v }
  sub digest { my $p = shift; (my $f = $p) =~ s/^~/$ENV{HOME}/;
    open my $fh, "<", $f or return ""; local $/; binmode $fh; my $raw = <$fh>;
    if ($f =~ /\.json$/) { my $j = eval { JSON::PP->new->decode($raw) };
      return "j:" . sha256_hex(JSON::PP->new->utf8->canonical->encode(strip($j))) if ref $j eq "HASH" }
    return sha256_hex($raw) }'

hashes() { # the inputs' hashes, as JSON
  perl -e "$DIGEST"'
    my %h; $h{$_} = digest($_) for @ARGV;
    print JSON::PP->new->canonical->encode(\%h)' "$@"
}

snapshot() {
  m=$1 manifest=""
  [ "${2:-}" = --manifest ] && manifest=${3:-}
  [ -n "$manifest" ] && [ -f "$manifest" ] || die "snapshot: --manifest FILE (what you installed, the checks, the inputs)"
  ours "$m" || die "$m isn't a sandbox Reflex made"
  jget inputs < "$manifest" >/dev/null || die "the manifest has no \"inputs\" (the files here the setup was built from)"
  PROVIDER=$(provider_of_id "$(boat_id "$m")")
  clean_identity "$m" || die "Cannot verify $m is free of credentials, Link and Tailscale identity. Build a fresh template with machine new --no-link"
  id=$(boat_id "$m")
  # shellcheck disable=SC2046
  h=$(hashes $(jget inputs < "$manifest" | perl -MJSON::PP -0777 -e 'print join "\n", @{decode_json(<STDIN>)}'))
  out=$(perl -MJSON::PP -0777 -e '
    my $m = JSON::PP->new->decode(do { local $/; open my $f, "<", $ARGV[0] or die; <$f> });
    print JSON::PP->new->canonical->pretty->encode({ snapshot => $ARGV[1], sandbox => $ARGV[2],
      at => $ARGV[3], hashes => JSON::PP->new->decode($ARGV[4]), manifest => $m, hashing => 2 })' \
    "$manifest" "$TEMPLATE" "$id" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$h")
  printf '%s\n' "$out" | rsh_in "$m" 'mkdir -p "$HOME/.reflex" && cat > "$HOME/.reflex/template.json"'
  say "Saving $id as $TEMPLATE..."
  if [ "$PROVIDER" = instabox ]; then
    # (instabox names are one snapshot each: a new name, the old one after.)
    _old=$(template_field snapshot 2>/dev/null || true)
    _new="$TEMPLATE-$(date -u +%Y%m%d-%H%M%S)"
    instabox snapshot save "$id" --name "$_new" >&2 || die "instabox snapshot save failed"
    out=$(printf '%s' "$out" | perl -MJSON::PP -0777 -e 'my $t = JSON::PP->new->decode(<STDIN>); $t->{snapshot} = $ARGV[0]; print JSON::PP->new->canonical->pretty->encode($t)' "$_new")
    printf '%s\n' "$out" | rsh_in "$m" 'cat > "$HOME/.reflex/template.json"'
    mkdir -p "$DIR"
    printf '%s\n' "$out" > "$(template_file)"
    [ -n "$_old" ] && [ "$_old" != "$_new" ] && { instabox snapshot rm --yes "$_old" >/dev/null 2>&1 || say "the old template $_old is still there"; }
    echo "$_new"
    return
  fi
  boat snapshot --no-update "$id" "$TEMPLATE" >&2 || die "boat snapshot failed"
  mkdir -p "$DIR"
  printf '%s\n' "$out" > "$(template_file)"
  echo "$TEMPLATE"
}

# `--keep`: what's here now is what the template stands for (a change that
# doesn't matter to it).
template() {
  [ "${1:-}" = --provider ] && { PROVIDER=$2; shift 2; }
  [ -f "$(template_file)" ] || { [ "${1:-}" = --json ] && echo '{"state":"none"}' || echo "no template"; exit 2; }
  perl -e "$DIGEST"'
    my ($file, $arg) = @ARGV;
    my $t = JSON::PP->new->decode(do { local $/; open my $f, "<", $file or die; <$f> });
    my $keep = $arg eq "--keep";
    # Built before digests ignored what changes by itself: this is its baseline.
    $keep = 1 unless ($t->{hashing} // 1) >= 2;
    my @changed;
    for my $p (sort keys %{$t->{hashes}}) {
      my $now = digest($p);
      if ($keep) { $t->{hashes}{$p} = $now } elsif ($now ne $t->{hashes}{$p}) { push @changed, $p } }
    if ($keep) {
      $t->{hashing} = 2;
      open my $o, ">", "$file.tmp" or die; print $o JSON::PP->new->canonical->pretty->encode($t); close $o; rename "$file.tmp", $file;
    }
    my $state = @changed ? "stale" : "current";
    if ($arg eq "--json") {
      print JSON::PP->new->canonical->encode({ state => $state, snapshot => $t->{snapshot}, at => $t->{at}, changed => \@changed }), "\n";
    } else {
      print "$t->{snapshot}: $state (built $t->{at})\n"; print "  changed: $_\n" for @changed;
    }
    exit(@changed ? 1 : 0)' "$(template_file)" "${1:-}"
}

# Moving, and the line home
# ------------------------
#
# A session asks the Reflex that moved it (or, unanswered, any Reflex
# watching this machine) through a mailbox: ~/.reflex/bus/out/ID.json,
# answered in ~/.reflex/bus/in/ID.json. Reflex keeps a `bus listen` running
# on each machine over herdr-core's ssh line, so a request reaches it at
# once, from a sandbox behind NAT too.

BUS='$HOME/.reflex/bus'

self_id() {
  _f="$HOME/.reflex/id"
  if [ ! -s "$_f" ]; then
    mkdir -p "$HOME/.reflex"
    printf '%s-%s\n' "$(hostname -s 2>/dev/null || hostname)" "$(od -An -N4 -tx4 /dev/urandom | tr -d ' \n')" > "$_f"
  fi
  cat "$_f"
}

# Post a request (JSON from perl's args), wait for its answer, print it.
ask_home() { # ask_home OP WAIT_SECONDS KEY=VALUE... [-- LIST...]
  _op=$1 _wait=$2; shift 2
  export REFLEX_WAIT=$_wait
  _id="$(date +%s)-$$"
  mkdir -p "$HOME/.reflex/bus/out" "$HOME/.reflex/bus/in"
  perl -MJSON::PP -e '
    my %r = (op => shift, id => shift, pane => $ENV{HC_TERMINAL_ID} // "", cwd => $ENV{PWD} // "", at => time);
    $r{until} = time + $ENV{REFLEX_WAIT};
    my $h = eval { local $/; open my $f, "<", "$ENV{HOME}/.reflex/home" or die; JSON::PP->new->decode(<$f>) } // {};
    $r{home} = $h->{home} // ""; $r{origin} = $h->{origin} // "";
    my @list; my $l = 0;
    for (@ARGV) { if ($_ eq "--") { $l = 1; next } if ($l) { push @list, $_ } else { my ($k, $v) = split /=/, $_, 2; $r{$k} = $v } }
    $r{paths} = \@list if $l;
    print JSON::PP->new->canonical->encode(\%r), "\n"' "$_op" "$_id" "$@" > "$HOME/.reflex/bus/out/$_id.json.tmp"
  # A heartbeat while this waits: Reflex drops a request whose asker is gone
  # (stopped, interrupted), and an asker that stops takes its request along.
  mkdir -p "$HOME/.reflex/bus/alive"
  : > "$HOME/.reflex/bus/alive/$_id"
  trap 'rm -f "$HOME/.reflex/bus/out/'"$_id"'.json" "$HOME/.reflex/bus/alive/'"$_id"'" "$HOME/.reflex/bus/in/'"$_id"'.json"; rm -rf "$T"' EXIT
  trap 'exit 130' INT TERM HUP
  mv "$HOME/.reflex/bus/out/$_id.json.tmp" "$HOME/.reflex/bus/out/$_id.json"
  [ "$_wait" -gt 0 ] || { echo "$_id"; return 0; }
  _n=0
  until [ -f "$HOME/.reflex/bus/in/$_id.json" ]; do
    touch "$HOME/.reflex/bus/alive/$_id"
    _n=$((_n + 1))
    if [ $_n -gt "$_wait" ]; then
      rm -f "$HOME/.reflex/bus/out/$_id.json"
      die "no Reflex answered in $_wait s (is the Mac that moved this session awake, with Reflex running?)"
    fi
    sleep 1
  done
  _a="$HOME/.reflex/bus/in/$_id.json"
  jget message < "$_a" 2>/dev/null && echo
  jget output < "$_a" 2>/dev/null && echo || true
  _ok=$(jget ok < "$_a" 2>/dev/null || echo 0)
  # (A command's own exit code, when one ran.)
  _code=$(jget code < "$_a" 2>/dev/null || true)
  rm -f "$_a"
  [ -n "$_code" ] && return "$_code"
  [ "$_ok" = 1 ]
}

home() {
  # (--on NAME: that machine instead of the one this session came from, as
  # the answering Reflex names it; "here" is the Mac it runs on.)
  _on=""
  if [ "${1:-}" = --on ]; then [ $# -ge 2 ] || die "home --on NAME ..."; _on=$2; shift 2; fi
  case ${1:-} in
    fetch)
      shift; [ $# -gt 0 ] || die "home fetch PATH..."
      # Paths as they are where the files are: ~ for its home.
      _n=$#
      for p in "$@"; do
        case $p in "$HOME"/*) p="~/${p#"$HOME"/}" ;; esac
        set -- "$@" "$p"
      done
      shift "$_n"
      say "Asking Reflex for $*... (the user approves it there)"
      ask_home fetch 1800 on="$_on" -- "$@" ;;
    ls)
      shift; p=${1:-~}
      case $p in "$HOME"/*) p="~/${p#"$HOME"/}" ;; esac
      ask_home ls 600 on="$_on" -- "$p" ;;
    machines) ask_home machines 60 ;;
    run)
      # A shell line on the Mac this session came from (the user allows each
      # one there): its output and exit code come back.
      shift; _rc=$PWD _rt=120
      while [ $# -gt 0 ]; do
        case $1 in
          --cwd) _rc=$2; shift 2 ;;
          --timeout) _rt=$2; shift 2 ;;
          --) shift; break ;;
          *) break ;;
        esac
      done
      [ $# -gt 0 ] || die "home run [--cwd DIR] [--timeout SECONDS] COMMAND..."
      case $_rc in "$HOME") _rc="~" ;; "$HOME"/*) _rc="~/${_rc#"$HOME"/}" ;; esac
      say "Asking Reflex to run that... (the user allows it there)"
      ask_home run $((1800 + _rt)) on="$_on" command="$*" dir="$_rc" timeout="$_rt" ;;
    *) die "home [--on NAME] fetch PATH... | ls PATH | run COMMAND | machines" ;;
  esac
}

# The agent says where, and what its work needs besides this project
# (other repositories, files, folders): Reflex copies them from wherever
# this machine is, through itself, then moves the session.
move() {
  [ "${1:-}" = self ] || die "move self --to MACHINE [PATH...]"
  [ "${2:-}" = --to ] && [ -n "${3:-}" ] || die "move self --to MACHINE [PATH...]"
  [ -n "${HC_TERMINAL_ID:-}" ] || die "not in a herdr-core terminal (no HC_TERMINAL_ID): Reflex can't tell which session to move"
  to=$3; shift 3
  _n=$#
  for p in "$@"; do
    [ -e "$p" ] || die "no $p here"
    p=$(cd "$(dirname "$p")" && pwd -P)/$(basename "$p")
    set -- "$@" "$p"
  done
  shift "$_n"
  # (Reflex says at once whether it knows the machine.)
  ask_home move 60 to="$to" -- "$@"
}

# What an agent said its work needs: a repository as git sees it (sync),
# anything else as it is (copy), each to the same path there.
bring() { # bring MACHINE PATH... [--from SRC]
  m=$1; shift
  _bf=. _bl=""
  while [ $# -gt 0 ]; do
    case $1 in --from) _bf=$2; shift 2 ;; *) _bl="$_bl
$1"; shift ;; esac
  done
  printf '%s\n' "$_bl" | while IFS= read -r p; do
    [ -n "$p" ] || continue
    if [ "$_bf" = . ]; then
      case $p in /*) ;; *) p="$PWD/$p" ;; esac
    else
      from_src "$_bf"
      case $p in ("~/"*) p="$S_HOME/${p#"~/"}" ;; ("$HOME"/*) p="$S_HOME/${p#"$HOME"/}" ;; esac
    fi
    if rsh "$_bf" "[ -e $(q "$p")/.git ]" >/dev/null 2>&1; then
      ( sync "$m" "$p" --from "$_bf" )
    else
      ( copy "$m" "$p" --from "$_bf" )
    fi
  done
}

# A shell line on SRC (a login shell, in DIR when it's there), its output
# (stdout and stderr) and exit code; ended after SECONDS.
run_at() { # run_at [--from SRC] [--cwd DIR] [--timeout SECONDS] -- COMMAND
  _wd="~" _wt=120
  while [ $# -gt 0 ]; do
    case $1 in
      --from) from_src "$2"; shift 2 ;;
      --cwd) _wd=$2; shift 2 ;;
      --timeout) _wt=$2; shift 2 ;;
      --) shift; break ;;
      *) break ;;
    esac
  done
  case $_wd in ("~") _wd=$S_HOME ;; ("~/"*) _wd="$S_HOME/${_wd#"~/"}" ;; esac
  _wl="cd $(q "$_wd") 2>/dev/null || cd; $*"
  if [ "$SRC" = . ]; then
    perl -e 'alarm shift; exec @ARGV' "$_wt" sh -lc "$_wl" 2>&1
  else
    [ "$_wt" -le 600 ] || _wt=600
    hc exec --on "$SRC" --timeout "$_wt" -- sh -lc "$_wl" 2>&1
  fi
}

# What's in a folder (or a file's details), where it is.
list() { # list PATH [--from SRC]
  p=${1:-~}; shift || true
  [ "${1:-}" = --from ] && from_src "$2"
  case $p in ("~") p=$S_HOME ;; ("~/"*) p="$S_HOME/${p#"~/"}" ;; esac
  rsh "$SRC" "ls -lAh $(q "$p")"
}

# Reflex's side: wait (up to SECONDS) for requests on MACHINE and print
# each as a JSON line, leaving it there: Reflex claims one (bus claim) before
# it answers, so a listener whose Reflex quit takes nothing with it. Its own, one that names no Reflex (the
# machine's own Reflex first: others wait 5 s), or any nobody took in 20 s.
bus_listen() { # bus_listen MACHINE [SECONDS]
  _wait=5; [ "$1" = . ] && _wait=0
  rsh "$1" "d=$BUS; mkdir -p \"\$d/out\" \"\$d/in\" \"\$d/taken\"; me=$(q "$(self_id)"); i=0
    age() { echo \$(( \$(date +%s) - \$(stat -c %Y \"\$1\" 2>/dev/null || stat -f %m \"\$1\") )); }
    # (Taken by a Reflex that went away before answering: again.)
    for f in \"\$d\"/taken/*.json; do [ -f \"\$f\" ] && [ ! -f \"\$d/in/\$(basename \"\$f\")\" ] && [ \$(age \"\$f\") -gt 1800 ] && mv \"\$f\" \"\$d/out/\"; done
    # A killed computer-use client may leave a private payload behind.
    for f in \"\$d\"/alive/*.cua; do [ -f \"\$f\" ] && [ \$(age \"\$f\") -gt 300 ] && rm -f \"\$f\"; done
    # Answers nobody read (the asker had gone) and stale claims: away.
    for f in \"\$d\"/in/*.json \"\$d\"/in/.json; do [ -f \"\$f\" ] && [ \$(age \"\$f\") -gt 600 ] && rm -f \"\$f\"; done
    for f in \"\$d\"/taken/*.json; do [ -f \"\$f\" ] && [ \$(age \"\$f\") -gt 86400 ] && rm -f \"\$f\"; done
    mkdir -p \"\$d/alive\"
    while [ \$i -lt ${2:-240} ]; do
      got=''
      for f in \"\$d\"/out/*.json; do
        [ -f \"\$f\" ] || continue
        # Its asker gone (no heartbeat for 15 s; none at all from an older
        # reflex, past 30 minutes): nobody to answer.
        n=\$(basename \"\$f\" .json); a=\"\$d/alive/\$n\"
        if { [ -f \"\$a\" ] && [ \$(age \"\$a\") -gt 15 ]; } || { [ ! -f \"\$a\" ] && [ \$(age \"\$f\") -gt 1800 ]; }; then rm -f \"\$f\" \"\$a\"; continue; fi
        if grep -q \"\\\"home\\\":\\\"\$me\\\"\" \"\$f\" || { grep -q '\"home\":\"\"' \"\$f\" && [ \$(age \"\$f\") -ge $_wait ]; } || [ \$(age \"\$f\") -gt 20 ]; then
          cat \"\$f\" && got=1
        fi
      done
      [ -n \"\$got\" ] && exit 0
      sleep 1; i=\$((i + 1))
    done; exit 0"
}

# Whether the session that asked ID still waits (its heartbeat fresh).
bus_alive() { # bus_alive MACHINE ID
  rsh "$1" "a=$BUS/alive/$2; [ -f \"\$a\" ] && [ \$(( \$(date +%s) - \$(stat -c %Y \"\$a\" 2>/dev/null || stat -f %m \"\$a\") )) -le 15 ]" >/dev/null
}

# Request ID is this Reflex's to answer (exit 1: another took it).
bus_claim() { # bus_claim MACHINE ID
  rsh "$1" "d=$BUS; mkdir -p \"\$d/taken\" && mv \"\$d/out/$2.json\" \"\$d/taken/$2.json\" 2>/dev/null" >/dev/null
}

# The answer to request ID (JSON, as an argument or on stdin), where it was asked.
bus_reply() { # bus_reply MACHINE ID [JSON]
  if [ $# -ge 3 ]; then printf '%s\n' "$3" | bus_reply "$1" "$2"; return; fi
  rsh_in "$1" "d=$BUS; mkdir -p \"\$d/in\" && cat > \"\$d/in/$2.json.tmp\" && mv \"\$d/in/$2.json.tmp\" \"\$d/in/$2.json\" && rm -f \"\$d/taken/$2.json\""
}

bus() {
  case ${1:-} in
    listen) shift; bus_listen "$@" ;;
    reply) shift; bus_reply "$@" ;;
    claim) shift; bus_claim "$@" ;;
    alive) shift; bus_alive "$@" ;;
    *) die "bus listen MACHINE [SECONDS] | bus reply MACHINE ID" ;;
  esac
}

# Setup
# -----

skill_src() {
  for s in "$HERE/../skills/reflex/SKILL.md" "$HERE/../integrations/skills/reflex/SKILL.md"; do
    [ -f "$s" ] && { printf '%s' "$s"; return; }
  done
  die "the reflex skill isn't next to this script"
}

skill() {
  [ "${1:-}" = install ] || die "skill install [--on MACHINE]"
  src=$(skill_src)
  if [ "${2:-}" = --on ]; then
    m=$3
    # Send the guides once, then install the entrypoint last on each harness.
    (cd "$(dirname "$src")" && COPYFILE_DISABLE=1 tar -czf "$T/skill.tgz" references/*.md SKILL.md) || return 1
    rsh "$m" 'set -eu
      umask 077
      tmp=$(mktemp -d)
      trap "rm -rf \"\$tmp\"" EXIT
      tar -xzf - -C "$tmp"
      for h in .claude .codex .pi/agent .gemini/config; do
        d="$HOME/$h/skills/reflex"
        mkdir -p "$d/references"
        cp "$tmp"/references/*.md "$d/references/"
        cp "$tmp/SKILL.md" "$d/"
      done' "$T/skill.tgz" || return 1
    # Install the matching CLI for remote sessions.
    # ($_self, not $0: run as ~/.local/bin/reflex, $0's name isn't the script's)
    _wf="$HERE/reflex-workflow.js"
    if [ ! -f "$_wf" ]; then _wf="$HERE/../build/reflex-workflow.js"; fi
    if [ -f "$_wf" ]; then put "$m" "$_wf" .local/bin/reflex-workflow.js; fi
    put "$m" "$HERE/reflex-cua.py" .local/bin/reflex-cua.py
    put "$m" "$HERE/amp.py" .local/bin/amp.py
    put "$m" "$HERE/reflex-provision.sh" .local/bin/reflex-provision.sh
    put "$m" "$HERE/$(basename "$_self")" .local/bin/reflex
    rsh "$m" 'chmod 755 "$HOME/.local/bin/reflex"' >/dev/null
    # And reflex-keys, which receives the logins the holder keeps current.
    keys_send "$m"
    # Install Permission Guard hooks for remote hook forwarding (skipped on Macs with Reflex.app).
    gate_send "$m" install >/dev/null 2>&1 || true
    echo "installed the reflex skill and command on $m"
    return
  fi
  for h in .claude .codex .pi/agent .gemini/config; do
    [ -d "$HOME/$h" ] || continue
    d="$HOME/$h/skills/reflex"
    mkdir -p "$d/references"
    cp "$(dirname "$src")"/references/*.md "$d/references/"
    cp "$src" "$d/SKILL.md"
    echo "installed ~/$h/skills/reflex/SKILL.md"
  done
}

# Profiles. Claude, Codex and pi are each pointed at a folder of the profile's
# own (CLAUDE_CONFIG_DIR, CODEX_HOME, PI_CODING_AGENT_DIR); agy has no such
# setting, so it gets a home of its own whose entries link back to the real one
# (and on a Mac its own Keychain, which `security` finds through $HOME). Your
# settings, skills, hooks and extensions are linked in; the login, sessions and
# history are the profile's. Nothing is hidden from a run: it reads the whole
# filesystem as it would outside a profile.
PROFILES=${REFLEX_PROFILES:-"$HOME/.reflex/profiles"}
PROFILE_KEYCHAIN="Reflex profile keychain"

prof_default() { # prof_default HARNESS: this machine's default profile for it, or nothing
  [ -f "$PROFILES/defaults" ] && awk -v h="$1" '$1 == h { print $2; exit }' "$PROFILES/defaults" || true
}

prof_set_default() { # prof_set_default HARNESS NAME: NAME "" clears it
  mkdir -p "$PROFILES"
  { [ -f "$PROFILES/defaults" ] && awk -v h="$1" '$1 != h' "$PROFILES/defaults"; [ -z "$2" ] || printf '%s %s\n' "$1" "$2"; } > "$PROFILES/defaults.new"
  mv "$PROFILES/defaults.new" "$PROFILES/defaults"
}

prof_session_home() { # prof_session_home HARNESS ARG...: the profile ("" your own) holding the session the args resume; fails if none named or found
  _h=$1; shift; _id=
  while [ $# -gt 0 ]; do
    case $_h:$1 in
      claude:--resume|claude:-r|claude:--session-id) _id=${2:-}; break ;;
      claude:--resume=*) _id=${1#--resume=}; break ;;
      amp:continue) _id=${2:-}; break ;;
      codex:resume|codex:fork) _id=${2:-}; case $_id in --last|-*) _id= ;; esac; break ;;
    esac
    shift
  done
  case $_id in ""|*/*|*[!A-Za-z0-9._-]*) return 1 ;; esac
  case $_h in
    claude) _own="$HOME/.claude/projects"; _sub=claude/projects; _pat="*/$_id.jsonl" ;;
    amp) _own="$HOME/.local/share/amp/reflex"; _sub=home/.local/share/amp/reflex; _pat="$_id.json" ;;
    codex) _own="$HOME/.codex/sessions"; _sub=codex/sessions; _pat="*/*/*/*$_id.jsonl" ;;
  esac
  # Where it was used last, when it is in more than one (a session handed to a profile).
  _best= _at=-1 _found=
  _try() { # _try NAME FILE
    [ -f "$2" ] || return 0
    _m=$(stat -c %Y "$2" 2>/dev/null || stat -f %m "$2" 2>/dev/null || echo 0)
    [ "$_m" -gt "$_at" ] && { _at=$_m; _best=$1; _found=1; }
    return 0
  }
  for _f in "$_own"/$_pat; do _try "" "$_f"; done
  for _d in "$PROFILES/$_h"/*; do
    # (An adopting profile's folder is a link to your own: found there.)
    [ -d "$_d/$_sub" ] && [ ! -L "$_d/$_sub" ] || continue
    for _f in "$_d/$_sub"/$_pat; do _try "${_d##*/}" "$_f"; done
  done
  [ -n "$_found" ] || return 1
  printf '%s\n' "$_best"
}

prof_parse() { # prof_parse SPEC: PH the harness, PN the name ("" for your own), P its folder
  case $1 in
    *\[*\]) PH=${1%%\[*}; PN=${1#*\[}; PN=${PN%\]} ;;
    # Bare: this machine's default profile for it, if it has one (claude[]: your own).
    *) PH=$1; PN=$(prof_default "$1") ;;
  esac
  case $PH in claude|codex|pi|pi-fabric|agy|opencode|amp|grok) ;; *) die "profile: no harness $PH (claude, codex, agy, pi, pi-fabric, opencode, amp or grok)" ;; esac
  # Your own, once a profile adopted your home folder's sessions (profile
  # adopt): that profile. Your own login is then never used.
  [ -n "$PN" ] || PN=$(prof_adopted "$PH")
  case $PN in *[!a-z0-9._-]*|.*) die "profile: a name is lowercase letters, digits, '.', '_' or '-'" ;; esac
  P="$PROFILES/$PH/$PN"
}

prof_adopted() { # prof_adopted HARNESS: the profile that adopted your own sessions, if one did
  [ -f "$PROFILES/$1/.adopted" ] && tr -cd 'a-z0-9._-' < "$PROFILES/$1/.adopted"
  return 0
}

# Claude, Codex and pi take a folder of their own by a setting. The others get a
# home of their own: these paths in it are the profile's, the rest link to yours.
prof_private() {
  case $1 in
    agy) echo ".gemini" ;;
    opencode) echo ".local/share/opencode .local/state/opencode" ;;
    amp) echo ".local/share/amp" ;;
    grok) echo ".grok" ;;
  esac
}

prof_own() { # where the harness keeps its files in your own home
  case $1 in claude) echo "$HOME/.claude" ;; codex) echo "$HOME/.codex" ;; pi|pi-fabric) echo "$HOME/.pi/agent" ;; agy) echo "$HOME/.gemini" ;; esac
}

prof_shared() { # what a profile shares with your own: settings and what extends the harness
  case $1 in
    claude) echo "settings.json settings.local.json CLAUDE.md agents commands hooks skills plugins output-styles keybindings.json" ;;
    codex) echo "config.toml AGENTS.md instructions.md hooks.json herdr-agent-state.sh rules skills plugins prompts" ;;
    pi|pi-fabric) echo "settings.json fabric.json models.json AGENTS.md SYSTEM.md APPEND_SYSTEM.md mcp.json keybindings.json extensions skills prompts themes agents bin git npm" ;;
    agy) echo "settings.json GEMINI.md skills config bin trustedFolders.json" ;;
  esac
}

prof_link() { # prof_link FROM TO NAME...: each NAME in FROM linked into TO, unless TO has its own
  _f=$1 _t=$2; shift 2
  mkdir -p "$_t"
  for _x in "$@"; do
    if [ -L "$_t/$_x" ] && [ ! -e "$_t/$_x" ]; then rm -f "$_t/$_x"; fi  # gone from yours
    { [ -e "$_f/$_x" ] || [ -L "$_f/$_x" ]; } || continue
    { [ -e "$_t/$_x" ] || [ -L "$_t/$_x" ]; } && continue
    ln -s "$_f/$_x" "$_t/$_x"
  done
}

prof_farm() ( # prof_farm SRC DST REL PRIVATE...: SRC's entries linked into DST, but the PRIVATE paths (relative to the home) left to it
  _s=$1 _d=$2 _r=$3; shift 3
  mkdir -p "$_d"
  for _x in "$_s"/* "$_s"/.[!.]* "$_s"/..?*; do
    { [ -e "$_x" ] || [ -L "$_x" ]; } || continue
    _b=${_x##*/}; _rel=${_r:+$_r/}$_b; _skip= _into=
    for _p in "$@"; do
      [ "$_p" = "$_rel" ] && _skip=1
      case $_p in "$_rel"/*) _into=1 ;; esac
    done
    [ -n "$_skip" ] && continue
    if [ -n "$_into" ] && [ -d "$_x" ]; then
      if [ -L "$_d/$_b" ]; then rm -f "$_d/$_b"; fi
      prof_farm "$_x" "$_d/$_b" "$_rel" "$@"; continue
    fi
    { [ -e "$_d/$_b" ] || [ -L "$_d/$_b" ]; } || ln -s "$_x" "$_d/$_b"
  done
)

prof_keychain() { # prof_keychain HOMEDIR: its own default Keychain, made once, unlocked
  # (not named "login": macOS unlocks a login keychain only with your login password)
  _h=$1 _k="$1/Library/Keychains/reflex-profile.keychain-db" _a="$PH/$PN"
  [ -L "$_h/Library/Preferences/com.apple.security.plist" ] && die "profile: $_h's Keychain preference links to yours; not touching it"
  if [ ! -f "$_k" ]; then
    _pw=$(LC_ALL=C tr -dc 'A-Za-z0-9' </dev/urandom | head -c 40)
    # Its password, in your own Keychain.
    security add-generic-password -U -s "$PROFILE_KEYCHAIN" -a "$_a" -w "$_pw" >/dev/null ||
      die "profile: couldn't keep ${PH}[$PN]'s Keychain password in yours (is your Keychain unlocked?)"
    HOME=$_h security create-keychain -p "$_pw" "$_k" >/dev/null
    HOME=$_h security set-keychain-settings "$_k"
    HOME=$_h security list-keychains -d user -s "$_k"
    HOME=$_h security default-keychain -d user -s "$_k"
  fi
  _rc=0
  _pw=$(security find-generic-password -s "$PROFILE_KEYCHAIN" -a "$_a" -w 2>/dev/null) || _rc=$?
  if [ "$_rc" -ne 0 ]; then
    if [ "$_rc" -eq 36 ]; then
      _sess=$(launchctl managername 2>/dev/null || echo "non-GUI")
      die "profile: can't read ${PH}[$PN]'s Keychain password (security exit 36 in $_sess session — run 'hc server restart' and reopen this terminal)"
    fi
    die "profile: ${PH}[$PN]'s Keychain password isn't in your Keychain"
  fi
  HOME=$_h security unlock-keychain -p "$_pw" "$_k" || die "profile: couldn't unlock ${PH}[$PN]'s Keychain"
}

prof_claude_json() { # prof_claude_json FILE: Claude's first run counted as done, with your theme
  # (Its login is already there; Claude's first-run screens would ask for a
  # new one instead. Folders are still trusted one by one, as Claude asks.)
  _cj=$1
  perl -MJSON::PP -e '
    my ($f, $own) = @ARGV; my $j = {};
    if (open my $h, "<", $f) { local $/; my $t = <$h>; $j = eval { decode_json($t) } || {} }
    exit 0 if $j->{hasCompletedOnboarding};
    my $o = {};
    if (open my $h, "<", $own) { local $/; my $t = <$h>; $o = eval { decode_json($t) } || {} }
    $j->{hasCompletedOnboarding} = JSON::PP::true;
    for my $k (qw(theme lastOnboardingVersion)) { $j->{$k} //= $o->{$k} if defined $o->{$k} }
    open my $w, ">", "$f.new" or exit 1; chmod 0600, "$f.new";
    print $w JSON::PP->new->pretty->canonical->encode($j); close $w; rename "$f.new", $f or exit 1;
  ' "$_cj" "$HOME/.claude.json" 2>/dev/null || say "reflex profile: couldn't prepare $_cj (Claude may show its first-run screens)"
}

prof_make() { # prof_make: the profile's folder, made or brought up to date; sets PENV, the env it runs with
  PENV="REFLEX_HARNESS_PROFILE=${PH}[$PN]"  # (REFLEX_PROFILE is the app's own: a separate Reflex)
  [ -n "$PN" ] || return 0
  _own=$(prof_own "$PH")
  # shellcheck disable=SC2046
  case $PH in
    claude)
      prof_link "$_own" "$P/claude" $(prof_shared claude); prof_claude_json "$P/claude/.claude.json"
      if [ "$(uname)" = Darwin ] && [ -t 2 ]; then
        _sess=$(launchctl managername 2>/dev/null || true)
        [ -n "$_sess" ] && [ "$_sess" != Aqua ] &&
          say "profile: warning: running in macOS $_sess session — Claude can't read synced Keychain logins here (run 'hc server restart' and reopen this terminal)"
      fi
      PENV="$PENV CLAUDE_CONFIG_DIR=$P/claude" ;;
    amp)
      # Amp supports XDG. Keep HOME (git, plugins and source imports) unchanged.
      mkdir -p -m 700 "$P/home/.local/share/amp" "$P/home/.cache/amp"
      unset AMP_API_KEY AMP_URL
      export XDG_DATA_HOME="$P/home/.local/share" XDG_CACHE_HOME="$P/home/.cache" ;;
    codex) prof_link "$_own" "$P/codex" $(prof_shared codex); PENV="$PENV CODEX_HOME=$P/codex" ;;
    pi|pi-fabric) prof_link "$_own" "$P/$PH" $(prof_shared "$PH"); PENV="$PENV PI_CODING_AGENT_DIR=$P/$PH" ;;
    *)
      if [ "$(uname)" = Darwin ]; then
        prof_farm "$HOME" "$P/home" "" $(prof_private "$PH") .reflex Library/Keychains Library/Preferences/com.apple.security.plist
        mkdir -p "$P/home/Library/Keychains"
        prof_keychain "$P/home"
        # Its Keychain isn't yours, so gh (and git through it) gets your token another way.
        if command -v gh >/dev/null && _gt=$(gh auth token 2>/dev/null) && [ -n "$_gt" ]; then GH_TOKEN=$_gt; export GH_TOKEN; fi
      else
        prof_farm "$HOME" "$P/home" "" $(prof_private "$PH") .reflex
      fi
      # A private path's parents, even where yours has none (never through a link to yours).
      for _p in $(prof_private "$PH"); do
        case $_p in */*) [ -L "$P/home/${_p%%/*}" ] && die "profile: $P/home/${_p%%/*} links to yours"; mkdir -p "$P/home/${_p%/*}" ;; esac
      done
      [ "$PH" = agy ] && prof_link "$_own" "$P/home/.gemini" $(prof_shared agy)
      PENV="$PENV HOME=$P/home" ;;
  esac
  chmod 700 "$PROFILES" "$PROFILES/$PH" "$P" 2>/dev/null || true
}

prof_exec() { # prof_exec COMMAND...: run in the profile
  # Nothing is hidden from it: an agent reads the whole filesystem (your own
  # sessions and memory, other profiles') as it would outside a profile. Only
  # which login and session folders its harness uses changes. (A Seatbelt
  # profile, or a mount namespace, also stopped the sandboxes agents start
  # themselves, and hid memory they need.)
  # Its terminal says which profile it runs in (label reflex.profile, none for
  # your own login), so Reflex shows it however the agent was started: from
  # Reflex, a shell, an agent's `hc run`. Only for a program that owns its
  # terminal: a helper run inside an agent's command (no tty) would relabel
  # that agent's terminal.
  if [ -n "${HC_TERMINAL_ID:-}" ] && [ -t 0 ] && [ -t 1 ] && command -v hc >/dev/null 2>&1; then
    (hc label "$HC_TERMINAL_ID" "reflex.profile=$PN" >/dev/null 2>&1 &)
  fi
  rm -rf "$T"  # (exec skips the EXIT trap)
  exec env $PENV "$@"
}

# Explicit Electron user data gives each profile its own single-instance
# lock. LaunchServices otherwise hands every project to the first Codex.
prof_codex_app() {
  # The Codex desktop bundle can also be named ChatGPT.app. The standalone
  # ChatGPT client has a different identifier and cannot use a Codex profile.
  _app=
  for _dir in /Applications "$HOME/Applications"; do
    for _name in Codex.app ChatGPT.app; do
      _bundle="$_dir/$_name"
      [ -d "$_bundle" ] || continue
      _id=$(plutil -extract CFBundleIdentifier raw -o - "$_bundle/Contents/Info.plist" 2>/dev/null) || continue
      [ "$_id" = com.openai.codex ] || continue
      _app=$_bundle
      break 2
    done
  done
  [ -n "$_app" ] || die "Codex desktop (com.openai.codex) not found in /Applications or ~/Applications. Install the desktop app or omit 'app' for the terminal."
  _project=$(CDPATH= cd -P -- "${1:-.}" && pwd -P) || die "codex app: cannot open ${1:-.}"
  _desktop="$P/desktop"
  mkdir -p -m 700 "$_desktop"
  open -n --env "CODEX_HOME=$P/codex" --env "REFLEX_HARNESS_PROFILE=codex[$PN]" \
    --env "CODEX_ELECTRON_USER_DATA_PATH=$_desktop" "$_app" --args \
    "--user-data-dir=$_desktop" "--open-project=$_project"
}

prof_login() { # what signs the harness in
  case $PH in
    claude) set -- claude auth login ;;
    codex) if [ -n "${SSH_CONNECTION:-}" ] || [ "$(uname)" != Darwin ]; then set -- codex login --device-auth; else set -- codex login; fi ;;
    pi|pi-fabric) [ -n "${1:-}" ] || die "profile login ${PH}[$PN] PROVIDER (anthropic, openai-codex, github-copilot...)"; set -- "$PH" auth login "$1" ;;
    opencode) set -- opencode auth login ;;
    agy|amp|grok) set -- "$PH" login ;;
  esac
  prof_exec "$@"
}

profile() {
  sub=${1:-}; [ $# -gt 0 ] && shift
  case $sub in
    ls)
      for _d in "$PROFILES"/*/*; do
        [ -d "$_d" ] || continue; _n=${_d##*/}; _h=${_d%/*}; _h=${_h##*/}
        if [ "$(prof_default "$_h")" = "$_n" ]; then printf '%s[%s]\tdefault here\n' "$_h" "$_n"; else printf '%s[%s]\n' "$_h" "$_n"; fi
      done ;;
    default)
      [ $# -eq 1 ] || die "profile default SPEC (claude[NAME]; claude[] for your own)"
      case $1 in *\[*\]) ;; *) die "profile default: name it, ${1}[NAME] (or ${1}[] for your own)" ;; esac
      prof_parse "$1"
      [ -z "$PN" ] || [ -d "$P" ] || die "profile default: no profile $1 here (reflex profile login $1)"
      prof_set_default "$PH" "$PN"
      if [ -n "$PN" ]; then echo "$PH here starts as ${PH}[$PN]"; else echo "$PH here starts as your own"; fi ;;
    new) [ $# -eq 1 ] || die "profile new SPEC"; prof_parse "$1"; [ -n "$PN" ] || die "profile new: give it a name, ${PH}[NAME]"
      prof_make; echo "${PH}[$PN]: $P" ;;
    relogin) # Settings passes an exact reflex-keys key. Bare means home, never the default.
      [ $# -eq 1 ] || die "profile relogin KEY"
      case $1 in
        *\[*\]) prof_parse "$1" ;;
        *) prof_parse "$1[]"; [ -z "$PN" ] || die "The home login was adopted by $PH[$PN]. Check Settings → Profiles." ;;
      esac
      _key=$1
      shift
      case $PH in
        pi|pi-fabric)
          printf 'Provider for %s (anthropic, openai-codex, github-copilot, …): ' "$_key"
          IFS= read -r _provider || exit 1
          case $_provider in ''|-*) die "Enter a provider name." ;; esac
          set -- "$_provider" ;;
      esac
      _kb=$(keys_bin) || die "Cannot verify which Mac refreshes $_key."
      "$_kb" require-holder "$_key" || exit 1
      prof_make
      prof_login "$@" ;;
    login) [ $# -ge 1 ] || die "profile login SPEC [PROVIDER]"; prof_parse "$1"; shift; prof_make; prof_login "$@" ;;
    run) [ $# -ge 1 ] || die "profile run SPEC [ARG...]"; _spec=$1; prof_parse "$1"; shift
      # A bare harness bringing a session back starts where that session was
      # saved (your own login or a profile), not in this machine's default.
      case $_spec in *\[*) ;; *) _held=$(prof_session_home "$PH" "$@") && { PN=${_held:-$(prof_adopted "$PH")}; P="$PROFILES/$PH/$PN"; } ;; esac
      prof_make
      if [ "$PH" = codex ] && [ "${1:-}" = app ] && [ -n "$PN" ] && [ "$(uname)" = Darwin ]; then
        shift
        case ${1:-} in
          -h|--help) prof_exec codex app "$@" ;;
          --) shift ;;
          -*) die "profile: use codex app [PATH] for a profiled desktop" ;;
        esac
        [ $# -le 1 ] || die "profile: codex app [PATH]"
        prof_codex_app "$@"
        return
      fi
      # A shared Codex server may have no pane ID (or another pane's ID).
      # Let local TUI hooks inherit the launching terminal's environment.
      if [ "$PH" = codex ] && [ -n "${HC_TERMINAL_ID:-}${HERDR_PANE_ID:-}" ]; then
        _local_tui=1 _value=0 _pos=0
        for _arg in "$@"; do
          if [ "$_value" = 1 ]; then _value=0; continue; fi
          case $_arg in
            --remote|--remote=*|--no-daemon|-h|--help|-V|--version) _local_tui=0; break ;;
            -c|-m|-p|-C|-a|-s|-i|--config|--model|--profile|--cd|--ask-for-approval|--sandbox|--image|--add-dir|--enable|--disable) _value=1 ;;
            --) break ;;
            -*) ;;
            *)
              if [ "$_pos" = 0 ]; then
                case $_arg in
                  exec|e|app|app-server|remote-control|login|logout|mcp|mcp-server|review|help|features|cloud|sandbox|apply|a|completion|debug) _local_tui=0; break ;;
                esac
                _pos=1
              fi ;;
          esac
        done
        if [ "$_local_tui" = 1 ] && codex --help 2>/dev/null | grep -q -- '--no-daemon'; then
          set -- --no-daemon "$@"
        fi
      fi
      if [ "$PH" = amp ]; then
        prof_exec python3 "$HERE/amp.py" run "$@"
      fi
      prof_exec "$PH" "$@" ;;
    exec) [ $# -ge 2 ] || die "profile exec SPEC COMMAND..."; prof_parse "$1"; shift; prof_make; prof_exec "$@" ;;
    rm)
      [ $# -eq 2 ] && [ "$2" = --yes ] || die "profile rm SPEC --yes (its login and sessions are deleted)"
      prof_parse "$1"; [ -n "$PN" ] && [ -d "$P" ] || die "profile rm: no profile $1"
      if [ "$(uname)" = Darwin ]; then
        case $PH in
          claude) _s="Claude Code-credentials-$(printf '%s' "$P/claude" | shasum -a 256 | cut -c1-8)"
                  security delete-generic-password -s "$_s" >/dev/null 2>&1 || true ;;
          agy) HOME="$P/home" security delete-keychain "$P/home/Library/Keychains/reflex-profile.keychain-db" 2>/dev/null || true
               security delete-generic-password -s "$PROFILE_KEYCHAIN" -a "$PH/$PN" >/dev/null 2>&1 || true ;;
        esac
      fi
      [ "$(prof_default "$PH")" = "$PN" ] && prof_set_default "$PH" ""
      [ "$(prof_adopted "$PH")" = "$PN" ] && rm -f "$PROFILES/$PH/.adopted"
      # (rm doesn't follow links: an adopting profile's sessions stay in your home folder.)
      rm -rf "$P"; echo "removed ${PH}[$PN]" ;;
    adopt)
      case ${1:-} in
        amp\[*\])
          [ "$#" = 2 ] || die "profile adopt amp[NAME] EMAIL"
          prof_parse "$1"; prof_make
          keys adopt-amp "$1" "$2"; return ;;
      esac
      # SPEC takes over your home folder's sessions and memory: its own folders
      # for them become links to yours (what it had is merged in first, the
      # newer copy kept), and your own (claude[], or a bare claude with no
      # default) means SPEC from then on. For a profile on the same account
      # as your own login, which is then no longer used.
      [ $# -eq 1 ] || die "profile adopt SPEC (claude[NAME] or codex[NAME])"
      prof_parse "$1"; [ -n "$PN" ] && [ -d "$P" ] || die "profile adopt: no profile $1 here"
      case $PH in
        claude) _hd="$P/claude"; _ad="projects file-history todos plans" ;;
        codex) _hd="$P/codex"; _ad="sessions archived_sessions" ;;
        *) die "profile adopt: claude or codex" ;;
      esac
      _ow=$(prof_own "$PH")
      for _x in $_ad; do
        mkdir -p "$_ow/$_x"
        if [ -d "$_hd/$_x" ] && [ ! -L "$_hd/$_x" ]; then
          rsync -a --update "$_hd/$_x/" "$_ow/$_x/" || die "profile adopt: couldn't merge $_hd/$_x into $_ow/$_x"
          rm -rf "$_hd/$_x"
        fi
        ln -sfn "$_ow/$_x" "$_hd/$_x"
      done
      printf '%s\n' "$PN" > "$PROFILES/$PH/.adopted"
      echo "${PH}[$PN] has your own sessions now; ${PH}[] and a bare $PH with no default start in it" ;;
    shell)
      # Plain claude, codex and agy typed in a shell start as `reflex profile
      # run` does: in this machine's default profile (or, inside an agent in a
      # profile of that harness, in its profile), never by accident in the
      # login in your home folder.
      mkdir -p "$PROFILES"
      cat > "$PROFILES/shell.sh" <<'SH'
# Written by `reflex profile shell`: plain claude, codex and agy start through
# `reflex profile run` (this machine's default profile; an agent's own profile
# inside one). `command claude` skips it.
_reflex_harness() {
  _rh=$1; shift
  command -v reflex >/dev/null 2>&1 || { command "$_rh" "$@"; return; }
  case ${REFLEX_HARNESS_PROFILE:-} in "$_rh"\[?*\]) _rh=$REFLEX_HARNESS_PROFILE ;; esac
  command reflex profile run "$_rh" "$@"
}
claude() { _reflex_harness claude "$@"; }
codex() { _reflex_harness codex "$@"; }
agy() { _reflex_harness agy "$@"; }
SH
      _line='[ -f "$HOME/.reflex/profiles/shell.sh" ] && . "$HOME/.reflex/profiles/shell.sh"  # reflex profile shell'
      for _rc in "$HOME/.zshrc" "$HOME/.bashrc"; do
        case $_rc in *zshrc) [ -f "$_rc" ] || [ "$(basename "${SHELL:-}")" = zsh ] || continue ;; *) [ -f "$_rc" ] || continue ;; esac
        grep -qF 'reflex/profiles/shell.sh' "$_rc" 2>/dev/null || { printf '\n%s\n' "$_line" >> "$_rc"; echo "added to $_rc"; }
      done
      echo "plain claude, codex and agy start in this machine's default profile (new shells)" ;;
    *) die "profile new|login|relogin|run|exec|ls|default|shell|adopt|rm" ;;
  esac
}

# reflex-keys (keys/): the credential holder. On a Mac, the app's binary,
# linked into ~/.local/bin and run as a LaunchAgent (`reflex-keys watch`); on a
# box, one script its Bun runs (boxes only receive, so no service there).
KEYS_LABEL=dev.reflex.keys
keys_bin() { # this Mac's reflex-keys: the app's, else a checkout's build
  for _k in "$HERE/../reflex-keys" "$HERE/../build/reflex-keys"; do [ -x "$_k" ] && { (cd "$(dirname "$_k")" && printf '%s/%s' "$(pwd -P)" "$(basename "$_k")"); return 0; }; done
  return 1
}
keys_js() { for _k in "$HERE/reflex-keys.js" "$HERE/../build/reflex-keys.js"; do [ -f "$_k" ] && { printf '%s' "$_k"; return 0; }; done; return 1; }

keys_install() { # this Mac: the command, and the service that keeps it running
  [ "$(uname)" = Darwin ] || die "keys install: a Mac's (a box gets it with skill install --on)"
  _kb=$(keys_bin) || die "keys install: no reflex-keys here (scripts/build-app.sh builds it)"
  mkdir -p "$HOME/.local/bin" "$HOME/Library/LaunchAgents" "$HOME/.reflex/keys"
  ln -sf "$_kb" "$HOME/.local/bin/reflex-keys"
  _pl="$HOME/Library/LaunchAgents/$KEYS_LABEL.plist"
  cat > "$_pl.new" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$KEYS_LABEL</string>
  <key>ProgramArguments</key><array><string>$HOME/.local/bin/reflex-keys</string><string>watch</string><string>--quiet</string></array>
  <key>EnvironmentVariables</key><dict><key>HOME</key><string>$HOME</string><key>PATH</key><string>$HOME/.local/bin:$HOME/.bun/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ProcessType</key><string>Background</string>
  <key>StandardOutPath</key><string>/dev/null</string>
  <key>StandardErrorPath</key><string>$HOME/.reflex/keys/watch.err</string>
</dict>
</plist>
PLIST
  if cmp -s "$_pl.new" "$_pl" && launchctl print "gui/$(id -u)/$KEYS_LABEL" >/dev/null 2>&1; then
    rm -f "$_pl.new"
    # (Same service; a new binary behind the same link starts on the next restart.)
    launchctl kickstart -k "gui/$(id -u)/$KEYS_LABEL" >/dev/null 2>&1 || true
  else
    mv "$_pl.new" "$_pl"
    launchctl bootout "gui/$(id -u)/$KEYS_LABEL" >/dev/null 2>&1 || true
    launchctl bootstrap "gui/$(id -u)" "$_pl" || die "keys install: launchctl couldn't start $KEYS_LABEL"
  fi
  echo "reflex-keys: ~/.local/bin/reflex-keys, running as $KEYS_LABEL"
}

keys_send() { # keys_send MACHINE: reflex-keys there, run with its Bun (a Mac's own app's stays)
  _js=$(keys_js) || { say "no reflex-keys.js here: $1 can't receive logins"; return 0; }
  rsh "$1" '[ -L "$HOME/.local/bin/reflex-keys" ] && [ "$(uname)" = Darwin ]' >/dev/null 2>&1 && return 0
  put "$1" "$_js" .local/lib/reflex/reflex-keys.js
  rsh "$1" 'mkdir -p "$HOME/.local/bin" && cat > "$HOME/.local/bin/reflex-keys" <<"EOS"
#!/bin/sh
# reflex-keys (Reflex sent it): receives the logins Reflex keeps current.
for b in bun "$HOME/.bun/bin/bun" /usr/local/bin/bun /opt/homebrew/bin/bun; do
  command -v "$b" >/dev/null 2>&1 && exec "$b" "$HOME/.local/lib/reflex/reflex-keys.js" "$@"
done
echo "reflex-keys: needs Bun (curl -fsSL https://bun.sh/install | bash)" >&2; exit 127
EOS
chmod 755 "$HOME/.local/bin/reflex-keys"' >/dev/null || say "couldn't install reflex-keys on $1"
}

keys() {
  case ${1:-} in
    install) keys_install ;;
    send) [ $# -eq 2 ] || die "keys send MACHINE"; keys_send "$2" ;;
    *) _kb=$(command -v reflex-keys 2>/dev/null || keys_bin) || die "no reflex-keys here (reflex keys install)"; exec "$_kb" "$@" ;;
  esac
}

# Parent and notification policy are fixed when the terminal is created.
run_agent() {
  _machine= _cwd= _name= _bg= _executor=
  while [ "$#" -gt 0 ]; do
    case $1 in
      --bg) _bg=1; shift; continue ;;
      --executor)
        case ${2:-} in local|orb|runner:?*) _executor=$2 ;; *) die "expected local, orb or runner:ID" ;; esac
        shift 2; continue ;;
      --on|--cwd|--name) [ "$#" -ge 2 ] || die "run: $1 needs a value"
        case $1 in --on) _machine=$2 ;; --cwd) _cwd=$2 ;; --name) _name=$2 ;; esac ;;
      --) shift; break ;;
      -*) die "run: unknown option $1" ;;
      *) break ;;
    esac
    shift 2
  done
  [ "$#" -gt 0 ] || die "run [--bg] [--on MACHINE] [--cwd DIR] [--name NAME] SPEC [ARG...]"
  if [ "${1%%[*}" = amp ]; then
    _spec=$1; shift
    if [ "$#" = 1 ]; then
      case $1 in -*) ;; *) set -- --reflex-prompt "$1" ;; esac
    fi
    [ -z "$_executor" ] || set -- --executor "$_executor" "$@"
    set -- "$_spec" "$@"
  elif [ -n "$_executor" ]; then
    die "--executor requires amp"
  fi
  if [ -z "$_bg$_machine$_name" ]; then
    [ -z "$_cwd" ] || cd "$_cwd"
    profile run "$@"
    return
  fi
  _kind=${1%%[*}
  set -- --label reflex.feed=1 --label "reflex.kind=$_kind" -- reflex profile run "$@"
  [ -z "$_name" ] || set -- --name "$_name" "$@"
  [ -z "$_cwd" ] || set -- --cwd "$_cwd" "$@"
  [ -z "$_machine" ] || set -- --on "$_machine" "$@"
  [ -z "$_bg" ] || set -- --bg "$@"
  hc run --no-notify "$@"
}

gate_send() { # gate_send MACHINE [install|uninstall|status] [ARGS...]
  _gm=$1; shift
  _gsub=${1:-}; [ $# -gt 0 ] && shift || true
  [ -x "$HERE/reflex-gate.sh" ] || return 0
  # Leave a Mac that already runs its own Reflex.app alone.
  if [ "$_gsub" = install ] || [ -z "$_gsub" ]; then
    rsh "$_gm" '[ -L "$HOME/.local/bin/reflex-gate" ] && [ "$(uname)" = Darwin ] && readlink "$HOME/.local/bin/reflex-gate" | grep -q "/Reflex\.app/"' >/dev/null 2>&1 && return 0
    put "$_gm" "$HERE/reflex-gate.sh" .local/lib/reflex/scripts/reflex-gate.sh
    [ -f "$HERE/amp.py" ] && put "$_gm" "$HERE/amp.py" .local/lib/reflex/scripts/amp.py
    [ -f "$HERE/../integrations/amp/reflex.ts" ] && put "$_gm" "$HERE/../integrations/amp/reflex.ts" .local/lib/reflex/integrations/amp/reflex.ts
    [ -f "$HERE/../integrations/pi/reflex-gate.ts" ] && put "$_gm" "$HERE/../integrations/pi/reflex-gate.ts" .local/lib/reflex/integrations/pi/reflex-gate.ts
    [ -f "$HERE/../integrations/opencode/reflex-gate.ts" ] && put "$_gm" "$HERE/../integrations/opencode/reflex-gate.ts" .local/lib/reflex/integrations/opencode/reflex-gate.ts
    rsh "$_gm" 'chmod 755 "$HOME/.local/lib/reflex/scripts/reflex-gate.sh"' >/dev/null || return 1
  fi
  [ -n "$_gsub" ] || return 0
  _gargs=""
  for _ga in "$@"; do _gargs="$_gargs $(q "$_ga")"; done
  rsh "$_gm" "if [ -x \"\$HOME/.local/lib/reflex/scripts/reflex-gate.sh\" ]; then \"\$HOME/.local/lib/reflex/scripts/reflex-gate.sh\" $(q "$_gsub")$_gargs; elif [ -x \"\$HOME/.local/bin/reflex-gate\" ]; then \"\$HOME/.local/bin/reflex-gate\" $(q "$_gsub")$_gargs; else echo 'reflex-gate not installed on $_gm' >&2; exit 1; fi"
}

gate() {
  # Support `reflex gate install|uninstall|status --on MACHINE [ARGS...]`.
  case ${1:-} in
    install|uninstall|status)
      _gsub=$1; shift
      _gon=""
      _gn=$#
      while [ "$_gn" -gt 0 ]; do
        if [ "$1" = --on ] && [ "$_gn" -ge 2 ]; then
          _gon=$2; shift 2; _gn=$((_gn - 2)); continue
        fi
        set -- "$@" "$1"; shift; _gn=$((_gn - 1))
      done
      if [ -n "$_gon" ]; then
        gate_send "$_gon" "$_gsub" "$@"
        return $?
      fi
      set -- "$_gsub" "$@"
      ;;
  esac
  if [ -x "$HERE/reflex-gate.sh" ]; then
    exec "$HERE/reflex-gate.sh" "$@"
  fi
  if [ -x "$HOME/.local/lib/reflex/scripts/reflex-gate.sh" ]; then
    case ${1:-} in
      install|uninstall|status) exec "$HOME/.local/lib/reflex/scripts/reflex-gate.sh" "$@" ;;
    esac
  fi
  # On remote boxes (instabox / lanes) without a local reflexd, read-only log
  # inspection goes over the bus to the Mac running Reflex.
  case ${1:-} in
    log|list|deferred|state) ask_home gate_log 30 -- "$@" ;;
    *) die "reflex-gate.sh isn't on this machine (use 'reflex gate log|deferred|state')" ;;
  esac
}

feed_cmd() { # feed_cmd post|feed ARGS...
  _fsub=$1; shift
  _real_home=$HOME
  case "$_real_home" in */.reflex/profiles/*/*/home) _real_home=${_real_home%/.reflex/profiles/*/*/home} ;; esac
  _fsock=${REFLEX_FEED_SOCKET:-"${REFLEX_DATA:-$_real_home/Library/Application Support/Reflex}/feed.sock"}
  if [ -x "$HERE/reflex-feed.sh" ] && { [ -S "$_fsock" ] || [ "${1:-}" = --help ] || [ "${1:-}" = -h ]; }; then
    exec "$HERE/reflex-feed.sh" "$_fsub" "$@"
  fi
  # Remote Mac or sandbox without local reflexd: forward cleanly over the bus.
  if [ "$_fsub" = post ]; then
    ask_home feed 30 -- post --cwd "$PWD" "$@"
  else
    ask_home feed 30 -- feed "$@"
  fi
}

permissions() {
  case ${1:-} in
    log|list|deferred|state|install|uninstall|status) gate "$@" ;;
    *) gate log "$@" ;;
  esac
}

install() {
  mkdir -p "$HOME/.local/bin"
  ln -sf "$HERE/$(basename "$_self")" "$HOME/.local/bin/reflex"
  [ -x "$HERE/reflex-gate.sh" ] && ln -sf "$HERE/reflex-gate.sh" "$HOME/.local/bin/reflex-gate"
  echo "linked ~/.local/bin/reflex"
}

# Moved sessions ask their supervising Mac. Never fall back to direct
# execution after a refused or timed-out request.
remote_action() {
  _action=$1 _target=$2; shift 2
  if [ "$_action" = run ]; then
    _cwd= _timeout=
    while [ "$#" -gt 0 ]; do
      case $1 in
        --cwd) _cwd=$2; shift 2 ;;
        --timeout) _timeout=$2; shift 2 ;;
        --) shift; break ;;
        *) break ;;
      esac
    done
    [ "$#" -gt 0 ] || die "exec needs a command"
    # One shell line, or an argv whose boundaries must survive both routes.
    if [ "$#" -gt 1 ]; then
      _line=""
      for _arg in "$@"; do _line="$_line $(q "$_arg")"; done
      set -- "$_line"
    fi
    set -- -- "$@"
    [ -z "$_timeout" ] || set -- --timeout "$_timeout" "$@"
    [ -z "$_cwd" ] || set -- --cwd "$_cwd" "$@"
  fi
  if [ "$_target" = home ]; then
    home "$_action" "$@"
  elif [ -s "$HOME/.reflex/home" ] || [ "$_target" = here ]; then
    home --on "$_target" "$_action" "$@"
  else
    case $_action in
      run) run_at --from "$_target" "$@" ;;
      ls) _path=${1:-'~'}
        case $_path in "$HOME"/*) _path="~/${_path#"$HOME"/}" ;; esac
        list "$_path" --from "$_target" ;;
      fetch) bring . "$@" --from "$_target" ;;
    esac
  fi
}

usage() {
  cat <<'USAGE'
Reflex — run agents, share work and move sessions

  run [--bg] [--name NAME] [--on MACHINE] [--cwd DIR] [--executor local|orb|runner:ID] SPEC [ARG...]
      Start a profile such as claude or 'codex[work]'. Put launch flags before
      the profile. Children can post to --for parent. Exits stay quiet.
  amp install | run [ARGS...] | orb PROJECT PROMPT | follow THREAD PROMPT | import SPEC ID [--upload-to EMAIL]
  post TITLE [--for parent|user|PANE] [--kind KIND] [--body TEXT]
  feed [--peek|--children|--all]       Read updates. --peek preserves unread items.
  feed show|open|reply|resolve ID       Inspect a thread, open its author or respond.

  move --to MACHINE [PATH...]           Request a session move.
  machine ls|new|state|resume|pause|off|rm|available
  cua [--on MACHINE] COMMAND           Request supervised desktop control (cua --help).
  lane new|ls|fetch|rm                 Work on an isolated branch and machine (--desktop for GUI).
  files push MACHINE PATH...           Send projects or files to a connected machine.
  files fetch|ls MACHINE PATH          Use home for the machine you moved from.
  exec MACHINE [--cwd DIR] [--timeout S] -- COMMAND

  profile ls|login|default|adopt|rm    Manage harness accounts.
  permissions [deferred|state|status|install|uninstall] [FILTERS]
  keys status|usage                    Check account sync and plan usage.
  setup install|skill|template|snapshot|link|mesh

  reflex run --bg --name review claude "Review the changes"
  reflex post "Should I ship this?" --kind question --for parent
  reflex feed --children

Use reflex --help-all for the full reference and compatibility commands.
USAGE
}

cmd=${1:-}
[ $# -gt 0 ] && shift
case "$cmd/${1:-}" in
  run/--help|files/--help|exec/--help|move/--help|setup/--help|machine/--help|lane/--help|profile/--help)
    usage; exit 0 ;;
esac
case $cmd in
  files)
    [ "$#" -ge 2 ] || die "files push|fetch|ls MACHINE PATH..."
    _op=$1 _dest=$2; shift 2
    [ "$_op" != ls ] || [ "$#" -le 1 ] || die "files ls MACHINE [PATH]"
    [ "$_op" = ls ] || [ "$#" -gt 0 ] || die "files $_op needs a path"
    case $_op in
      push) [ "$_dest" != home ] || die "files push requires a connected machine name"
        bring "$_dest" "$@" ;;
      ls|fetch) remote_action "$_op" "$_dest" "$@" ;;
      *) die "files push|fetch|ls MACHINE PATH..." ;;
    esac ;;
  exec)
    [ "$#" -ge 2 ] || die "exec MACHINE [--cwd DIR] [--timeout S] -- COMMAND"
    _dest=$1; shift
    remote_action run "$_dest" "$@" ;;
  setup)
    sub=${1:-}; [ $# -gt 0 ] && shift
    case $sub in
      install) install ;;
      skill) skill install "$@" ;;
      template) template "$@" ;;
      snapshot) snapshot "$@" ;;
      link) "${REFLEX_LINK_BIN:-$HERE/reflex-link}" "$@" ;;
      mesh) mesh_sync ;;
      *) die "setup install|skill|template|snapshot|link|mesh" ;;
    esac ;;
  machine)
    sub=${1:-}; [ $# -gt 0 ] && shift
    case $sub in
      available) if [ -s "$HOME/.reflex/home" ]; then home machines; else hc machine ls; fi ;;
      stream-via) stream_via "$1" ;;
      link)
        [ $# -eq 1 ] && sandbox_info "$1" || die "machine link NAME (a managed sandbox)"
        provision_link "$1" "$_sid" || die "couldn't verify Link for $1"
        say "Link verified. Already connected sessions keep their transport until reconnect." ;;
      new) machine_new "$@" ;; rm) machine_rm "$@" ;; ls) machine_ls ;;
      unshare) machine_unshare "$@" ;;
      extend) machine_extend "$@" ;; state) machine_state "$@" ;; resume) machine_resume "$@" ;; busy) machine_busy "$@" ;;
      hold) machine_hold "$@" ;; terminals) machine_terminals "$@" ;; sessions) machine_sessions "$@" ;;
      lapse) machine_lapse "$@" ;;
      pause) [ $# -eq 1 ] || die "machine pause NAME"; machine_sleep "$1" pause ;;
      off) [ $# -eq 1 ] || die "machine off NAME"; machine_sleep "$1" off ;;
      *) die "machine new|link|rm|ls|extend|state|resume|pause|off|lapse|busy|hold|terminals|sessions" ;;
    esac ;;
  lane) lane "$@" ;;
  where) where "$@"; echo ;;
  sync) sync "$@" ;;
  fixgit) fixgit "$1" "$(where "$1" "$(cd "${2:-$PWD}" && pwd -P)")" ;;
  copy) copy "$@" ;;
  list) list "$@" ;;
  bring) bring "$@" ;;
  run-at) run_at "$@" ;;
  creds) creds "$@" ;;
  session) session "$@" ;;
  snapshot) snapshot "$@" ;;
  template) template "$@" ;;
  move) [ "${1:-}" != --to ] || set -- self "$@"; move "$@" ;;
  home) home "$@" ;;
  on) [ $# -ge 2 ] || die "on NAME fetch PATH... | ls PATH | run COMMAND"; _n=$1; shift; home --on "$_n" "$@" ;;
  bus) bus "$@" ;;
  id) self_id ;;
  skill) skill "$@" ;;
  mesh) [ "${1:-}" = sync ] || die "mesh sync"; mesh_sync ;;
  install) install ;;
  gate) gate "$@" ;;
  permissions) permissions "$@" ;;
  post) feed_cmd post "$@" ;;
  feed) feed_cmd feed "$@" ;;
  amp)
    case ${1:-} in
      install) exec python3 "$HERE/amp.py" install ;;
      run) shift; profile run amp "$@" ;;
      *) prof_parse amp; prof_make; exec python3 "$HERE/amp.py" "$@" ;;
    esac ;;
  run) run_agent "$@" ;;
  profile) profile "$@" ;;
  keys) keys "$@" ;;
  ""|-h|--help|help) usage ;;
  --help-all) usage; cat <<'MORE'

Advanced operations
  machine new --size VxG | resume NAME [--size VxG] | available
  machine busy|sessions|terminals|unshare|stream-via NAME | hold NAME HOLDER [PANE...]
  feed dismiss|snooze|hint|profile|prefs      See reflex feed --help
  permissions log|list|deferred|state | status | install|uninstall [HARNESS...]
  setup skill [--on MACHINE] | template | snapshot MACHINE --manifest FILE
  setup link init|allow|invite|pair|serve|dial|probe|relay|path
  keys seed|tick|watch|hold|status|usage      See reflex keys --help
  bus claim|alive MACHINE ID | fixgit MACHINE DIR

Compatibility commands and detailed syntax
MORE
    awk 'NR > 1 && /^#/ { sub(/^# ?/, ""); print; next } NR > 1 { exit }' "$0" ;;
  *) die "unknown command $cmd (reflex --help)" ;;
esac
