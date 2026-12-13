"""Isolated Linux loopback benchmark. Run only on a disposable test VM as root.

Count post-ready transport payload (both directions, including transport ACK
messages, excluding IP/TCP/UDP headers). Compare one fixed terminal workload.
The Reflex peer is a framed hc fixture, not a live shell.
"""
import contextlib
import fcntl
import json
import os
from pathlib import Path
import pty
import select
import signal
import socket
import struct
import subprocess as sp
import sys
import tempfile
import termios
import threading
import time

host = '127.0.0.1'
script = str(Path(__file__).resolve())
frames = 120


def producer(framed):
    def emit(data, ch=1):
        if framed:
            data = struct.pack('<IBI', ch, 0, len(data)) + data
        sys.stdout.buffer.write(data)
        sys.stdout.buffer.flush()
    if framed:
        sys.stdin.buffer.readline()
        print('{"result":{"framed":true}}',flush=True)
        header = sys.stdin.buffer.read(9)
        ch, kind, length = struct.unpack('<IBI', header)
        request = json.loads(sys.stdin.buffer.read(length))
        assert ch == kind == 0 and request['method'] == 'terminal.attach'
        emit(b'{"id":1,"result":{"channel":1,"terminal":{}}}',0)
    emit(b'\x1b[?1049hREADYTEST')
    time.sleep(1)
    start = time.monotonic()
    for i in range(frames):
        lines = [f'\033[{row};1H' + ('build %04d' % i if row==1 else
                 ''.join(chr(65+(row*29+j*7+j//5)%26) for j in range(96)))
                 for row in range(1,29)]
        emit(('\033[?2026h\033[m'+''.join(lines)+'\033[m\033[?2026l').encode())
        time.sleep(max(0,start+(i+1)/60-time.monotonic()))
    emit(b'\033[30;1HFINISHTEST')
    time.sleep(1)
    emit(b'\033[?1049l')


@contextlib.contextmanager
def child(*args, **kwargs):
    p = sp.Popen(args, **kwargs)
    try:
        yield p
    finally:
        if p.poll() is None:
            p.terminate()
        try:
            p.wait(timeout=2)
        except sp.TimeoutExpired:
            p.kill()
            p.wait()


def port(udp):
    with socket.socket(type=socket.SOCK_DGRAM if udp else socket.SOCK_STREAM) as s:
        s.bind((host,0))
        return s.getsockname()[1]


@contextlib.contextmanager
def meter(target, udp):
    counter = [0,0,0,0,0,0]
    stop = threading.Event()
    sock = socket.socket(type=socket.SOCK_DGRAM if udp else socket.SOCK_STREAM)
    sock.bind((host,0))
    if not udp:
        sock.listen()
    def forward():
        peer = None
        with contextlib.ExitStack() as stack:
            if not udp:
                while not stop.is_set():
                    if select.select([sock],[],[],.1)[0]:
                        client = stack.enter_context(sock.accept()[0])
                        server = stack.enter_context(socket.create_connection((host,target)))
                        for s in [client,server]:
                            s.setsockopt(socket.IPPROTO_TCP,socket.TCP_NODELAY,1)
                        break
            while not stop.is_set():
                for s in select.select([sock] if udp else [client,server],[],[],.1)[0]:
                    if udp:
                        buf,addr = s.recvfrom(65536)
                        down = addr==(host,target)
                        if not down:
                            peer = addr
                        s.sendto(buf,peer if down else (host,target))
                    else:
                        buf = s.recv(65536)
                        if not buf:
                            return
                        down = s is server
                        (client if down else server).sendall(buf)
                    counter[int(down)] += len(buf)
                    if udp:
                        counter[2+int(down)] += 1
                        if len(buf) > 1200:
                            counter[4+int(down)] += len(buf)
    thread = threading.Thread(target=forward,daemon=True)
    thread.start()
    try:
        yield sock.getsockname()[1],counter
    finally:
        stop.set()
        thread.join(1)
        sock.close()


def measure(name,fd,count):
    data = bytearray()
    until = time.monotonic()+12
    baseline = None
    while time.monotonic()<until:
        if not select.select([fd],[],[],.2)[0]:
            continue
        buf = os.read(fd,65536)
        if not buf:
            break
        data.extend(buf)
        if baseline is None and b'READYTEST' in data:
            baseline = count.copy()
        if b'FINISHTEST' in data:
            assert baseline
            time.sleep(.15)
            result = dict(mode=name,frames=frames,up=count[0]-baseline[0],down=count[1]-baseline[1])
            if name in ('mosh','reflex'):
                result.update(up_datagrams=count[2]-baseline[2],down_datagrams=count[3]-baseline[3])
                result.update(up_large_bytes=count[4]-baseline[4],down_large_bytes=count[5]-baseline[5])
            if name == 'reflex':
                # Decoded paints reaching the fixture, independent of monitor refresh.
                result.update(delivered_paints=data.count(b'\x1b[?2026h'))
            print(json.dumps(result),flush=True)
            return
    raise RuntimeError((name,bytes(data[-160:])))


def bench(binary,tmp):
    env = dict(os.environ,TERM='xterm-256color',LANG='C.UTF-8',LC_ALL='C.UTF-8')
    for name in (('reflex',) if '--reflex-only' in sys.argv[2:] else ('ssh','ssh-C','mosh','reflex')):
        udp = name in ('mosh','reflex')
        target = port(udp)
        with meter(target,udp) as (local,count), contextlib.ExitStack() as stack:
            def launch(*args,**kw):
                return stack.enter_context(child(*args,**kw))
            if not udp:
                key = str(tmp/name)
                sp.run(['ssh-keygen','-q','-t','ed25519','-N','','-f',key],check=True)
                conf = tmp/(name+'.conf')
                conf.write_text(f'ListenAddress {host}\nPort {target}\nHostKey {key}\nAuthorizedKeysFile {key}.pub\nPasswordAuthentication no\nKbdInteractiveAuthentication no\nPermitRootLogin prohibit-password\nStrictModes no\nAllowUsers root\n')
                (tmp/'hosts').write_text(f'[{host}]:{local} '+Path(key+'.pub').read_text())
                launch('/usr/sbin/sshd','-D','-e','-f',str(conf))
                time.sleep(.3)
                p = launch('ssh','-T','-F','/dev/null','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes',
                           '-o','UserKnownHostsFile='+str(tmp/'hosts'),'-o','Compression='+('yes' if name=='ssh-C' else 'no'),
                           '-i',key,'-p',str(local),'root@'+host,'python3',script,'plain',stdout=sp.PIPE)
                measure(name,p.stdout.fileno(),count)
            elif name=='mosh':
                server = sp.Popen(['mosh-server','new','-i',host,'-p',str(target),'--','python3',script,'plain'],
                                  stdout=sp.PIPE,stderr=sp.STDOUT,env=env)
                try:
                    for line in server.stdout:
                        if line.startswith(b'MOSH CONNECT'):
                            key = line.split()[3].decode()
                            break
                    else:
                        raise RuntimeError('mosh-server startup failed')
                    master,slave=pty.openpty()
                    stack.callback(os.close,master)
                    stack.callback(os.close,slave)
                    fcntl.ioctl(slave,termios.TIOCSWINSZ,struct.pack('HHHH',34,110,0,0))
                    launch('mosh-client',host,str(local),env=dict(env,MOSH_KEY=key),stdin=slave,stdout=slave,stderr=slave)
                    measure(name,master,count)
                    time.sleep(1.3)
                finally:
                    if server.poll() is None:
                        server.terminate()
                    server.wait(timeout=3)
            else:
                stub = tmp/'herdr-core'
                stub.write_text('#!/bin/sh\nexec python3 '+script+' framed\n')
                stub.chmod(0o700)
                def side(which):
                    return dict(env,REFLEX_LINK_DIR=str(tmp/which),PATH=str(tmp)+':'+env['PATH'])
                c,s = side('client'),side('server')
                def run(e,*args):
                    return sp.check_output([binary,*args],env=e).strip()
                pub,remote = run(c,'init'),run(s,'init')
                run(c,'pair','peer',f'{host}:{local}',remote)
                run(s,'allow','client',pub)
                listener = launch(binary,'serve',f'{host}:{target}',env=s,stderr=sp.PIPE)
                assert b'listening' in listener.stderr.readline()
                p = launch(binary,'dial','peer',env=c,stdout=sp.PIPE,stdin=sp.PIPE)
                p.stdin.write(b'{"params":{"framed":true}}\n')
                request = b'{"id":1,"method":"terminal.attach","params":{"terminal":"t1","cols":110,"rows":34}}'
                p.stdin.write(struct.pack('<IBI', 0, 0, len(request)) + request)
                p.stdin.flush()
                try:
                    measure(name,p.stdout.fileno(),count)
                except Exception:
                    if select.select([listener.stderr],[],[],.2)[0]:
                        print(listener.stderr.read1(2048),file=sys.stderr)
                    raise


if __name__=='__main__':
    if sys.argv[1] in ('plain','framed'):
        producer(sys.argv[1]=='framed')
    else:
        with tempfile.TemporaryDirectory() as d:
            bench(str(Path(sys.argv[1]).resolve()),Path(d))
