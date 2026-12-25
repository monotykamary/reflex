set -eu
id=$(cat "${1:-phone}")
python3 - <<'PY'
import plistlib,glob
p=glob.glob('ReflexiOS*.xctestrun')[0]
d=plistlib.load(open(p,'rb'))
d['MobileUITests'].setdefault('EnvironmentVariables',{})['REFLEX_PARITY']='1'
plistlib.dump(d,open('Parity.xctestrun','wb'))
PY
out=$(mktemp -d "$PWD/run.XXXXXXXX")
echo "$out" >"latest-${1:-phone}"
status=0
xcodebuild test-without-building -xctestrun Parity.xctestrun -destination "platform=iOS Simulator,id=$id" -parallel-testing-enabled NO -only-testing:MobileUITests/Mobile/testVisualParity -resultBundlePath "$out/results.xcresult" >"$out/log" 2>&1 || status=$?
# A failed position assertion is precisely when reviewers need the screenshots.
if ((status)); then tail -12 "$out/log"; fi
xcrun xcresulttool export attachments --path "$out/results.xcresult" --output-path "$out/screens"
cd "$out/screens"
python3 - <<'PY'
import json,os,shutil
for test in json.load(open('manifest.json')):
    for attachment in test['attachments']:
        name=attachment['suggestedHumanReadableName'].split('_')[0]
        if name.startswith(('web-', 'ios-')):
            shutil.copyfile(attachment['exportedFileName'],name+'.png')
for screen in ['agents','feed','comments','terminal']:
    for platform in ['web','ios']:
        assert os.path.isfile(platform+'-'+screen+'.png')
PY
exit "$status"
