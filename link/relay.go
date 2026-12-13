package main

import (
	"context"
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"sync"
	"sync/atomic"
	"time"

	quic "github.com/quic-go/quic-go"
)

// A dedicated rendezvous for two pinned devices. Only the endpoints know
// the inner Reflex Link keys. The relay has no configurable destinations
// and forwards only between the two outbound, authenticated connections.
const relayProtocol = "reflex-path/1"

func relayConfig() *quic.Config {
	c := options()
	c.EnableDatagrams = true
	c.MaxIncomingStreams = -1
	c.MaxIncomingUniStreams = -1
	return c
}

func pathCommand(args []string, id, dir string) error {
	if len(args) != 4 {
		return usage
	}
	if args[0] == "relay" {
		if err := address(args[1]); err != nil {
			return err
		}
		var peers []string
		for _, name := range args[2:] {
			if !validName.MatchString(name) {
				return usage
			}
			var cert string
			if err := load(filepath.Join(dir, "allowed", name+".json"), &cert); err != nil {
				return err
			}
			peers = append(peers, cert)
		}
		if peers[0] == peers[1] {
			return errors.New("relay requires two different peers")
		}
		conf, err := config(id, peers, true)
		if err != nil {
			return err
		}
		conf.NextProtos = []string{relayProtocol}
		listener, err := quic.ListenAddr(args[1], conf, relayConfig())
		if err != nil {
			return err
		}
		defer listener.Close()
		fmt.Fprintln(os.Stderr, "Reflex relay listening", listener.Addr())
		return pairLinks(listener, peers[0])
	}
	if !validName.MatchString(args[1]) || args[2] != "listen" && args[2] != "forward" {
		return usage
	}
	port, err := strconv.Atoi(args[3])
	if err != nil || port < 1024 || port > 65535 {
		return usage
	}
	var peer endpoint
	if err = load(filepath.Join(dir, "routes", args[1]+".json"), &peer); err != nil {
		return err
	}
	conf, err := config(id, []string{peer.Certificate}, false)
	if err != nil {
		return err
	}
	conf.NextProtos = []string{relayProtocol}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	conn, err := connect(ctx, peer.Address, conf)
	if err != nil {
		return err
	}
	defer conn.CloseWithError(0, "closed")
	return path(conn, args[2] == "listen", port)
}

func pairLinks(listener *quic.Listener, first string) error {
	var slots [2]*quic.Conn
	var mu sync.Mutex
	for {
		conn, err := listener.Accept(context.Background())
		if err != nil {
			return err
		}
		i := 1
		if b64.EncodeToString(conn.ConnectionState().TLS.PeerCertificates[0].Raw) == first {
			i = 0
		}
		mu.Lock()
		old := slots[i]
		slots[i] = conn
		mu.Unlock()
		if old != nil {
			old.CloseWithError(0, "replaced")
		}
		go func() {
			for {
				data, e := conn.ReceiveDatagram(conn.Context())
				if e != nil {
					break
				}
				mu.Lock()
				peer, current := slots[1-i], slots[i]
				mu.Unlock()
				if current != conn {
					return
				}
				if peer != nil && len(data) <= 1008 {
					if err := peer.SendDatagram(data); err != nil {
						peer.CloseWithError(2, "relay datagram failed")
					}
				}
			}
			mu.Lock()
			if slots[i] == conn {
				slots[i] = nil
			}
			mu.Unlock()
		}()
	}
}

// Fragment the nested UDP packet below QUIC's minimum path MTU. No
// retransmit here: losing either half is one lost inner QUIC packet.
type halves struct {
	id   uint32
	a, b []byte
}
type fragments [128]halves

func (f *fragments) join(packet []byte) (uint16, []byte) {
	if len(packet) < 8 || len(packet) > 1007 {
		return 0, nil
	}
	port := le.Uint16(packet)
	key := le.Uint32(packet[2:])
	if port == 0 {
		return 0, nil
	}
	if packet[6] == 0 {
		return port, packet[7:]
	}
	// Recycle one slot rather than losing every partial packet when
	// one half of many older packets never arrived.
	slot := key % uint32(len(f))
	h := f[slot]
	if h.id != key {
		h = halves{id: key}
	}
	switch packet[6] {
	case 1:
		h.a = packet
	case 2:
		h.b = packet
	default:
		return 0, nil
	}
	if h.a == nil || h.b == nil {
		f[slot] = h
		return 0, nil
	}
	f[slot] = halves{}
	if le.Uint16(h.a) != le.Uint16(h.b) {
		return 0, nil
	}
	return port, append(h.a[7:], h.b[7:]...)
}

func path(c *quic.Conn, listen bool, port int) error {
	addr := &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1), Port: port}
	var seq atomic.Uint32
	send := func(key uint16, p []byte) {
		if len(p) == 0 || len(p) > 2000 {
			return
		}
		id := seq.Add(1)
		fragment := func(kind byte, data []byte) {
			h := le.AppendUint16(nil, key)
			h = le.AppendUint32(h, id)
			h = append(h, kind)
			if err := c.SendDatagram(append(h, data...)); err != nil {
				c.CloseWithError(2, "path datagram failed")
			}
		}
		if len(p) <= 1000 {
			fragment(0, p)
		} else {
			half := len(p) / 2
			fragment(1, p[:half])
			fragment(2, p[half:])
		}
	}
	var local *net.UDPConn
	var clients sync.Map
	if listen {
		var err error
		local, err = net.ListenUDP("udp4", addr)
		if err != nil {
			return err
		}
		defer local.Close()
		go func() {
			var b [2048]byte
			nextSweep := time.Now().Add(20 * time.Second)
			for {
				n, from, e := local.ReadFromUDP(b[:])
				if e != nil {
					c.CloseWithError(2, "loopback read failed")
					return
				}
				if !from.IP.Equal(addr.IP) || from.Port == port {
					continue
				}
				now := time.Now()
				if now.After(nextSweep) {
					clients.Range(func(k, v any) bool {
						if now.Sub(v.(time.Time)) >= 20*time.Second {
							clients.Delete(k)
						}
						return true
					})
					nextSweep = now.Add(20 * time.Second)
				}
				clients.Store(uint16(from.Port), now)
				send(uint16(from.Port), b[:n])
			}
		}()
	}
	fmt.Fprintln(os.Stderr, "Reflex path ready", addr)
	mappings := map[uint16]*net.UDPConn{}
	defer func() {
		for _, s := range mappings {
			s.Close()
		}
	}()
	expired := make(chan uint16, 64)
	partial := fragments{}
	for {
		packet, e := c.ReceiveDatagram(c.Context())
		if e != nil {
			return e
		}
		key, data := partial.join(packet)
		if data == nil {
			continue
		}
		if listen {
			// Never let a peer choose an arbitrary local UDP destination.
			if seen, ok := clients.Load(key); ok && time.Since(seen.(time.Time)) < 20*time.Second {
				local.WriteToUDP(data, &net.UDPAddr{IP: addr.IP, Port: int(key)})
			}
			continue
		}
		for len(expired) > 0 {
			delete(mappings, <-expired)
		}
		sock := mappings[key]
		if sock == nil {
			if len(mappings) >= 32 {
				continue
			}
			sock, e = net.DialUDP("udp4", nil, addr)
			if e != nil {
				return e
			}
			mappings[key] = sock
			go func() {
				defer sock.Close()
				var buf [2048]byte
				for {
					sock.SetReadDeadline(time.Now().Add(30 * time.Second))
					n, e := sock.Read(buf[:])
					if e != nil {
						expired <- key
						return
					}
					send(key, buf[:n])
				}
			}()
		}
		sock.Write(data)
	}
}
