import io
import runpy
import struct
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

helper = Path(__file__).with_name('reflex-stream')


class Relay(unittest.TestCase):
    def test_channel_isolation_and_reuse(self):
        module = runpy.run_path(str(helper))
        def frame(channel, payload, kind=0):
            return struct.pack('<IBI', channel, kind, len(payload)) + payload

        hello = b'{"result":{"framed":true}}\n'
        attach = frame(0, b'{"result":{"channel":7,"terminal":{}}}')
        block = b'row of text ' * 600
        plain = hello + attach + frame(7, block) * 2 + frame(9, block) + frame(7, b'', 2)
        plain += frame(7, block) + attach + frame(7, block) + frame(7, b'end')
        wire = subprocess.check_output(['python3', '-I', '-c', module['ENCODER'], 'cat'],
                                       input=plain, timeout=5)
        self.assertEqual(wire[:4], b'RS2Z')
        # Unidentified channel and a closed channel must be literal.
        self.assertGreaterEqual(len(wire), 2 * len(block))
        self.assertLess(len(wire), 3 * len(block))
        decoded = io.BytesIO()
        module['decode'](io.BytesIO(wire[4:]), decoded)
        self.assertEqual(decoded.getvalue(), plain)
        with self.assertRaises(ValueError):
            module['decode'](io.BytesIO(wire[4:-1]), io.BytesIO())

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
