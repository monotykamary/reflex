"""Exercise paired hc machines on loopback, with an SSH tripwire."""
import json
import os
from pathlib import Path
import shlex
import socket
import subprocess as sp
import sys
import tempfile

binary = str(Path(sys.argv[1]).resolve())
relay = str(Path(__file__).resolve().with_name('reflex-stream'))

with tempfile.TemporaryDirectory(dir='/tmp') as tmp:
    root = Path(tmp)
    def env(name):
        path = root / name
        path.mkdir(mode=0o700)
        e = dict(os.environ, XDG_STATE_HOME=str(path), XDG_RUNTIME_DIR=str(path),
                 REFLEX_LINK_DIR=str(path/'link'), REFLEX_LINK_BIN=binary,
                 HC_SESSION='rxtest'+name+str(os.getpid()))
        for key in ('HC_SOCKET', 'HC_TERMINAL_ID'):
            e.pop(key, None)
        return e

    client, server, stranger = map(env, ['client', 'server', 'other'])
    def run(e, *args, ok=True):
        p = sp.run(args, env=e, capture_output=True, timeout=12)
        if ok and p.returncode:
            raise RuntimeError((args[:3], p.returncode, p.stderr[:500], p.stdout[:200]))
        return p.stdout.strip() if ok else p.returncode

    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
        sock.bind(('127.0.0.1', 0))
        addr = '127.0.0.1:' + str(sock.getsockname()[1])
    c, s, other = [run(e, binary, 'init') for e in (client, server, stranger)]
    card = run(server,binary,'invite','test',c,'127.0.0.1:1,'+addr)
    assert card.startswith(b'reflex://')
    run(client,binary,'pair','mock',card)
    run(client, binary, 'pair', 'wrong', addr, other)
    run(stranger, binary, 'pair', 'mock', addr, s)
    session = server['HC_SESSION']
    log = root/'attempt'
    ssh = root/'ssh'
    ssh.write_text('#!/bin/sh\necho attempted >> '+str(log)+'\nexit 1\n')
    ssh.chmod(0o700)
    via = shlex.join(['env','REFLEX_LINK_DIR='+client['REFLEX_LINK_DIR'], 'REFLEX_LINK_BIN='+binary, 'python3', '-I', relay, str(ssh), 'mock'])
    command = """sh -c 'p=$(command -v herdr-core) || p=$HOME/.local/bin/herdr-core; [ -x "$p" ] || { echo "herdr-core is not installed here" >&2; exit 127; }; HC_SESSION=%s exec "$p" connect'""" % session
    def wrapped(target):
        return sp.run(['python3','-I',relay,str(ssh),target,command], env=client,
                      input=b'input',capture_output=True,timeout=6)
    proc = sp.Popen([binary, 'serve', addr, session], env=server, stderr=sp.PIPE)
    try:
        assert b'listening' in proc.stderr.readline()
        assert b'ready' in run(client, binary, 'probe', 'mock', session)
        assert run(client, binary, 'probe', 'wrong', session, ok=False) == 1
        assert run(stranger, binary, 'probe', 'mock', session, ok=False) == 1
        assert run(client, binary, 'probe', 'mock', 'other', ok=False) == 1
        assert wrapped('wrong').returncode == 1 and not log.exists()
        assert not json.loads(run(client, 'hc', 'machine', 'ls', '--json'))['machines']
        run(client, 'hc', 'machine', 'add', '--via', via, '--name', 'mock', '--session', session, '--json')
        assert run(client, 'hc', 'exec', '--on', 'mock', '--', 'printf', 'ready') == b'ready'
        assert not log.exists()
        print('paired hc RPC passed, no SSH')
    finally:
        run(client, 'hc', 'server', 'stop', ok=False)
        proc.terminate()
        proc.wait(timeout=6)
        errors = proc.stderr.read()[:400]
        if errors:
            print(errors)
        run(server, 'hc', 'server', 'stop', ok=False)
        if log.exists():
            print('SSH attempted', log.read_text())
    assert run(client, binary, 'probe', 'mock', session, ok=False) == 75
    # Simulate a provider's raw fallback transport. All stdin must
    # arrive intact exactly once after a UDP timeout.
    ssh.write_text('#!/bin/sh\necho attempted >> '+str(log)+'\nprintf RS2R\ncat\n')
    fallback = wrapped('mock')
    assert fallback.returncode == 0 and fallback.stdout == b'input', fallback
    assert log.read_text().splitlines() == ['attempted']
    print('offline fallback executed once with intact stdin, wrong pin refused')
