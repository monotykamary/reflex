# Sourced by reflex.sh. Provider access bootstraps a fresh sandbox, then
# reflex-stream tries the pinned route before the provider on each connect.
LINK_HOME=${REFLEX_LINK_DIR:-"$HOME/.reflex/link"}
LINK_BIN=${REFLEX_LINK_BIN:-"$HERE/reflex-link"}

# A fork starts before we can scrub anything. A failed check is not clean.
clean_identity() {
  rsh "$1" 'set -e
    if test -d "$HOME/.reflex"; then test -x "$HOME/.reflex"; fi
    test ! -e "$HOME/.reflex/link"
    test ! -e "$HOME/.reflex/creds"
    test ! -e "$HOME/.local/share/tailscale"
    test -x /var/lib
    if test -d /var/lib/tailscale; then
      if test -x /var/lib/tailscale; then test ! -e /var/lib/tailscale/tailscaled.state
      else sudo -n test ! -e /var/lib/tailscale/tailscaled.state; fi
    fi
    if command -v tailscale >/dev/null && tailscale ip -4 >/dev/null 2>&1; then exit 1; fi'
}

probe_link() (
  target="$(provider_of_id "$2")-$2"
  [ -f "$LINK_HOME/routes/$target.json" ] || exit 0
  if result=$("$LINK_BIN" probe "$target"); then say "$1 Link probe: $result"
  else
    code=$?
    [ "$code" = 75 ] || die "$1 Link verification failed. Check its pinned identity."
    say "$1 Link unreachable, provider fallback available"
  fi
)

# The optional executable runs only on the controlling Mac, and prints one
# short-lived, single-use auth key. No key appears in a command or unit.
provision_link() (
  m=$1 target="$(provider_of_id "$2")-$2"
  case $2 in ''|*[!A-Za-z0-9_.-]*|-*) die "invalid sandbox id" ;; esac
  [ -x "$LINK_BIN" ] || die "missing $LINK_BIN"
  if [ -f "$LINK_HOME/routes/$target.json" ]; then
    "$LINK_BIN" probe "$target" >&2
    exit $?
  fi
  arch=$(rsh "$m" 'set -e; command -v tailscale >/dev/null; systemctl --user show-environment >/dev/null; uname -m') ||
    die "Install Tailscale and enable user systemd on $m first"
  case $arch in x86_64) arch=amd64 ;; arm64|aarch64) arch=arm64 ;; *) die "unsupported Link architecture $arch" ;; esac
  asset="$HERE/reflex-link-linux-$arch.gz"
  [ -f "$asset" ] || die "missing $asset"
  ip=$(rsh "$m" 'tailscale ip -4' 2>/dev/null) || ip=""
  if [ -z "$ip" ]; then
    [ -x "$LINK_HOME/enroll" ] || die "Sign $m into Tailscale first, or configure $LINK_HOME/enroll"
    rsh "$m" 'sudo -n systemctl enable --now tailscaled' >&2 || exit 1
    ip=$(rsh "$m" 'tailscale ip -4' 2>/dev/null) || ip=""
    if [ -z "$ip" ]; then
      key=$("$LINK_HOME/enroll" "$target" "$m") || die "Tailscale provisioner failed"
      case $key in tskey-auth-?*) ;; *) die "invalid Tailscale provisioner output" ;; esac
      printf '%s' "$key" | rsh_in "$m" "sudo -n tailscale up --timeout=45s --auth-key=file:/dev/stdin --hostname=$(q "$(printf %s "$target" | tr _ -)") --accept-dns=false --accept-routes=false" >/dev/null || exit 1
      unset key
      ip=$(rsh "$m" 'tailscale ip -4') || exit 1
    fi
  fi
  [ -n "$ip" ] || die "missing Tailscale IP"
  printf %s "$ip" | perl -0777 -ne 'exit 1 unless /\A100\.(\d+)\.(\d+)\.(\d+)\z/ && $1>=64 && $1<=127 && $2<=255 && $3<=255' || die "no private Tailscale IPv4 address"
  client=$("$LINK_BIN" init) || exit 1
  grant=mac-$(printf %s "$client" | shasum -a 256 | cut -c1-24)
  # send handles hc's 8 MB stdin limit. The packaged asset is already gzip.
  tmp=$(send "$m" "$asset" gzip) || exit 1
  server=$(rsh "$m" "set -eu; umask 077; tmp=$(q "$tmp"); client=$(q "$client"); grant=$grant; addr=$ip:47825;"'
    trap '\''rm -f "$tmp" "$tmp.bin"'\'' EXIT
    gzip -dc "$tmp" > "$tmp.bin"
    d="$HOME/.reflex/link"
    mkdir -p "$d" "$HOME/.config/systemd/user"
    bin="$d/reflex-link"
    unit="$HOME/.config/systemd/user/reflex-link.service"
    if [ -f "$unit" ] && ! grep -qx "# Managed by Reflex" "$unit"; then
      echo "Existing unmanaged Link service, pair manually" >&2; exit 1
    fi
    install -m 700 "$tmp.bin" "$bin.new"
    mv "$bin.new" "$bin"
    "$bin" init
    pin="$d/allowed/$grant.json"
    if [ -f "$pin" ]; then test "$(cat "$pin")" = "\"$client\""
    else "$bin" allow "$grant" "$client"; fi
    cat > "$unit" <<UNIT
# Managed by Reflex
[Unit]
Description=Reflex Link on Tailscale
StartLimitIntervalSec=0
[Service]
Environment=PATH=%h/.local/bin:/usr/local/bin:/usr/bin:/bin
ExecStart=%h/.reflex/link/reflex-link serve $addr
Restart=always
RestartSec=5
[Install]
WantedBy=default.target
UNIT
    systemctl --user daemon-reload
    systemctl --user enable reflex-link.service >&2
    systemctl --user restart reflex-link.service >&2') || exit 1
  "$LINK_BIN" pair "$target" "$ip:47825" "$server" || exit 1
  "$LINK_BIN" probe "$target" >&2
)
