import CryptoKit
import Foundation

enum MicrophoneInstaller {
    static let name = "Reflex Microphone"
    static let bundle = "ReflexMicrophone.driver"
    static let destination = "/Library/Audio/Plug-Ins/HAL/" + bundle

    static func quote(_ s: String) -> String {
        "'" + s.replacingOccurrences(of: "'", with: "'\\''") + "'"
    }

    // Copy only the expected files into a root-owned staging directory.
    // Pin their contents before prompting so a source change during the
    // authorization dialog cannot substitute a different driver or helper.
    static func installScript(from source: URL) throws -> String {
        let files = ["Info.plist", "MacOS/ReflexMicrophone", "Helpers/ready", "_CodeSignature/CodeResources"]
        let checksums = try files.map { path in
            let data = try Data(contentsOf: source.appendingPathComponent("Contents/" + path))
            return SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined() + "  " + path
        }.joined(separator: "\n")
        return #"""
        set -eu
        PATH=/usr/bin:/bin:/usr/sbin:/sbin
        export PATH
        src=\#(quote(source.path))/Contents
        dest=\#(quote(destination))
        mkdir -p "$(dirname "$dest")"
        tmp=$(mktemp -d "$(dirname "$dest")/.reflex.XXXXXXXX")
        trap 'rm -rf "$tmp"' EXIT
        driver="$tmp/ReflexMicrophone.driver"
        mkdir -p "$driver/Contents"
        cd "$driver/Contents"
        mkdir MacOS Helpers _CodeSignature
        install -m 644 "$src/Info.plist" .
        install -m 755 "$src/MacOS/ReflexMicrophone" MacOS/
        install -m 755 "$src/Helpers/ready" Helpers/
        install -m 644 "$src/_CodeSignature/CodeResources" _CodeSignature/
        shasum -a 256 -c <<'SUMS'
        \#(checksums)
        SUMS
        codesign --verify --strict --deep "$driver"
        cd /
        if [ -e "$dest" ]; then mv "$dest" "$tmp/previous"; fi
        if ! mv "$driver" "$dest"; then
          if [ -d "$tmp/previous" ]; then mv "$tmp/previous" "$dest"; fi
          exit 1
        fi
        for p in $(pgrep -x coreaudiod || true); do kill -9 "$p" || true; done
        """#
    }

    static func command(from source: URL) throws -> String {
        let script = try installScript(from: source)
        return """
        /usr/bin/osascript -e 'on run argv' -e 'do shell script (item 1 of argv) with administrator privileges' -e 'end run' \(quote(script)) && sleep 2
        """
    }
}
