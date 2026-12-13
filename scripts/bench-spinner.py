"""Deterministic Theo-style outage. Count actual relay bytes before SSH/TCP.
The clock models a stalled link, not a physical keyboard or a cellular radio.
"""
import signal
import json
import runpy
import struct
import subprocess
import sys
from pathlib import Path

codec = runpy.run_path(str(Path(__file__).with_name('reflex-stream')))

def frame(channel, body):
    return struct.pack('<IBI', channel, 0, len(body)) + body

hello = b'{"result":{"framed":true}}\n' + frame(0,b'{"result":{"channel":7,"terminal":{}}}')
cycle = [frame(7, ('\x1b[?2026h\x1b[2;1H\x1b[38;2;215;119;87m'+glyph+
                   ' Puzzling...\x1b[m\x1b[4;3H\x1b[?2026l').encode()) for glyph in '✻✽✶✳✢✣']
echo = frame(7,b'\x1b[4;3Hwait')

def measure(frames):
    # Do not let the pipe merge consecutive PTY writes. Release the next
    # frame only after the real decoder restores every byte of this one.
    sizes = []
    with subprocess.Popen([sys.executable,'-I','-c',codec['ENCODER'],'cat'],
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE) as proc:
        class Probe:
            count = 0
            pos = 0

            def read(self, n):
                received = proc.stdout.read(n)
                self.count += len(received)
                return received

            def write(self, data):
                current = frames[len(sizes)]
                assert current[self.pos:self.pos+len(data)] == data
                self.pos += len(data)

            def flush(self):
                if self.pos == len(frames[len(sizes)]):
                    sizes.append(self.count)
                    self.count = self.pos = 0
                    if len(sizes) == len(frames):
                        proc.stdin.close()
                    else:
                        proc.stdin.write(frames[len(sizes)])
                        proc.stdin.flush()

        assert proc.stdout.read(4) == b'RS2Z'
        proc.stdin.write(frames[0])
        proc.stdin.flush()
        probe = Probe()
        codec['decode'](probe,probe)
        assert proc.wait(timeout=5) == 0 and len(sizes) == len(frames)
    return sizes[1:]  # exclude hello and attach

def timeout(*_):
    raise TimeoutError('relay stopped making progress')

signal.signal(signal.SIGALRM, timeout)
signal.alarm(10)
spinner = cycle*10
sizes = measure([hello,*spinner])
print(json.dumps(dict(seconds=10, hz=6, raw_bytes=sum(map(len,spinner)), relay_bytes=sum(sizes))))
idle, = measure([hello,echo])
for warm in (False, True):
    before = cycle*2 if warm else []
    pending = spinner[:9]
    cost = sum(measure([hello,*before,*pending,echo])[-10:])
    print(json.dumps(dict(warm=warm, outage_ms=1500, frames=9, recovery_Bps=1000,
          raw_backlog_bytes=sum(map(len,pending)), relay_backlog_bytes=cost-idle,
          modeled_echo_ms=cost, idle_echo_ms=idle, restored_exactly=True)))
    assert cost-idle < (30 if warm else 220)
signal.alarm(0)
