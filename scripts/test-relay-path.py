"""Run two outbound paths and a reflex-link server over an isolated UDP relay."""
from contextlib import ExitStack
import os
from pathlib import Path
import select
import socket
import subprocess as sp
import sys
import tempfile

binary = str(Path(sys.argv[1]).resolve())
with tempfile.TemporaryDirectory() as d, ExitStack() as children:
    root = Path(d)
    helper=root/'herdr-core'
    helper.write_text('#!/bin/sh\nexec cat\n')
    helper.chmod(0o700)
    def env(name):
        return dict(os.environ,REFLEX_LINK_DIR=str(root/name),PATH=d+':'+os.environ['PATH'])

    def run(name,*args,**opts):
        return sp.check_output([binary,*args],env=env(name),timeout=10,**opts).strip()

    def start(name,*args):
        p=sp.Popen([binary,*args],env=env(name),stderr=sp.PIPE)
        def close():
            if p.poll() is None:
                p.terminate()
            p.wait(timeout=4)
        children.callback(close)
        assert select.select([p.stderr],[],[],5)[0]
        msg=p.stderr.readline()
        assert b'ready' in msg or b'listening' in msg, msg

    with ExitStack() as stack:
        ports=[]
        for i in range(3):
            sock=stack.enter_context(socket.socket(type=socket.SOCK_DGRAM))
            sock.bind(('127.0.0.1',0))
            ports.append(str(sock.getsockname()[1]))
    link,broker,entry = ports
    host='127.0.0.1:'
    server,client,relay=[run(n,'init') for n in ('server','client','relay')]
    for name,cert in [('client',client),('server',server)]:
        run('relay','allow',name,cert)
        run(name,'pair','relay',host+broker,relay)
    run('server','allow','client',client)
    run('client','pair','test',host+entry,server)
    start('relay','relay',host+broker,'client','server')
    start('server','serve',host+link)
    start('server','path','relay','forward',link)
    start('client','path','relay','listen',entry)
    for i in range(3):
        assert b'reflex-hc/5 ready' in run('client','probe','test')
        data=b'hello\n'+os.urandom(262144)+b'!'
        assert run('client','dial','test',input=data)==data
    print('outbound relay: three probes, three 256 KiB transfers intact')
