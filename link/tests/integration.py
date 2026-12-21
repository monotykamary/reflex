"""Disposable pinned hc peers, framed round trips and an encrypted relay path."""
import contextlib
import json
import os
import pathlib
import socket
import struct
import subprocess
import sys
import tempfile

binary = str(pathlib.Path(sys.argv[1]).resolve())


def port():
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
        sock.bind(('127.0.0.1', 0))
        return str(sock.getsockname()[1])


def packet(ch, data, kind=0):
    return struct.pack('<IBI', ch, kind, len(data)) + data


def frame_test(env):
    hello = b'{"id":0,"method":"hello","params":{"framed":true}}\n'
    rpc = b'{"id":1,"result":{"channel":1,"terminal":{}}}'
    graphics = b'\033_Ga=T;'+b'abcdefg01'*1024+b'\033\\'
    body = packet(0, rpc) + packet(1, graphics)*3
    for i in range(30):
        body += packet(1, b'\033[1;1H'+b'a'*4000+bytes([i]))
    body += packet(1, b'', 2)
    output = run(env, 'dial', 'server', 'demo', data=hello+body)
    assert output == b'{"result":{"framed":true}}\n'+body, (len(output), len(body))


def run(env, *args, data=b'', expect=0):
    result = subprocess.run([binary, *args], env=env, input=data, capture_output=True, timeout=15)
    assert result.returncode == expect, (args[:2], result.returncode, result.stderr[:1000])
    return result.stdout


@contextlib.contextmanager
def service(env, *args):
    proc = subprocess.Popen([binary, *args], env=env, stderr=subprocess.PIPE)
    try:
        line = proc.stderr.readline()
        assert b'ready' in line or b'listening' in line, line
        yield
    finally:
        proc.terminate()
        proc.wait(timeout=5)


with tempfile.TemporaryDirectory() as tmp, contextlib.ExitStack() as stack:
    root = pathlib.Path(tmp)
    hc = root / 'herdr-core'
    hc.write_text("""#!/usr/bin/env python3
import sys, shutil
assert sys.argv[1:] == ['connect','--session','demo']
first = sys.stdin.buffer.readline()
if b'"framed":true' in first:
    first = b'{"result":{"framed":true}}\\n'
sys.stdout.buffer.write(first)
sys.stdout.buffer.flush()
shutil.copyfileobj(sys.stdin.buffer, sys.stdout.buffer)
""")
    hc.chmod(0o700)
    addr, relay, listen = (f'127.0.0.1:{port()}' for _ in range(3))
    server, client, other, bridge = [
        dict(os.environ, PATH=tmp+':'+os.environ['PATH'], REFLEX_LINK_DIR=str(root / name))
        for name in ('server','client','other','bridge')]
    s, c, stranger, token = [run(e, 'init').strip() for e in (server, client, other, bridge)]
    assert s == run(server, 'init').strip()
    card = run(server,'invite','client',c,'127.0.0.1:1,'+addr).strip()
    run(client,'pair','server',card)
    run(client,'pair','server',card,expect=1)
    run(client,'pair','wrong',addr,stranger)
    run(other,'pair','server',addr,s)
    stack.enter_context(service(server,'serve',addr,'demo'))
    assert b'reflex-hc/6 ready' in run(client,'probe','server','demo')
    run(client,'probe','wrong','demo',expect=1)
    run(client,'probe','server','bad',expect=1)
    run(other,'probe','server','demo',expect=1)
    message = b'hello\n'+os.urandom(512*1024)
    for env in [client, dict(client, REFLEX_LINK_BYTES='1')]:
        got = run(env,"dial","server","demo",data=message)
        assert got == message, (env.get("REFLEX_LINK_BYTES"), len(got),got[:12],message[:12])
        frame_test(env)
    run(bridge,'allow','left',s)
    run(bridge,'allow','right',c)
    for env in (client,server):
        run(env,'pair','relay',relay,token)
    stack.enter_context(service(bridge,'relay',relay,'left','right'))
    stack.enter_context(service(server,'path','relay','forward',addr.split(':')[1]))
    stack.enter_context(service(client,'path','relay','listen',listen.split(':')[1]))
    run(client,'pair','tunnel',listen,s)
    assert run(client,'dial','tunnel','demo',data=message) == message
    run(client,'pair','offline','127.0.0.1:1',s)
    run(client,'probe','offline','demo',expect=75)
    print('Pinned peers, protocol versions 1 and 6, framing, relay, and fallback passed')
