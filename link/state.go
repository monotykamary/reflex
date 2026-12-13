package main

import (
	"bufio"
	"context"
	"encoding/binary"
	"io"
	"os"
	"strconv"
	"sync"
	"time"

	quic "github.com/quic-go/quic-go"
)

func modern(c *quic.Conn) bool {
	p := c.ConnectionState().TLS.NegotiatedProtocol
	return resumable(p) || p == alpn || p == v2Protocol
}
func stateEnabled(c *quic.Conn) bool {
	s := c.ConnectionState()
	return (resumable(s.TLS.NegotiatedProtocol) || s.TLS.NegotiatedProtocol == alpn) && s.SupportsDatagrams.Local && s.SupportsDatagrams.Remote
}

// An epoch is the count of reliable frames already delivered on this lane.
// A state packet never advances that count or participates in v2 history.
// Layout: lane epoch, connection-wide generation, channel, restored length,
// then a patch against the last reliable DATA on this lane.
const stateHeader = 24
const maxStatePacket = 1000
const settle = 85 * time.Millisecond

const (
	// quic-go v0.66 does not expose RFC 9000 ACK frequency or max_ack_delay
	// knobs in quic.Config (hardcoded 25 ms / 2 ack-eliciting packets).
	// Healthy paths run at full 60 Hz (0 ms steady pacing). Adaptive pacing
	// engages only under genuine unacked backpressure; steady redraw pacing
	// is opt-in via REFLEX_LINK_LOW_DATA=1 or REFLEX_LINK_PACE_MS=<ms>.
	burstWindow      = 150 * time.Millisecond
	paceStep1        = 25 * time.Millisecond
	paceStep2        = 50 * time.Millisecond
	lowDataSteady    = 100 * time.Millisecond
	maxOptPace       = 250 * time.Millisecond
	backpressurePace = 40 * time.Millisecond
	pressureBytes    = 48 << 10
	pressureCharges  = 28
	lowDataPressPace = 25 * time.Millisecond
	lowDataPressByte = 44 << 10
	lowDataPressChg  = 44
	coalesceMaxBytes = 4096

	// Healthy 60 Hz batches receipts up to 36 ms quiet / 128 ms max so
	// reverse STREAM traffic stays dense without changing frame rate.
	// Opt-in low-data mode uses 18 ms / 22 ms to piggyback inside quic-go's
	// 25 ms delayed-ACK window on paced datagrams.
	receiptHold            = 36 * time.Millisecond
	receiptMaxDelay        = 128 * time.Millisecond
	lowDataReceiptHold     = 18 * time.Millisecond
	lowDataReceiptMaxDelay = 22 * time.Millisecond
	receiptMaxBatch        = 8
)

func lowDataPace() time.Duration {
	if raw := os.Getenv("REFLEX_LINK_PACE_MS"); raw != "" {
		ms, err := strconv.Atoi(raw)
		if err != nil || ms <= 0 {
			return 0
		}
		return time.Duration(min(ms, int(maxOptPace/time.Millisecond))) * time.Millisecond
	}
	if os.Getenv("REFLEX_LINK_LOW_DATA") == "1" {
		return lowDataSteady
	}
	return 0
}

func optInPace(burst int, steady time.Duration) time.Duration {
	switch {
	case steady <= 0 || burst <= 0:
		return 0
	case burst == 1:
		return min(paceStep1, steady)
	case burst == 2:
		return min(paceStep2, steady)
	default:
		return steady
	}
}

func isStateRecord(p []byte) bool {
	return len(p) >= 22+stateHeader && p[0] == 0 && le.Uint32(p[9:])&redrawMask == redrawMask
}

type charge struct {
	id                 uint64
	original, rendered uint32
	queued             time.Time
}

// An applied receipt includes parser and batching time. Require a queue
// AND a delay longer than the normal receipt window before reducing FPS.
// Retain the slower cadence briefly across batches to prevent oscillation.
type deliveryPace struct {
	interval time.Duration
	until    time.Time
}

func (d *deliveryPace) sample(now time.Time, outstanding uint32, charges []charge) time.Duration {
	var age time.Duration
	if len(charges) > 0 {
		age = now.Sub(charges[0].queued)
	}
	var target time.Duration
	switch {
	case outstanding >= pressureBytes || len(charges) >= pressureCharges:
		target = backpressurePace
	case age >= 400*time.Millisecond && (len(charges) >= 10 || outstanding >= 24<<10):
		target = 33 * time.Millisecond
	case age >= 220*time.Millisecond && (len(charges) >= 7 || outstanding >= 12<<10):
		target = 25 * time.Millisecond
	}
	if !now.Before(d.until) || target >= d.interval {
		d.interval = target
		if target > 0 {
			d.until = now.Add(300 * time.Millisecond)
		}
	}
	return d.interval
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

func (in *inlet) feedback(ctx context.Context, c *wire) {
	s, err := c.AcceptUniStream(ctx)
	if err != nil {
		return
	}
	r := bufio.NewReader(s)
	compact := c.Conn.ConnectionState().TLS.NegotiatedProtocol == compactProtocol
	for {
		ch, err := binary.ReadUvarint(r)
		count := uint64(1)
		if compact {
			count += ch & 7
			ch >>= 3
		}
		if err != nil || ch == 0 || ch > 1<<32-1 {
			break
		}
		id, err := binary.ReadUvarint(r)
		if err != nil || id == 0 || id+count-1 < id {
			break
		}
		for i := range count {
			in.applied(uint32(ch), id+i)
		}
	}
	if ctx.Err() == nil {
		c.CloseWithError(2, "state receipts ended")
	}
}

// Only one latest repair per lane. A quiet tail has a deadline even when
// every datagram disappears. Ordinary writes and FIN always fence that tail.
func (in *inlet) writeStateLane(ctx context.Context, send func([]byte) error, w io.Writer, q <-chan []byte, release func([]byte)) error {
	optPace := lowDataPace()
	var pending []byte
	var sent bool
	var lastSend time.Time
	var lastCh uint32
	var burst int
	timer := time.NewTimer(time.Hour)
	defer timer.Stop()
	var tick <-chan time.Time
	flush := func(tail []byte) error {
		if pending == nil {
			if len(tail) == 0 {
				return nil
			}
			_, err := w.Write(tail)
			return err
		}
		p := pending
		pending = nil
		sent = false
		timer.Stop()
		tick = nil
		in.Lock()
		v := in.views[le.Uint32(p[13:])]
		received := v != nil && v.ack >= le.Uint64(p[30:])
		in.Unlock()
		if received {
			if len(tail) == 0 {
				return nil
			}
			_, err := w.Write(tail)
			return err
		}
		if len(tail) > 0 && len(p)+len(tail) <= coalesceMaxBytes {
			combined := make([]byte, len(p)+len(tail))
			copy(combined, p)
			copy(combined[len(p):], tail)
			_, err := w.Write(combined)
			return err
		}
		if _, err := w.Write(p); err != nil {
			return err
		}
		if len(tail) == 0 {
			return nil
		}
		_, err := w.Write(tail)
		return err
	}
	deliver := func() error {
		if pending == nil {
			return nil
		}
		lastSend = time.Now()
		burst++
		sent = true
		timer.Reset(settle)
		tick = timer.C
		if err := send(packState(pending[22:])); err != nil {
			return flush(nil)
		}
		return nil
	}
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-tick:
			if !sent {
				if err := deliver(); err != nil {
					return err
				}
			} else if err := flush(nil); err != nil {
				return err
			}
		case p, ok := <-q:
			if !ok {
				return flush(nil)
			}
			release(p)
			if isStateRecord(p) {
				ch := le.Uint32(p[13:])
				// A new generation supersedes only this exact channel and epoch.
				if pending != nil && (le.Uint32(pending[13:]) != ch || le.Uint64(pending[22:]) != le.Uint64(p[22:])) {
					if err := flush(nil); err != nil {
						return err
					}
				}
				pending = p
				sent = false
				now := time.Now()
				if lastCh != ch || lastSend.IsZero() || now.Sub(lastSend) >= burstWindow {
					burst = 0
					lastSend = time.Time{}
				}
				lastCh = ch
				in.Lock()
				v := in.views[ch]
				var outstanding uint32
				var charges int
				var interactive bool
				var adaptive time.Duration
				if v != nil {
					outstanding = v.outstanding
					charges = len(v.charges)
					interactive = now.Before(v.interactive)
					if interactive {
						v.pace = deliveryPace{}
					} else if optPace == 0 {
						adaptive = v.pace.sample(now, outstanding, v.charges)
					}
				}
				in.Unlock()
				var pace time.Duration
				if interactive {
					burst = 0
					lastSend = time.Time{}
				} else if optPace > 0 {
					pace = optInPace(burst, optPace)
					if (outstanding >= lowDataPressByte || charges >= lowDataPressChg) && pace > lowDataPressPace {
						pace = lowDataPressPace
					}
				} else {
					pace = adaptive
				}
				if pace == 0 || lastSend.IsZero() || now.Sub(lastSend) >= pace {
					if err := deliver(); err != nil {
						return err
					}
				} else {
					timer.Reset(pace - now.Sub(lastSend))
					tick = timer.C
				}
				continue
			}
			if err := flush(p); err != nil {
				return err
			}
			ch := lastCh
			if len(p) >= 17 && p[0] == 0 {
				ch = le.Uint32(p[13:])
			}
			if ch != 0 {
				in.Lock()
				v := in.views[ch]
				interactive := v != nil && time.Now().Before(v.interactive)
				in.Unlock()
				if interactive {
					burst = 0
					lastSend = time.Time{}
				} else if burst > 0 {
					lastSend = time.Now()
				}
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

func (s *sink) startState(ctx context.Context, c *wire, wg *sync.WaitGroup) error {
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
	compact := c.Conn.ConnectionState().TLS.NegotiatedProtocol == compactProtocol
	wg.Add(2)
	go func() {
		defer wg.Done()
		hold, maxDelay := receiptHold, receiptMaxDelay
		if lowDataPace() > 0 {
			hold, maxDelay = lowDataReceiptHold, lowDataReceiptMaxDelay
		}
		var batch [receiptMaxBatch][12]byte
		var deadline, lastReceipt time.Time
		var count int
		timer := time.NewTimer(time.Hour)
		defer timer.Stop()
		var tick <-chan time.Time
		appendReceipt := func(a [12]byte) {
			batch[count] = a
			count++
		}
		drain := func() {
			for count < receiptMaxBatch {
				select {
				case a := <-receipts:
					appendReceipt(a)
				default:
					return
				}
			}
		}
		for {
			select {
			case <-ctx.Done():
				return
			case a := <-receipts:
				now := time.Now()
				// At slower cadences, return the receipt within the transport
				// ACK window instead of waiting for another paint.
				quiet := hold
				if !lastReceipt.IsZero() && now.Sub(lastReceipt) >= 24*time.Millisecond {
					quiet = lowDataReceiptHold
				}
				lastReceipt = now
				if count == 0 {
					deadline = now.Add(maxDelay)
					tick = timer.C
				}
				appendReceipt(a)
				drain()
				if wait := min(quiet, time.Until(deadline)); count < receiptMaxBatch && wait > 0 {
					timer.Reset(wait)
					continue
				}
			case <-tick:
				drain()
			}
			timer.Stop()
			tick = nil
			if _, err := stream.Write(packReceipts(batch[:count], compact)); err != nil {
				if ctx.Err() == nil {
					c.CloseWithError(2, "state receipt")
				}
				return
			}
			count = 0
		}
	}()
	go func() {
		defer wg.Done()
		for {
			p, e := c.ReceiveDatagram(ctx)
			if e != nil {
				return
			}
			if compact {
				p, e = expandPaint(p)
			}
			if e == nil {
				p, e = unpackState(p)
			}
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
