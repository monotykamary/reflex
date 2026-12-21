"""Exercise live QUIC migration on Linux, entirely inside IPv4 loopback.

The client connects to one stable UDP port. The server sees three distinct
source addresses and ports, like NAT bindings on successive networks. Cut the
old path mid-transfer, with a reply in flight. No sleeps or network changes.
"""
import asyncio
import contextlib
import hashlib
import os
import pathlib
import struct
import sys
import tempfile

BINARY = str(pathlib.Path(sys.argv[1]).resolve())
COUNT = 240
SIZE = 4096

# A disposable hc session checks ordered requests, returns independent data,
# and rejects duplicate connects. Neither endpoint may reconnect to pass.
HC = r'''#!/usr/bin/env python3
import hashlib, pathlib, struct, sys
assert sys.argv[1:] == ["connect", "--session", "demo"]
pathlib.Path(__file__).with_suffix(".started").touch(exist_ok=False)
src, dst = sys.stdin.buffer, sys.stdout.buffer
assert b'"framed":true' in src.readline()
dst.write(b'{"result":{"framed":true}}\n')
dst.flush()
for i in range(COUNT):
    header = src.read(9)
    assert struct.unpack("<IBI", header) == (1, 0, SIZE)
    assert src.read(SIZE) == hashlib.shake_256(f"request-{i}".encode()).digest(SIZE), i
    dst.write(header + hashlib.shake_256(f"reply-{i}".encode()).digest(SIZE))
    dst.flush()
assert not src.read(1)
'''.replace("COUNT", str(COUNT)).replace("SIZE", str(SIZE))


class Route(asyncio.DatagramProtocol):
    def __init__(self, proxy):
        self.proxy = proxy
        self.sent = self.received = 0

    def connection_made(self, transport):
        self.sock = transport
        self.addr = transport.get_extra_info("sockname")

    def datagram_received(self, data, addr):
        proxy = self.proxy
        if proxy.routes[proxy.current] is not self:
            return  # No late delivery via a retired path.
        # Discard precisely the reply that crosses this threshold. Its
        # outstanding stream bytes must arrive over the next UDP binding.
        if (proxy.current + 1 < len(proxy.routes)
                and min(self.sent, self.received) >= 96 * 1024 and len(data) > 600):
            proxy.current += 1
            return
        self.received += len(data)
        proxy.front.sendto(data, proxy.client)


class Proxy(asyncio.DatagramProtocol):
    def __init__(self):
        self.current = 0
        self.routes = []
        self.client = None
        self.reconnected = False

    def connection_made(self, transport):
        self.front = transport

    def datagram_received(self, data, addr):
        if self.client is None:
            self.client = addr
        # Long-header packets on a new route would indicate another handshake.
        if addr != self.client or (self.current and data[0] & 0x80):
            self.reconnected = True
        route = self.routes[self.current]
        route.sent += len(data)
        route.sock.sendto(data)


async def start(env, *args):
    return await asyncio.create_subprocess_exec(
        BINARY, *args, env=env, stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE)


async def command(env, *args):
    proc = await start(env, *args)
    output, _ = await proc.communicate()
    assert proc.returncode == 0, args[0]
    return output.decode().strip()


async def stop(proc):
    if proc.returncode is None:
        with contextlib.suppress(ProcessLookupError):
            proc.kill()
        await proc.wait()


async def exchange(client):
    header = struct.pack("<IBI", 1, 0, SIZE)
    client.stdin.write(b'{"id":0,"method":"hello","params":{"framed":true}}\n')
    assert await client.stdout.readline() == b'{"result":{"framed":true}}\n'

    # Bound the outstanding requests so neither direction can finish before
    # migration even when one endpoint is scheduled far ahead of the other.
    window = asyncio.Semaphore(16)

    async def send():
        for i in range(COUNT):
            await window.acquire()
            client.stdin.write(header + hashlib.shake_256(f"request-{i}".encode()).digest(SIZE))
            await client.stdin.drain()
        client.stdin.close()

    async def receive():
        for i in range(COUNT):
            reply = await client.stdout.readexactly(len(header) + SIZE)
            assert reply == header + hashlib.shake_256(f"reply-{i}".encode()).digest(SIZE), i
            window.release()
        assert not await client.stdout.read(1), "extra bytes after final reply"

    await asyncio.gather(send(), receive())
    assert await client.wait() == 0


async def roam(root, stack):
    hc = root / "herdr-core"
    hc.write_text(HC)
    hc.chmod(0o700)
    server, client = [dict(PATH=f"{root}:{os.environ['PATH']}", HOME=str(root),
                           REFLEX_LINK_DIR=str(root / name)) for name in ("server", "client")]
    server_pin = await command(server, "init")
    await command(server, "allow", "client", await command(client, "init"))
    listener = await asyncio.create_subprocess_exec(
        BINARY, "serve", "127.0.0.1:0", "demo", env=server, stderr=asyncio.subprocess.PIPE)
    stack.push_async_callback(stop, listener)
    ready = await listener.stderr.readline()
    assert ready.startswith(b"reflex-link listening 127.0.0.1:"), ready
    address = ("127.0.0.1", int(ready.rsplit(b":", 1)[1]))

    endpoint = asyncio.get_running_loop().create_datagram_endpoint
    front, proxy = await endpoint(Proxy, local_addr=("127.0.0.1", 0))
    stack.callback(front.close)
    used = set()
    for host in ("127.0.0.1", "127.0.0.2", "127.0.0.3"):
        while True:
            sock, route = await endpoint(lambda: Route(proxy), local_addr=(host, 0), remote_addr=address)
            stack.callback(sock.close)
            if route.addr[1] not in used:
                used.add(route.addr[1])
                proxy.routes.append(route)
                break

    await command(client, "pair", "server", f"127.0.0.1:{front.get_extra_info('sockname')[1]}", server_pin)
    dial = await start(client, "dial", "server", "demo")
    stack.push_async_callback(stop, dial)
    try:
        await asyncio.wait_for(exchange(dial), timeout=10)
    finally:
        print("UDP routes (address, sent, received):",
              [(r.addr, r.sent, r.received) for r in proxy.routes])
    assert not proxy.reconnected, "client reconnected instead of migrating"
    assert all(min(r.sent, r.received) >= 96 * 1024 for r in proxy.routes)
    print(f"Two live UDP rebindings, {COUNT} ordered requests and replies, one hc process")


async def main():
    with tempfile.TemporaryDirectory() as tmp:
        async with contextlib.AsyncExitStack() as stack:
            await asyncio.wait_for(roam(pathlib.Path(tmp), stack), timeout=20)


asyncio.run(main())
