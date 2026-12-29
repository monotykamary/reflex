#!/bin/sh
# Google Cloud ('gcp') sandbox provider & provider priority ordering tests:
# exercises the real reflex-helper against disposable stand-ins for gcloud,
# boat, instabox, hc, and sleep; touches no real GCP project or user state.
set -eu
HERE=$(cd "$(dirname "$0")" && pwd -P)
W=$(mktemp -d "${TMPDIR:-/tmp}/reflex-gcp.XXXXXX")
W=$(cd "$W" && pwd -P)
trap 'rm -rf "$W"' EXIT
mkdir -p "$W/bin" "$W/fallback-boat" "$W/fallback-ib" "$W/data/boat/machines" "$W/vm" "$W/mac"
echo RUNNING > "$W/state"

cat > "$W/bin/sleep" <<'EOF'
#!/bin/sh
exit 0
EOF

cat > "$W/bin/gcloud" <<'EOF'
#!/bin/sh
echo "$*" >> "$W/calls"
case "$1 $2 $3" in
  "auth list "*)
    if [ "${GCLOUD_AUTH:-1}" = "1" ]; then
      echo "dev@example.test"
      exit 0
    fi
    exit 0 ;;
  "config get-value project")
    echo "${GCLOUD_CFG_PROJECT:-(unset)}" ;;
  "config get-value compute/zone")
    echo "${GCLOUD_CFG_ZONE:-(unset)}" ;;
  "compute instances create")
    echo RUNNING > "$W/state"
    echo '[{"name":"'"$4"'","status":"RUNNING"}]' ;;
  "compute instances describe")
    st=$(cat "$W/state")
    printf '{"name":"%s","status":"%s"}\n' "$4" "$st" ;;
  "compute instances stop")
    echo TERMINATED > "$W/state" ;;
  "compute instances start")
    echo RUNNING > "$W/state" ;;
  "compute instances resume")
    echo RUNNING > "$W/state" ;;
  "compute instances delete")
    echo DELETED > "$W/state" ;;
  "compute instances list")
    echo '[]' ;;
  "compute images create")
    echo '{"name":"'"$4"'"}' ;;
  "compute images delete")
    : ;;
  "compute ssh "*)
    exit 0 ;;
  *)
    exit 0 ;;
esac
EOF

cat > "$W/bin/boat" <<'EOF'
#!/bin/sh
if [ "$1" = "status" ]; then exit 0; fi
exit 0
EOF

cat > "$W/bin/instabox" <<'EOF'
#!/bin/sh
if [ "$1" = "whoami" ]; then exit 0; fi
exit 0
EOF

cat > "$W/bin/hc" <<'EOF'
#!/bin/sh
case "$1 $2" in
  "machine add")
    echo "machine add $*" >> "$W/calls"
    # Capture --name and --via for machine ls
    name=""
    via=""
    shift 2
    while [ $# -gt 0 ]; do
      case "$1" in
        --name) name=$2; shift 2 ;;
        --via) via=$2; shift 2 ;;
        *) shift ;;
      esac
    done
    printf '%s\t%s\n' "$name" "$via" > "$W/hc_machine"
    echo '{}' ;;
  "machine ls")
    st=$(cat "$W/state")
    case "$st" in RUNNING) s=connected ;; *) s=unreachable ;; esac
    if [ -f "$W/hc_machine" ]; then
      name=$(cut -f1 "$W/hc_machine")
      via=$(cut -f2 "$W/hc_machine")
      python3 -c 'import json,sys; print(json.dumps({"machines":[{"name":sys.argv[1],"state":sys.argv[2],"target":sys.argv[3],"temporary":True}]}))' "$name" "$s" "$via"
    else
      echo '{"machines":[]}'
    fi ;;
  "machine rm")
    rm -f "$W/hc_machine" ;;
  exec*)
    while [ $# -gt 0 ] && [ "$1" != -- ]; do shift; done
    shift
    HOME="$W/vm" "$@" ;;
  *) exit 1 ;;
esac
EOF

chmod +x "$W/bin/"*
cp "$W/bin/boat" "$W/bin/instabox" "$W/fallback-boat/"
cp "$W/bin/instabox" "$W/fallback-ib/"

export REFLEX_HELPER=${REFLEX_HELPER:-"$HERE/../build/reflex-helper"}
rx() { HOME="$W/mac" W="$W" REFLEX_DATA="$W/data" PATH="$W/bin:/usr/bin:/bin" sh "$HERE/reflex.sh" "$@" 2>>"$W/err"; }
fail=0
check() { if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1"; printf '  want: %s\n  got:  %s\n' "$2" "$3"; fail=1; fi; }

# 1. Provider ordering & graceful fallback (gcp -> boat -> instabox).
order=$(REFLEX_GCP_PROJECT=proj-env rx machine available --providers --json | python3 -c 'import json,sys; print(",".join(p["provider"] for p in json.load(sys.stdin)))')
check "canonical provider order is gcp,boat,instabox" "gcp,boat,instabox" "$order"

selected_gcp=$(REFLEX_GCP_PROJECT=proj-env rx machine available --providers --json | python3 -c 'import json,sys; print(next(p["provider"] for p in json.load(sys.stdin) if p["selected"]))')
check "auto-selects gcp first when configured" "gcp" "$selected_gcp"

selected_unauth=$(GCLOUD_AUTH=0 REFLEX_GCP_PROJECT=proj-env rx machine available --providers --json | python3 -c 'import json,sys; print(next(p["provider"] for p in json.load(sys.stdin) if p["selected"]))')
check "falls back to boat when gcloud is unauthenticated" "boat" "$selected_unauth"

selected_no_gcloud=$(HOME="$W/mac" W="$W" REFLEX_DATA="$W/data" PATH="$W/fallback-boat:/usr/bin:/bin" sh "$HERE/reflex.sh" machine available --providers --json | python3 -c 'import json,sys; print(next(p["provider"] for p in json.load(sys.stdin) if p["selected"]))')
check "falls back to boat when gcloud is not installed" "boat" "$selected_no_gcloud"

selected_only_ib=$(HOME="$W/mac" W="$W" REFLEX_DATA="$W/data" PATH="$W/fallback-ib:/usr/bin:/bin" sh "$HERE/reflex.sh" machine available --providers --json | python3 -c 'import json,sys; print(next(p["provider"] for p in json.load(sys.stdin) if p["selected"]))')
check "falls back to instabox when only instabox is installed" "instabox" "$selected_only_ib"

# 2. Project resolution from env, settings.json, and gcloud config (never hardcoded).
proj_from_settings=$(printf '{"gcpProject":"proj-settings"}' > "$W/data/settings.json" && rx machine available --providers --json | python3 -c 'import json,sys; print(json.load(sys.stdin)[0]["project"])')
check "resolves GCP project from settings.json" "proj-settings" "$proj_from_settings"
rm -f "$W/data/settings.json"

proj_from_gcloud=$(GCLOUD_CFG_PROJECT=proj-cfg rx machine available --providers --json | python3 -c 'import json,sys; print(json.load(sys.stdin)[0]["project"])')
check "resolves GCP project from gcloud config" "proj-cfg" "$proj_from_gcloud"

# 3. machine new --provider gcp (with labels, project, zone, type, IAP).
: > "$W/calls"
name=$(REFLEX_GCP_PROJECT=proj-test rx machine new --provider gcp --name gcp-smoke --zone us-west1-a --type e2-standard-8 --no-link) || { cat "$W/err"; exit 1; }
check "machine new prints machine name" "gcp-smoke" "$name"
check "create labels managed-by=reflex" "1" "$(grep -c 'compute instances create gcp-smoke .*--project=proj-test --zone=us-west1-a --machine-type=e2-standard-8 --labels=managed-by=reflex,reflex-machine=gcp-smoke --boot-disk-auto-delete' "$W/calls")"
check "reached over IAP gcloud compute ssh wrapped by reflex-stream" "1" "$(grep -c 'machine add .*reflex-stream.*gcloud compute ssh gcp-smoke --project=proj-test --zone=us-west1-a --tunnel-through-iap --quiet --ssh-flag=-T --ssh-flag=-oBatchMode=yes --command' "$W/calls")"
check "record line 1 is gcp_<instance>" "gcp_gcp-smoke" "$(sed -n 1p "$W/data/boat/machines/gcp-smoke")"
check "record line 3 persists project/zone/iap JSON" "proj-test:us-west1-a:True" "$(sed -n 3p "$W/data/boat/machines/gcp-smoke" | python3 -c 'import json,sys; d=json.load(sys.stdin); print(d["project"], d["zone"], d["iap"], sep=":")')"

# 4. State normalization, pause/off (stop), resume (start), lapse (idle stop).
check "state running" "running" "$(rx machine state gcp-smoke)"
: > "$W/calls"
check "pause stops GCP VM" "stopped" "$(rx machine pause gcp-smoke)"
check "pause invoked gcloud stop" "1" "$(grep -c '^compute instances stop gcp-smoke --project=proj-test --zone=us-west1-a --quiet$' "$W/calls")"
check "state stopped after pause" "stopped" "$(rx machine state gcp-smoke)"

: > "$W/calls"
check "resume starts GCP VM" "gcp-smoke" "$(rx machine resume gcp-smoke)"
check "resume invoked gcloud start" "1" "$(grep -c '^compute instances start gcp-smoke --project=proj-test --zone=us-west1-a --quiet$' "$W/calls")"
check "state running after resume" "running" "$(rx machine state gcp-smoke)"

echo SUSPENDED > "$W/state"
: > "$W/calls"
check "state suspended" "suspended" "$(rx machine state gcp-smoke)"
check "resume wakes suspended GCP VM" "gcp-smoke" "$(rx machine resume gcp-smoke)"
check "resume invoked gcloud resume for suspended VM" "1" "$(grep -c '^compute instances resume gcp-smoke --project=proj-test --zone=us-west1-a --quiet$' "$W/calls")"

now=$(date +%s)
echo $((now - 10)) > "$W/vm/.reflex/until"
: > "$W/calls"
check "lapse stops expired GCP VM" "stopped" "$(rx machine lapse gcp-smoke)"
check "lapse invoked gcloud stop" "1" "$(grep -c '^compute instances stop gcp-smoke --project=proj-test --zone=us-west1-a --quiet$' "$W/calls")"

# 5. Template & snapshot (clean identity + image create + template-gcp.json).
echo RUNNING > "$W/state"
echo '{"inputs":[]}' > "$W/manifest.json"
: > "$W/calls"
img=$(rx setup snapshot gcp-smoke --manifest "$W/manifest.json") || { cat "$W/err"; exit 1; }
check "snapshot saves template-gcp.json" "1" "$([ -f "$W/data/boat/template-gcp.json" ] && echo 1 || echo 0)"
check "snapshot stops VM and creates GCE image" "1" "$(grep -c "^compute images create $img --project=proj-test --source-disk=gcp-smoke --source-disk-zone=us-west1-a --labels=managed-by=reflex,reflex-template=1 --quiet$" "$W/calls")"
check "setup template --provider gcp reports current" "0" "$(rx setup template --provider gcp --json >/dev/null && echo 0 || echo 1)"

# 6. Native supervisor bridge with gcp=True.
echo RUNNING > "$W/state"; : > "$W/calls"
HOME="$W/mac" W="$W" REFLEX_DATA="$W/data" PATH="$W/bin:/usr/bin:/bin" python3 - <<'PYTHON'
import json, os, subprocess, signal
from pathlib import Path
signal.alarm(20)
m = "gcp-smoke"
info = dict(name=m, gcp=True, instabox=False, owner=True, ownerAround=False, state="connected",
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
    send("ready", token=token)
    assert expect("manual")["value"] == "stopped"
    send("resume", samples=[info])
    expect("resuming")
    expect("connected")
    expect("back")
    expect("finished")
    p.stdin.close()
    assert p.wait(timeout=3) == 0
    calls = log.read_text().splitlines()
    assert any(c.startswith("compute instances stop gcp-smoke ") for c in calls), calls
    assert any(c.startswith("compute instances start gcp-smoke ") for c in calls), calls
print("ok   supervisor drives gcp stop and start cleanly")
PYTHON

# 7. machine rm deletes instance + all disks and removes record.
: > "$W/calls"
out=$(rx machine rm gcp-smoke) || { cat "$W/err"; exit 1; }
check "rm output" "removed gcp-smoke (gcp_gcp-smoke)" "$out"
check "rm invoked gcloud delete --delete-disks=all" "1" "$(grep -c '^compute instances delete gcp-smoke --project=proj-test --zone=us-west1-a --delete-disks=all --quiet$' "$W/calls")"
check "rm removed machine record" "0" "$([ -e "$W/data/boat/machines/gcp-smoke" ] && echo 1 || echo 0)"

exit $fail
