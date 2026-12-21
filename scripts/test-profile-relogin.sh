#!/bin/sh
# Exercise Settings' exact profile selection without touching real logins.
set -eu
export REFLEX_HELPER=${REFLEX_HELPER:-"$PWD/build/reflex-helper"}
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
export HOME="$root" REFLEX_PROFILES="$root/profiles" PATH="$root/bin:/usr/bin:/bin"
mkdir -p "$root/bin" "$REFLEX_PROFILES"
cp "$(dirname "$0")/reflex.sh" "$root/bin/"
cat > "$root/reflex-keys" <<'SH'
#!/bin/sh
[ "$1" = require-holder ] && [ "$2" = "$EXPECTED" ]
SH
chmod +x "$root/reflex-keys"
for h in claude codex agy amp grok pi pi-fabric opencode; do
  cat > "$root/bin/$h" <<'SH'
#!/bin/sh
echo "$REFLEX_HARNESS_PROFILE $*"
SH
  chmod +x "$root/bin/$h"
  echo "$h other" >> "$REFLEX_PROFILES/defaults"
  case $h in
    claude|opencode) args='auth login' ;;
    pi|pi-fabric) args='auth login anthropic' ;;
    codex) args='login --device-auth' ;;
    *) args=login ;;
  esac
  result=$(echo anthropic | SSH_CONNECTION=test EXPECTED="$h" sh "$root/bin/reflex.sh" profile relogin "$h")
  case $result in *"$h[] $args") ;; *) echo "Unexpected login: $result"; exit 1 ;; esac
done
export EXPECTED='codex[work]'
result=$(SSH_CONNECTION=test sh "$root/bin/reflex.sh" profile relogin "$EXPECTED")
[ "$result" = 'codex[work] login --device-auth' ]
if sh "$root/bin/reflex.sh" profile relogin 'codex[other]'; then exit 1; fi
echo 'Profile re-login passed'
