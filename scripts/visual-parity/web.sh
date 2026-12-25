set -e
mkdir -p Reference.app
xcrun --sdk iphonesimulator swiftc -target arm64-apple-ios17.0-simulator -sdk "$(xcrun --sdk iphonesimulator --show-sdk-path)" main.swift -o Reference.app/Reference
python3 - <<'PY'
import plistlib
plistlib.dump(dict(CFBundleName='Reference',CFBundleIdentifier='dev.reflex.reference',CFBundleExecutable='Reference',CFBundlePackageType='APPL',CFBundleVersion='1',CFBundleShortVersionString='1',MinimumOSVersion='17.0',UIDeviceFamily=[1,2],UIApplicationSceneManifest=dict(UIApplicationSupportsMultipleScenes=False),UILaunchScreen={},NSAppTransportSecurity=dict(NSAllowsLocalNetworking=True)),open('Reference.app/Info.plist','wb'))
PY
codesign -f -s - Reference.app
xcrun simctl install "$(cat "${1:-phone}")" Reference.app
