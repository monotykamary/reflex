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
