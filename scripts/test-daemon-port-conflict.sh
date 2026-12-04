#!/bin/sh
# Regression: Daemon.diagnoseExit surfaces port-in-use bind failures cleanly,
# and Daemon.pickFreePort skips occupied loopback and wildcard TCP ports.
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

python3 - "$root" "$work" <<'PY'
from pathlib import Path
import sys

root, work = map(Path, sys.argv[1:])
src = (root / "app/Sources/Reflex/Daemon.swift").read_text()

def extract_fn(sig: str) -> str:
    idx = src.find(sig)
    assert idx != -1, f"missing {sig}"
    brace = src.find("{", idx)
    depth = 0
    end = brace
    for i in range(brace, len(src)):
        if src[i] == "{":
            depth += 1
        elif src[i] == "}":
            depth -= 1
            if depth == 0:
                end = i + 1
                break
    return src[idx:end]

fns = "\n\n    ".join([
    extract_fn("nonisolated static func canBind("),
    extract_fn("nonisolated static func isPortAvailable("),
    extract_fn("nonisolated static func pickFreePort("),
    extract_fn("nonisolated static func diagnoseExit("),
])

(work / "main.swift").write_text(f"""
import Darwin
import Foundation

enum Daemon {{
    {fns}
}}

func check(_ cond: Bool, _ msg: String) {{
    if !cond {{ fputs("FAIL: \\(msg)\\n", stderr); exit(1) }}
}}

// 1. diagnoseExit classification
let bindLog = \"\"\"
reflexd: starting
reflexd: cannot listen on 127.0.0.1:47823: Failed to start server. Is port 47823 in use?
\"\"\"
let d1 = Daemon.diagnoseExit(status: 1, logTail: bindLog, logPath: "/tmp/reflexd.log", port: 47823)
check(d1.portInUse, "bind conflict must set portInUse=true")
check(d1.message.contains("47823") && d1.message.contains("Settings"), "bind message should guide user: \\(d1.message)")

let d2 = Daemon.diagnoseExit(status: 2, logTail: "fatal: boom\\n", logPath: "/tmp/reflexd.log", port: 47823)
check(!d2.portInUse, "generic exit must set portInUse=false")
check(d2.message == "reflexd exited (2); see /tmp/reflexd.log", "generic exit message")

// 2. Live socket probe: occupy a loopback port and a wildcard port and verify pickFreePort skips both
func openListener(host: String, port: Int) -> (Int32, Int) {{
    let fd = socket(AF_INET, SOCK_STREAM, 0)
    check(fd >= 0, "socket() failed")
    var one: Int32 = 1
    setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &one, socklen_t(MemoryLayout<Int32>.size))
    var addr = sockaddr_in()
    addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
    addr.sin_family = sa_family_t(AF_INET)
    addr.sin_port = in_port_t(port).bigEndian
    addr.sin_addr = in_addr(s_addr: inet_addr(host))
    let brc = withUnsafePointer(to: &addr) {{
        $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {{
            bind(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
        }}
    }}
    check(brc == 0, "bind(\\(host):\\(port)) failed")
    check(listen(fd, 1) == 0, "listen() failed")
    var bound = sockaddr_in()
    var len = socklen_t(MemoryLayout<sockaddr_in>.size)
    _ = withUnsafeMutablePointer(to: &bound) {{
        $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {{
            getsockname(fd, $0, &len)
        }}
    }}
    return (fd, Int(UInt16(bigEndian: bound.sin_port)))
}}

let (loopFd, loopPort) = openListener(host: "127.0.0.1", port: 0)
defer {{ Darwin.close(loopFd) }}
check(!Daemon.isPortAvailable(loopPort), "loopback listener port \\(loopPort) must report unavailable")
let picked1 = Daemon.pickFreePort(preferred: loopPort, maxOffset: 20)
check(picked1 != nil && picked1! != loopPort && picked1! > loopPort, "pickFreePort must skip busy loopback port \\(loopPort), got \\(String(describing: picked1))")

let (anyFd, anyPort) = openListener(host: "0.0.0.0", port: 0)
defer {{ Darwin.close(anyFd) }}
check(!Daemon.isPortAvailable(anyPort), "wildcard listener port \\(anyPort) must report unavailable")
let picked2 = Daemon.pickFreePort(preferred: anyPort, maxOffset: 20)
check(picked2 != nil && picked2! != anyPort && picked2! > anyPort, "pickFreePort must skip busy wildcard port \\(anyPort), got \\(String(describing: picked2))")

print("PASS daemon port conflict diagnostics and free-port selection")
""")
PY

swiftc -swift-version 5 "$work/main.swift" -o "$work/test"
"$work/test"
