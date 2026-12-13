#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11"
# dependencies = ["aioquic==1.3.0", "websockets==15.0.1"]
# ///
"""HTTP/3 WebTransport bridge for Reflex terminals and observer patches."""
import argparse
import asyncio
import os
import re

from aioquic.asyncio import QuicConnectionProtocol, serve
from aioquic.h3.connection import H3_ALPN, H3Connection
from aioquic.h3.events import HeadersReceived, WebTransportStreamDataReceived, DataReceived
from aioquic.quic.configuration import QuicConfiguration
from aioquic.quic.events import ConnectionTerminated, ProtocolNegotiated, StreamReset
from websockets.asyncio.client import connect
from websockets.exceptions import WebSocketException


class Paint(QuicConnectionProtocol):
    """One authenticated lane per dedicated QUIC connection."""

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.http = self.session = self.binding = self.task = None
        self.ticket = bytearray()
        self.down = None
        self.is_primary = False
        self.pending = bytearray()
        self.available = asyncio.Event()
        self.credit = asyncio.Event()
        self.outstanding = 0
        self.deadline = asyncio.get_running_loop().call_later(10, self.close)

    def stop(self):
        self.deadline.cancel()
        if self.task:
            self.task.cancel()

    def quic_event_received(self, event):
        if isinstance(event, ProtocolNegotiated):
            self.http = H3Connection(self._quic, enable_webtransport=True)
        if isinstance(event, ConnectionTerminated):
            self.stop()
            return
        if isinstance(event, StreamReset) and event.stream_id in (self.session, self.binding, self.down):
            self.stop()
            self.close()
            return
        if not self.http:
            return
        for e in self.http.handle_event(event):
            if isinstance(e, HeadersReceived):
                h = dict(e.headers)
                if (self.session is not None or h.get(b':method') != b'CONNECT'
                        or h.get(b':protocol') != b'webtransport'
                        or h.get(b':path') not in (b'/paint', b'/term')
                        or h.get(b'origin') != self.origin):
                    self.http.send_headers(e.stream_id, [(b':status', b'403')], end_stream=True)
                    continue
                self.is_primary = h[b':path'] == b'/term'
                self.session = e.stream_id
                self.http.send_headers(e.stream_id, [
                    (b':status', b'200'), (b'sec-webtransport-http3-draft', b'draft02')])
            elif isinstance(e, WebTransportStreamDataReceived):
                if self.is_primary:
                    self.primary_data(e)
                    continue
                if (self.task or e.session_id != self.session or
                        self.binding not in (None, e.stream_id) or len(self.ticket) + len(e.data) > 36):
                    self.stop()
                    self.close()
                    return
                self.binding = e.stream_id
                self.ticket.extend(e.data)
                if e.stream_ended:
                    if not re.fullmatch(rb'[0-9a-f-]{36}', self.ticket):
                        self.stop()
                        self.close()
                        return
                    self.task = asyncio.create_task(self.forward())
            elif isinstance(e, DataReceived) and e.stream_id == self.session and e.stream_ended:
                self.stop()
                self.close()

    def primary_data(self, event):
        if (event.session_id != self.session or self.binding not in (None, event.stream_id)
                or event.stream_ended or len(self.pending) + len(event.data) > 2 << 20):
            self.stop()
            self.close()
            return
        self.binding = event.stream_id
        self.pending.extend(event.data)
        if not self.task and len(self.pending) >= 36:
            self.ticket = self.pending[:36]
            del self.pending[:36]
            if not re.fullmatch(rb'[0-9a-f-]{36}', self.ticket):
                self.stop()
                self.close()
                return
            self.task = asyncio.create_task(self.primary())
        self.available.set()

    def output(self, data):
        self._quic.send_stream_data(self.down, data)
        self.transmit()

    async def input_loop(self, ws):
        while True:
            await self.available.wait()
            self.available.clear()
            while len(self.pending) >= 4:
                size = int.from_bytes(self.pending[:4], 'big')
                if size == 0xffffffff:
                    if not self.outstanding:
                        raise ValueError('invalid credit')
                    self.outstanding -= 1
                    self.credit.set()
                    size = 0
                elif size > 1 << 20:
                    raise ValueError('oversized input')
                elif len(self.pending) < size + 4:
                    break
                elif size:
                    await ws.send(self.pending[4:4+size].decode())
                else:
                    self.output(bytes(4))  # heartbeat
                del self.pending[:4+size]

    async def output_loop(self, ws):
        async for message in ws:
            while self.outstanding >= 8:
                self.credit.clear()
                await self.credit.wait()
            binary = isinstance(message, bytes)
            payload = message if binary else message.encode()
            if not payload and not binary:
                continue
            self.outstanding += 1
            self.output((len(payload) | (binary << 31)).to_bytes(4, 'big') + payload)

    async def primary(self):
        try:
            headers = {'Authorization': 'Bearer ' + self.secret,
                       'X-Reflex-Ticket': self.ticket.decode('ascii')}
            async with connect(self.local.split('?')[0], additional_headers=headers,
                               proxy=None, open_timeout=3, close_timeout=1, compression=None,
                               max_queue=4, max_size=8 << 20) as ws:
                self.down = self.http.create_webtransport_stream(self.session, is_unidirectional=True)
                self.output(b'R')
                self.deadline.cancel()
                tasks = [asyncio.create_task(loop(ws)) for loop in (self.input_loop, self.output_loop)]
                try:
                    await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
                finally:
                    for task in tasks:
                        task.cancel()
                    await asyncio.gather(*tasks, return_exceptions=True)
        except (OSError, TimeoutError, WebSocketException, ValueError):
            pass
        finally:
            self.close()

    async def forward(self):
        try:
            async with connect(self.local, additional_headers={'Authorization': 'Bearer ' + self.secret},
                               proxy=None, open_timeout=3, close_timeout=1, compression=None,
                               max_queue=4, max_size=8 << 20) as ws:
                await ws.send('h3:' + self.ticket.decode('ascii'))
                self.deadline.cancel()
                async for message in ws:
                    payload = message.encode() if isinstance(message, str) else message
                    # Peer limit includes the H3 flow id and QUIC framing.
                    limit = getattr(self._quic, '_remote_max_datagram_frame_size', None) or 0
                    if len(payload) <= min(1000, limit - 16):
                        try:
                            self.http.send_datagram(self.session, payload)
                            self.transmit()
                            continue
                        except ValueError:
                            pass
                    if payload:
                        # Large patches get their own reliable stream. Never
                        # fragment an ANSI update into dependent datagrams.
                        stream = self.http.create_webtransport_stream(self.session, is_unidirectional=True)
                        self._quic.send_stream_data(stream, payload, end_stream=True)
                    self.transmit()
        except (OSError, TimeoutError, WebSocketException, ValueError):
            pass
        finally:
            self.close()


async def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--bind', default='127.0.0.1')
    parser.add_argument('--port', type=int, default=47824)
    parser.add_argument('--local-port', type=int, default=47823)
    parser.add_argument('--origin', required=True)
    parser.add_argument('--cert', required=True)
    parser.add_argument('--key', required=True)
    args = parser.parse_args()
    Paint.origin = args.origin.rstrip('/').encode('ascii')
    Paint.secret = os.environ['REFLEX_TOKEN']
    Paint.local = f'ws://127.0.0.1:{args.local_port}/ws/term?paint=1'
    config = QuicConfiguration(is_client=False, alpn_protocols=H3_ALPN,
                               max_datagram_frame_size=65536, idle_timeout=60)
    config.load_cert_chain(args.cert, args.key)
    server = await serve(args.bind, args.port, configuration=config, create_protocol=Paint)
    print('Reflex QUIC ready', flush=True)
    try:
        await asyncio.Future()
    finally:
        server.close()


if __name__ == '__main__':
    asyncio.run(main())
