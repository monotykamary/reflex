package main

import (
	"bufio"
	"context"
	"encoding/binary"
	"io"
	"sync"
	"time"

	quic "github.com/quic-go/quic-go"
)

func modern(c *quic.Conn) bool {
	p := c.ConnectionState().TLS.NegotiatedProtocol
	return p == alpn || p == v2Protocol
}
func stateEnabled(c *quic.Conn) bool {
	s := c.ConnectionState()
	return s.TLS.NegotiatedProtocol == alpn && s.SupportsDatagrams.Local && s.SupportsDatagrams.Remote
}

// An epoch is the count of reliable frames already delivered on this lane.
// A state packet never advances that count or participates in v2 history.
// Layout: lane epoch, connection-wide generation, channel, restored length,
// then a patch against the last reliable DATA on this lane.
const stateHeader = 24
const maxStatePacket = 1000
const settle = 85 * time.Millisecond

type charge struct {
	id                 uint64
	original, rendered uint32
}

// The reverse uni stream reports every *applied* generation in order. Thus
// earlier unreported generations of that channel can never consume credit.
func (in *inlet) applied(ch uint32, id uint64) {
	in.Lock()
	defer in.Unlock()
	v := in.views[ch]
	if v == nil {
		return
	}
	for i, c := range v.charges {
		if c.id != id {
			continue
		}
		for _, prev := range v.charges[:i+1] {
			v.pending += prev.original
			v.outstanding -= prev.original
		}
		v.pending -= c.rendered
		v.charges = v.charges[i+1:]
		v.ack = id
		if v.pending > 0 {
			select {
			case in.refund <- struct{}{}:
			default:
			}
		}
		return
	}
}

func (in *inlet) feedback(ctx context.Context, c *quic.Conn) {
	s, err := c.AcceptUniStream(ctx)
	if err != nil {
		return
	}
	r := bufio.NewReader(s)
	for {
		ch, err := binary.ReadUvarint(r)
		if err != nil || ch == 0 || ch > 1<<32-1 {
			break
		}
		id, err := binary.ReadUvarint(r)
		if err != nil || id == 0 {
			break
		}
		in.applied(uint32(ch), id)
	}
	if ctx.Err() == nil {
		c.CloseWithError(2, "state receipts ended")
	}
}

// Only one latest repair per lane. A quiet tail has a deadline even when
// every datagram disappears. Ordinary writes and FIN always fence that tail.
func (in *inlet) writeStateLane(ctx context.Context, send func([]byte) error, w io.Writer, q <-chan []byte, release func([]byte)) error {
	var pending []byte
	timer := time.NewTimer(time.Hour)
	defer timer.Stop()
	var tick <-chan time.Time
	flush := func() error {
		if pending == nil {
			return nil
		}
		p := pending
		pending = nil
		tick = nil
		in.Lock()
		v := in.views[le.Uint32(p[13:])]
		received := v != nil && v.ack >= le.Uint64(p[30:])
		in.Unlock()
		if received {
			return nil
		}
		_, err := w.Write(p)
		return err
	}
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-tick:
			if err := flush(); err != nil {
				return err
			}
		case p, ok := <-q:
			if !ok {
				return flush()
			}
			release(p)
			if len(p) >= 22+stateHeader && p[0] == 0 && le.Uint32(p[9:])&redrawMask == redrawMask {
				// A new generation supersedes only this exact channel and epoch.
				if pending != nil && (le.Uint32(pending[13:]) != le.Uint32(p[13:]) || le.Uint64(pending[22:]) != le.Uint64(p[22:])) {
					if err := flush(); err != nil {
						return err
					}
				}
				// Reliable catch-up follows the quiet tail. The sender also
				// forces a checkpoint after 32 continuous updates.
				timer.Reset(settle)
				tick = timer.C
				pending = p
				if err := send(packState(p[22:])); err != nil {
					if err = flush(); err != nil {
						return err
					}
				}
				continue
			}
			if err := flush(); err != nil {
				return err
			}
			if _, err := w.Write(p); err != nil {
				return err
			}
		}
	}
}

type replica struct {
	epoch, last uint64
	ch          uint32
	base        []byte
}

// Caller holds the same lock that commits raw output and attach barriers.
func (s *sink) applyState(p []byte, reliable bool) error {
	if len(p) <= stateHeader || len(p) > maxStatePacket {
		return invalid
	}
	epoch, id, ch, n := le.Uint64(p), le.Uint64(p[8:]), le.Uint32(p[16:]), le.Uint32(p[20:])
	if id == 0 || ch == 0 || n == 0 || n > maxRedraw {
		return invalid
	}
	lane := 1 + ch%lanes
	b := &s.replicas[lane]
	if b.epoch != epoch || b.ch != ch || len(b.base) == 0 || s.ended[lane] {
		if reliable {
			return invalid
		}
		return nil
	}
	if id <= b.last {
		return nil
	}
	data := make([]byte, 9+int(n))
	le.PutUint32(data, ch)
	le.PutUint32(data[5:], n)
	switch p[stateHeader] {
	case 0:
		if err := restore(b.base, p[stateHeader+1:], data[9:]); err != nil {
			return err
		}
	case 1:
		if len(p) != stateHeader+1+int(n) {
			return invalid
		}
		copy(data[9:], p[stateHeader+1:])
	default:
		return invalid
	}
	if _, err := s.writer.Write(data); err != nil {
		return err
	}
	b.last = id
	var ack [12]byte
	le.PutUint32(ack[:], ch)
	le.PutUint64(ack[4:], id)
	return s.receipt(ack)
}

func (s *sink) startState(ctx context.Context, c *quic.Conn, wg *sync.WaitGroup) error {
	stream, err := c.OpenUniStream()
	if err != nil {
		return err
	}
	context.AfterFunc(ctx, func() { stream.CancelWrite(0) })
	// Each of at most 64 channels can divert 64 generations before
	// requiring reliable delivery. Never block the shared output mutex.
	receipts := make(chan [12]byte, 64*64)
	s.receipt = func(a [12]byte) error {
		select {
		case receipts <- a:
			return nil
		case <-ctx.Done():
			return ctx.Err()
		default:
			return invalid
		}
	}
	wg.Add(2)
	go func() {
		defer wg.Done()
		var batch []byte
		timer := time.NewTimer(time.Hour)
		defer timer.Stop()
		var tick <-chan time.Time
		for {
			select {
			case <-ctx.Done():
				return
			case a := <-receipts:
				if len(batch) == 0 {
					timer.Reset(36 * time.Millisecond)
					tick = timer.C
				}
				batch = binary.AppendUvarint(batch, uint64(le.Uint32(a[:])))
				batch = binary.AppendUvarint(batch, le.Uint64(a[4:]))
				if len(batch) < 32 {
					continue
				}
			case <-tick:
			}
			tick = nil
			if _, err := stream.Write(batch); err != nil {
				if ctx.Err() == nil {
					c.CloseWithError(2, "state receipt")
				}
				return
			}
			batch = batch[:0]
		}
	}()
	go func() {
		defer wg.Done()
		for {
			p, e := c.ReceiveDatagram(ctx)
			if e != nil {
				return
			}
			p, e = unpackState(p)
			s.Lock()
			if e == nil && !s.failed {
				e = s.applyState(p, false)
			}
			s.Unlock()
			if e != nil {
				c.CloseWithError(2, "invalid state")
				return
			}
		}
	}()
	return nil
}
