"""In-memory QUIC experiment. Requires aioquic 1.3.0. No listening sockets.

Send 60 independent 512-byte visual updates per second. Compare reliable
ordered delivery with DATAGRAM under the same fixed RTT and seeded loss.
Sample age of the newest available screen at every display tick.
"""
import datetime
import heapq
import random
import statistics
from ipaddress import ip_address

from aioquic.quic.configuration import QuicConfiguration
from aioquic.quic.connection import QuicConnection
from aioquic.quic.events import DatagramFrameReceived, StreamDataReceived
from aioquic.quic.packet import pull_quic_header
from aioquic.buffer import Buffer
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import NameOID


def pair():
    key = ec.generate_private_key(ec.SECP256R1())
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, '127.0.0.1')])
    now = datetime.datetime.now(datetime.timezone.utc)
    cert = (x509.CertificateBuilder().issuer_name(name).subject_name(name)
            .serial_number(1).public_key(key.public_key())
            .not_valid_before(now - datetime.timedelta(minutes=1))
            .not_valid_after(now + datetime.timedelta(minutes=10))
            .add_extension(x509.SubjectAlternativeName([x509.IPAddress(ip_address('127.0.0.1'))]), False)
            .sign(key, hashes.SHA256()))
    client = QuicConnection(configuration=QuicConfiguration(
        is_client=True, server_name='127.0.0.1', max_datagram_frame_size=1200,
        cadata=cert.public_bytes(serialization.Encoding.PEM)))
    client.connect(('127.0.0.1', 443), now=0)
    packet, = client.datagrams_to_send(now=0)
    cid = pull_quic_header(Buffer(data=packet[0])).destination_cid
    server = QuicConnection(configuration=QuicConfiguration(
        is_client=False, certificate=cert, private_key=key,
        max_datagram_frame_size=1200), original_destination_connection_id=cid)
    return [client, server], packet[0]


def measure(datagram, loss, rtt=80):
    peers, first = pair()
    addresses = [('127.0.0.1', 5000), ('127.0.0.1', 443)]
    queue = [(rtt // 2, 0, 1, first)]
    rng = random.Random(42)
    latest, count, carry, ages = -1, 0, b'', []
    for ms in range(11000):
        now = ms / 1000
        while queue and queue[0][0] <= ms:
            _, _, who, data = heapq.heappop(queue)
            peers[who].receive_datagram(data, addresses[1-who], now)
        for who, conn in enumerate(peers):
            if who == 1 and ms < rtt // 2:
                continue
            timer = conn.get_timer()
            if timer is not None and timer <= now:
                conn.handle_timer(now)
            while (event := conn.next_event()) is not None:
                if isinstance(event, (StreamDataReceived, DatagramFrameReceived)):
                    carry += event.data
                    while len(carry) >= 512:
                        latest = max(latest, int.from_bytes(carry[:4], 'big'))
                        carry = carry[512:]
            if who == 1 and ms >= 1000 and (ms - 1000) * 60 // 1000 != (ms - 1001) * 60 // 1000:
                if ms >= 2000:
                    assert latest >= 1000
                    ages.append(ms - latest)
                frame = ms.to_bytes(4, 'big') + bytes(508)
                if datagram:
                    conn.send_datagram_frame(frame)
                else:
                    conn.send_stream_data(1, frame)
            for packet, _ in conn.datagrams_to_send(now):
                count += 1
                if ms < 1000 or rng.random() >= loss:
                    heapq.heappush(queue, (ms + rtt // 2, count, 1-who, packet))
    print('datagram' if datagram else 'ordered', 'loss', loss, 'age ms p50/p95/max',
          statistics.median(ages), statistics.quantiles(ages, n=20)[18], max(ages))


def outage(datagrams, seed=42):
    """A separate reliable input stream and an absolute visual generation.
    The client treats a reliable reply as an authoritative screen fence.
    Never cross a generation boundary with a delayed visual update.
    """
    peers, first = pair()
    addresses = [('127.0.0.1', 5000), ('127.0.0.1', 443)]
    queue = [(40, 0, 1, first)]
    rng = random.Random(seed)
    latest = 0
    sent = 0
    reply = None
    received = bytearray()
    reliable = bytearray()
    stale = 0
    # Simulate a black hole from 1.5s to 3s, followed by lossy recovery.
    for ms in range(10000):
        now = ms / 1000
        while queue and queue[0][0] <= ms:
            _, _, target, data = heapq.heappop(queue)
            peers[target].receive_datagram(data, addresses[1-target], now)
        for who, conn in enumerate(peers):
            if who and ms < 40:
                continue
            timer = conn.get_timer()
            if timer is not None and timer <= now:
                conn.handle_timer(now)
            while (event := conn.next_event()) is not None:
                if isinstance(event, StreamDataReceived) and who == 1:
                    received.extend(event.data)
                    if event.end_stream:
                        assert received == b'wait'
                        conn.send_stream_data(0,b'wait',end_stream=True)
                elif isinstance(event, StreamDataReceived) and event.stream_id == 0:
                    reliable.extend(event.data)
                    if event.end_stream:
                        assert reliable == b'wait'
                        reply = ms - 3000
                        latest = 10
                elif isinstance(event, (StreamDataReceived, DatagramFrameReceived)):
                    for generation in event.data:
                        if generation > latest:
                            latest = generation
                            if ms >= 3000:
                                stale += 1
            if who == 0 and ms == 2350:
                conn.send_stream_data(0, b'wait',end_stream=True)
            if who == 1 and 1500 <= ms < 3000 and (ms-1500) % 167 == 0:
                frame = bytes([(ms-1500)//167 + 1])
                if datagrams:
                    conn.send_datagram_frame(frame)
                else:
                    conn.send_stream_data(1,frame)
            for data, _ in conn.datagrams_to_send(now):
                sent += 1
                if 1500 <= ms < 3000 or (ms >= 3000 and rng.random() < 0.02):
                    continue
                heapq.heappush(queue, (ms + 40, sent, 1-who, data))
    assert reply is not None and latest == 10 and received == reliable == b'wait'
    if datagrams:
        assert stale == 0
    print('datagram' if datagrams else 'ordered', 'outage recovery ms',reply,'obsolete paints',stale)


if __name__ == '__main__':
    for mode in [False, True]:
        outage(mode)
    for p in [0, .01, .05]:
        for mode in [False, True]:
            measure(mode, p)
