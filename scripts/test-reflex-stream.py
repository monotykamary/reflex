import io
import struct
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

helper = Path(__file__).with_name('reflex-stream')


def encode(data, fragment=65536, env=None):
    return subprocess.check_output([helper, '--encode', str(fragment)], input=data, timeout=5, env=env)


def decode(source, sink):
    p = subprocess.run([helper, '--decode'], input=source.read(), capture_output=True, timeout=5)
    if p.returncode:
        raise ValueError(p.stderr)
    sink.write(p.stdout)


class Relay(unittest.TestCase):
    def test_paired_routes(self):
        from unittest.mock import patch
        command = """sh -c 'p=$(command -v herdr-core) || p=$HOME/.local/bin/herdr-core; [ -x "$p" ] || { echo "herdr-core is not installed here" >&2; exit 127; }; HC_SESSION=demo exec "$p" connect'"""
        with tempfile.TemporaryDirectory() as d, patch.dict(os.environ, REFLEX_LINK_DIR=d):
            routes = Path(d)/'routes'
            routes.mkdir()
            for args, target in [(['/usr/bin/ssh','-T','mini'],'mini'),
                                 (['gcloud','compute','ssh','gcp-demo','--project=p','--zone=us-central1-a','--quiet','--command'],'gcp-gcp_gcp-demo'),
                                 (['boat','ssh','bx_2'],'boat-bx_2'),
                                 (['instabox','ssh','m_1','--'],'instabox-m_1')]:
                (routes/(target+'.json')).touch()
                stub = Path(d) / Path(args[0]).name
                stub.write_text('#!/bin/sh\nprintf RS2Rfallback\n')
                stub.chmod(0o755)
                dial = Path(d) / 'reflex-link'
                dial.write_text('#!/bin/sh\necho "$@" >"$REFLEX_LINK_DIR/log"\nexit "$RESULT"\n')
                dial.chmod(0o755)
                log = Path(d) / 'log'
                def run(script, result=0):
                    return subprocess.run([helper, stub, *args[1:], script], capture_output=True,
                                          env=dict(os.environ, REFLEX_LINK_BIN=str(dial), RESULT=str(result)),
                                          timeout=5)
                for result in (0,1,75):
                    out = run(command, result)
                    self.assertEqual(out.returncode, 0 if result == 75 else result)
                    self.assertEqual(out.stdout, b'fallback' if result == 75 else b'')
                    self.assertEqual(log.read_text().split(), ['dial',target,'demo'])
                    log.unlink()
                self.assertEqual(run('cmd /d /c test').returncode, 1)
                self.assertEqual(run(command.replace('connect','connect && false')).stdout,b'fallback')
                self.assertFalse(log.exists())

    def test_channel_isolation_and_reuse(self):
        def frame(channel, payload, kind=0):
            return struct.pack('<IBI', channel, kind, len(payload)) + payload

        hello = b'{"result":{"framed":true}}\n'
        attach = frame(0, b'{"result":{"channel":7,"terminal":{}}}')
        block = b'row of text ' * 600
        plain = hello + attach + frame(7, block) * 2 + frame(9, block) + frame(7, b'', 2)
        plain += frame(7, block) + attach + frame(7, block) + frame(7, b'end')
        wire = encode(plain)
        self.assertEqual(wire[:4], b'RS2Z')
        # Unidentified channel and a closed channel must be literal.
        self.assertGreaterEqual(len(wire), 2 * len(block))
        self.assertLess(len(wire), 3 * len(block))
        decoded = io.BytesIO()
        decode(io.BytesIO(wire[4:]), decoded)
        self.assertEqual(decoded.getvalue(), plain)
        with self.assertRaises(ValueError):
            decode(io.BytesIO(wire[4:-1]), io.BytesIO())

    def test_adaptive_probe_and_channel_reset(self):
        def frame(ch, data, kind=0):
            return struct.pack('<IBI', ch, kind, len(data)) + data
        def attach(ch):
            return frame(0, b'{"result":{"channel":%d,"terminal":{}}}' % ch)
        data = b'{"result":{"framed":true}}\n' + attach(1) + attach(2)
        data += frame(1, os.urandom(2048)) + frame(1, b'x'*1024)
        data += frame(2, b'y'*1024) + frame(1,b'',2) + attach(1) + frame(1,b'z'*1024)
        data += frame(2,b'q'*512)
        wire = encode(data, env=dict(os.environ, SSH_CONNECTION='192.168.1.2 1 192.168.1.3 22'))
        self.assertIn(b'x'*512, wire)
        self.assertNotIn(b'y'*512, wire)
        self.assertNotIn(b'z'*512, wire)
        self.assertIn(b'q'*512, wire)
        decoded = io.BytesIO()
        decode(io.BytesIO(wire[4:]),decoded)
        self.assertEqual(decoded.getvalue(),data)

    def test_sparse_repaint(self):
        def f(ch, data):
            return struct.pack('<IBI',ch,0,len(data)) + data
        start = b'{"result":{"framed":true}}\n' + f(0,b'{"result":{"channel":1,"terminal":{}}}')
        a = b'\x1b[H' + b'a'*600 + b'\xf0\x9f\x98\x80' + b'b'*600
        b = a.replace(b'\x80', b'\x82')
        data = start + f(1,a) + f(1,b) + f(1,b)
        wire = encode(data)
        self.assertIn(b'\0\0\0\1D',wire)
        out = io.BytesIO()
        decode(io.BytesIO(wire[4:]),out)
        self.assertEqual(out.getvalue(), data)
        broken = bytearray(wire)
        broken[broken.index(b'\0\0\0\1D')+9] ^= 1
        with self.assertRaises(ValueError):
            decode(io.BytesIO(broken[4:]),io.BytesIO())

    def test_tiny_slots(self):
        def f(ch, data, kind=0):
            return struct.pack('<IBI',ch,kind,len(data)) + data
        def attach(ch):
            return f(0,b'{"result":{"channel":%d,"terminal":{}}}' % ch)
        start = b'{"result":{"framed":true}}\n' + attach(1) + attach(2)
        payload = b'\x1b[5;1H' + '✻'.encode() + b'status '*14
        data = start + f(1,payload)*5 + f(2,payload) + f(9,payload)
        data += f(1,b'',2) + attach(1) + f(1,payload)
        data += b''.join(f(i%2+1,payload + str(i).encode()) for i in range(100))
        wire = encode(data)
        self.assertEqual(wire.count(payload), 4)
        out = io.BytesIO()
        decode(io.BytesIO(wire[4:]),out)
        self.assertEqual(out.getvalue(), data)
        for invalid in (b'\x40', b'\x60\x00', b'\x20'+bytes(5)):
            with self.assertRaises(ValueError):
                decode(io.BytesIO(invalid),io.BytesIO())

    def test_slot_isolation_and_fragmented_header(self):
        def f(ch, data, kind=0):
            return struct.pack('<IBI',ch,kind,len(data)) + data
        def attach(ch):
            return f(0,b'{"result":{"channel":%d,"terminal":{}}}' % ch)
        start = b'{"result":{"framed":true}}\n' + attach(1) + attach(2)
        prefix = b'\x1b[H' + '✻'.encode()
        a = prefix + b'a'*80
        b = prefix + b'b'*80
        noisy = b''.join(f(2,b+bytes([i])) for i in range(40))
        data = start + f(1,a) + noisy + f(1,a) + f(1,b) + f(1,a+b'1')
        data += f(1,b'{"reason":"exited"}',2) + f(0,b'{"result":{"channel":1}}') + f(1,a)
        data += f(2,prefix+b'z'*249) + f(2,prefix+b'z'*248) + f(2,prefix+b'x'*6)
        data += f(2,b'incomplete terminal frame')[:-7]
        # Force every header AND payload to cross read boundaries.
        wire = encode(data,1)
        # The second copy is slot 0. After CLOSE non-terminal bytes
        # travel as individual raw records, not a contiguous third copy.
        self.assertEqual(wire.count(a),1)
        self.assertIn(b'\x40',wire)
        self.assertIn(b''.join(struct.pack('>IB',1,v) for v in a),wire)
        out = io.BytesIO()
        decode(io.BytesIO(wire[4:]),out)
        self.assertEqual(out.getvalue(),data)
        for bad in (b'\x80\0\0\1x', b'\x80\0\0\5\0\0\0\1D', b'\x60\x20',
                    b'\x20\0\0\0\1\x0c'+b'a'*12+b'\x60\0\x0c\x01\0'):
            with self.assertRaises(ValueError):
                decode(io.BytesIO(bad),io.BytesIO())

    def test_binary_and_exit(self):
        payload = os.urandom(300000) + bytes(300000)
        result = subprocess.run([helper, 'sh', '-c', "printf \"it's\\n\"; cat; exit 13"],
                                input=payload, capture_output=True, timeout=10)
        self.assertEqual(13, result.returncode, result.stderr)
        self.assertEqual(b"it's\n" + payload, result.stdout)

    def test_no_remote_python(self):
        with tempfile.TemporaryDirectory() as folder:
            os.symlink('/bin/sh', folder + '/sh')
            result = subprocess.check_output([helper, 'env', 'PATH=' + folder, '/bin/sh', '-c',
                                              'printf RS1Zraw'], timeout=5)
            self.assertEqual(b'RS1Zraw', result)

    def test_interactive_flush(self):
        with subprocess.Popen([helper, 'sh', '-c', 'printf ready; read line; printf %s "$line"'],
                              stdin=subprocess.PIPE, stdout=subprocess.PIPE) as proc:
            self.assertEqual(b'ready', proc.stdout.read(5))
            self.assertEqual(b'go', proc.communicate(b'go\n', timeout=5)[0])


if __name__ == '__main__':
    unittest.main()
