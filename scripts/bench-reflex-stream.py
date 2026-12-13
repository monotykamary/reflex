"""Replay generated terminal frames over a real ssh-style transport. No user data."""
import base64
import signal
import json
import runpy
import shlex
import statistics
import subprocess
import sys
import time
from pathlib import Path

relay = runpy.run_path(str(Path(__file__).with_name('reflex-stream')))
# Each side generates the same bytes independently. Start timing only after
# login, interpreter startup and the echo probes, with one interactive pipe.
fixture = r'''
import struct
def frame(ch, data):
    return struct.pack('<IBI', ch, 0, len(data)) + data
header = b'{"result":{"framed":true}}\n' + frame(0,b'{"result":{"channel":7,"terminal":{}}}')
rows = b''.join(b'\033[%d;1H\033[32m' % i + (b'build %02d | ' % i)*10 for i in range(1,40))
body = b''.join(frame(7,rows + b'\033[40;1H%d\033[m' % n) for n in range(240))
'''
exec(fixture)
sender = fixture + '''
import os, sys
os.write(1,header)
for i in range(7):
    os.read(0,1)
    os.write(1,frame(0,b'.'))
os.read(0,1)
sys.stdout.buffer.write(body)
'''
def command(code):
    return 'python3 -I -c ' + shlex.quote('import base64; exec(base64.b64decode(%r))' % base64.b64encode(code.encode()))

class Counter:
    def __init__(self, stream):
        self.stream = stream
        self.count = 0
    def read(self, n):
        buf = self.stream.read(n)
        self.count += len(buf)
        return buf

def run(transport, packed):
    remote = command(sender)
    if packed:
        remote = command('import sys; sys.argv=["encoder",%r]\n' % remote + relay['ENCODER'])
    with subprocess.Popen(transport+[remote], stdin=subprocess.PIPE, stdout=subprocess.PIPE) as proc:
        if packed:
            assert proc.stdout.read(4) == b'RS2Z'
        def read_raw(expected):
            seen = b''
            while len(seen) < len(expected):
                size = int.from_bytes(proc.stdout.read(4),'big') if packed else len(expected)
                part = proc.stdout.read(size)
                assert part
                seen += part
            assert seen == expected
        read_raw(header)
        samples = []
        for _ in range(7):
            start = time.monotonic()
            proc.stdin.write(b'.')
            proc.stdin.flush()
            read_raw(frame(0,b'.'))
            samples.append((time.monotonic()-start)*1000)
        start = time.monotonic()
        proc.stdin.write(b'.')
        proc.stdin.flush()
        source = Counter(proc.stdout)
        if packed:
            class Sink:
                def __init__(self):
                    self.data = bytearray()
                def write(self, data):
                    self.data.extend(data)
                def flush(self):
                    pass
            out = Sink()
            relay['decode'](source,out)
            data_out = out.data
        else:
            data_out = source.read(len(body))
        elapsed = time.monotonic()-start
        assert data_out == body
        assert proc.wait(timeout=15) == 0
        return dict(packed=packed, bytes=source.count, rtt_ms=round(statistics.median(samples[1:]),2),
                    burst_ms=round(1000*elapsed,2))

if __name__ == '__main__':
    for mode in (False,True,True,False):
        signal.alarm(60)
        print(json.dumps(run(sys.argv[1:],mode)), flush=True)
