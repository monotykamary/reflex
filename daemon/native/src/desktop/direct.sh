set -u
read -r code
read -r exp
port=$(defaults read dev.reflex.app port 2>/dev/null || echo 47823)
case "$port" in ""|*[!0-9]*) port=47823 ;; esac
health=$(curl -fsS -m 1 "http://127.0.0.1:$port/api/health" 2>/dev/null || true)
case "$health" in *'"reflexd"'*) ;; *) echo "NO_REFLEXD"; exit 0 ;; esac
ts=""
for c in /Applications/Tailscale.app/Contents/MacOS/Tailscale /opt/homebrew/bin/tailscale /usr/local/bin/tailscale "$HOME/.local/bin/tailscale" "$HOME/go/bin/tailscale"; do
  if [ -x "$c" ]; then ts="$c"; break; fi
done
[ -n "$ts" ] || { echo "NO_TAILSCALE"; exit 0; }
serve=$("$ts" serve status --json 2>/dev/null || echo "{}")
ver=$(defaults read /Applications/Reflex.app/Contents/Info CFBundleShortVersionString 2>/dev/null || echo "")
printf "PORT=%s\nVER=%s\nSERVE_BEGIN\n%s\nSERVE_END\n" "$port" "$ver" "$serve"
dir="$HOME/Library/Application Support/Reflex/grants"
mkdir -p "$dir" && chmod 700 "$dir"
umask 077
printf "%s\n" "$exp" > "$dir/$code"
