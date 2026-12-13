package main

import (
	"bufio"
	"bytes"
	"compress/flate"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"sync"
)

// One ordered RPC stream and eight independent output streams. A frame
// carries the count of preceding RPCs so attach always precedes first data.
const lanes = 8
const maxFrame = 16 << 20

var le = binary.LittleEndian
var invalid = errors.New("invalid Reflex frame")

func hello(r *bufio.Reader, w io.Writer) (bool, error) {
	line, err := r.ReadSlice('\n')
	if err != nil && err != io.EOF && err != bufio.ErrBufferFull {
		return false, err
	}
	if _, err = w.Write(line); err != nil {
		return false, err
	}
	var h struct{ Result struct{ Framed bool } }
	if json.Unmarshal(line, &h) == nil && h.Result.Framed {
		return true, nil
	}
	_, err = io.Copy(w, r)
	return false, err
}

func sendFrames(conn *wire, control io.ReadWriter, output io.Reader, upstream *inlet) error {
	r := bufio.NewReaderSize(output, 65536)
	if framed, err := hello(r, control); !framed || err != nil {
		return err
	}
	state := upstream != nil && stateEnabled(conn.Conn)
	var anchors [lanes + 1]anchor
	var generation uint64
	if state {
		go upstream.feedback(conn.Context(), conn)
	}
	var queues [lanes + 1]chan []byte
	var wg sync.WaitGroup
	defer func() {
		if queues[0] != nil {
			conn.CloseWithError(2, "aborted")
		}
		defer wg.Wait()
		for _, q := range queues {
			if q != nil {
				close(q)
			}
		}
	}()
	// Bound queued payload memory even for bursts of large file frames.
	budget := make(chan struct{}, 32768)
	for i := range queues {
		var w io.Writer = control
		if i > 0 {
			s, err := conn.OpenUniStreamSync(conn.Context())
			if err != nil {
				return err
			}
			if _, err = s.Write([]byte{byte(i)}); err != nil {
				return err
			}
			w = s
		}
		q := make(chan []byte, 8192)
		queues[i] = q
		wg.Add(1)
		go func() {
			defer wg.Done()
			if i > 0 {
				defer w.(io.Closer).Close()
			}
			if state && i > 0 {
				send := conn.SendDatagram
				if conn.Conn.ConnectionState().TLS.NegotiatedProtocol == compactProtocol {
					send = func(p []byte) error { return conn.SendDatagram(compressPaint(p)) }
				}
				err := upstream.writeStateLane(conn.Context(), send, w, q, func(data []byte) {
					for n := 0; n < len(data); n += 1024 {
						<-budget
					}
				})
				if err != nil {
					conn.CloseWithError(2, "state write failed")
				}
				return
			}
			for data := range q {
				_, err := w.Write(data)
				for n := 0; n < len(data); n += 1024 {
					<-budget
				}
				if err != nil {
					conn.CloseWithError(2, "write failed")
					return
				}
			}
		}()
	}
	enqueue := func(lane uint32, data []byte) error {
		for n := 0; n < len(data); n += 1024 {
			select {
			case budget <- struct{}{}:
			case <-conn.Context().Done():
				return conn.Context().Err()
			}
		}
		select {
		case queues[lane] <- data:
		case <-conn.Context().Done():
			return conn.Context().Err()
		}
		return nil
	}
	var rpc uint64
	var sent [lanes + 1]uint64
	var previous [lanes + 1][3]uint64
	terminals := map[uint32]bool{}
	v2 := modern(conn.Conn)
	semantic := semanticState(conn.Conn.ConnectionState().TLS.NegotiatedProtocol)
	var resources [lanes + 1]resourceSlot
	bases := history{}
	var packed bytes.Buffer
	encoder, _ := flate.NewWriter(&packed, flate.BestSpeed)
	for {
		var header [9]byte
		if _, err := io.ReadFull(r, header[:]); err != nil {
			if err != io.EOF {
				return err
			}
			for i, q := range queues {
				close(q)
				queues[i] = nil
			}
			wg.Wait()
			return conn.Context().Err()
		}
		ch, kind, n := le.Uint32(header[:]), header[4], le.Uint32(header[5:])
		if n > maxFrame {
			return invalid
		}
		data := make([]byte, 21+int(n))
		copy(data[12:], header[:])
		body := data[21:]
		if _, err := io.ReadFull(r, body); err != nil {
			return err
		}
		lane := 1 + ch%lanes
		dependency := rpc
		if ch == 0 {
			dependency = 0
			lane = 0
			rpc++
			// A datagram must never bypass an intervening RPC. Retire all
			// active epochs. Count the empty barrier on its lane before computing
			// any channel-reuse dependency, even if the tail was already ACKed.
			for i, b := range anchors {
				if b.count > 0 {
					fence := make([]byte, 22)
					le.PutUint32(fence[9:], redrawMask)
					le.PutUint32(fence[13:], b.ch)
					if err := enqueue(uint32(i), fence); err != nil {
						return err
					}
					sent[i]++
				}
			}
			clear(anchors[:])
			if kind == 0 && n <= 1<<20 {
				var reply struct {
					ID     json.RawMessage
					Result struct {
						Channel  uint32
						Terminal map[string]any
					}
				}
				validReply := json.Unmarshal(body, &reply) == nil
				if validReply && reply.Result.Channel == 0 && upstream != nil {
					upstream.bind(reply.ID, 0, false)
				}
				if validReply && reply.Result.Channel != 0 {
					// Drain the previous generation before delivering a reused channel ID.
					if upstream != nil {
						upstream.bind(reply.ID, reply.Result.Channel, reply.Result.Terminal != nil)
						if state {
							upstream.dimensions(reply.Result.Channel, reply.Result.Terminal)
						}
					}
					previous := 1 + reply.Result.Channel%lanes
					dependency = sent[previous]<<4 | uint64(previous)
					anchors[previous] = anchor{}
					resources[previous].drop(reply.Result.Channel)
					delete(bases, reply.Result.Channel)
					delete(terminals, reply.Result.Channel)
					if reply.Result.Terminal != nil && len(terminals) < 64 {
						terminals[reply.Result.Channel] = true
					}
				}
			}
		} else if kind == 2 {
			if upstream != nil {
				upstream.bind(nil, ch, false)
			}
			delete(bases, ch)
			delete(terminals, ch)
			resources[lane].drop(ch)
		}
		var packet []byte
		if state && ch != 0 {
			if kind == 0 && !terminals[ch] {
				upstream.facts(ch, body)
			}
			if kind == 0 && terminals[ch] {
				generation++
				packet = upstream.project(&anchors[lane], generation, ch, body)
			}
			if packet == nil {
				anchors[lane] = anchor{}
				if kind == 0 && terminals[ch] && n <= maxRedraw {
					anchors[lane] = anchor{ch: ch, epoch: sent[lane] + 1, base: bytes.Clone(body)}
				}
			}
		}
		if packet != nil {
			// A v3 repair is an out-of-band record. It never changes the v2
			// header dictionary, lane sequence, or a reuse barrier.
			data = make([]byte, 22, len(packet)+22)
			le.PutUint32(data[9:], redrawMask|uint32(len(packet)))
			le.PutUint32(data[13:], ch)
			data = append(data, packet...)
		} else {
			if !state && kind == 0 && ch != 0 && upstream != nil {
				skip, err := upstream.replace(ch, body, r)
				if err != nil {
					return err
				}
				if skip {
					continue
				}
			}
			sent[lane]++
			le.PutUint64(data, dependency)
			// Independent DEFLATE blocks, only on terminal DATA. A shorter wire
			// length indicates compression. Never share history with files or RPC.
			var flags uint32
			var ref []byte
			if semantic && kind == 0 && terminals[ch] {
				flags, ref = resources[lane].send(ch, body)
			}
			if flags == 0 && v2 && kind == 0 && terminals[ch] && n >= 32 && n <= maxRedraw && bytes.Contains(body, []byte("\x1b[")) {
				flags = redrawBase
				patch := redraw(bases[ch], body)
				bases[ch] = bytes.Clone(body)
				if len(patch) > 0 && len(patch) < len(body)/2 {
					flags = redrawDiff
					data = append(data[:21], patch...)
				}
			}
			// A mixed image/text frame may compress better as a whole.
			if flags != redrawDiff && (ref == nil || len(ref) > 64) && kind == 0 && terminals[ch] && n >= 256 && n <= 1<<20 {
				packed.Reset()
				encoder.Reset(&packed)
				if _, err := encoder.Write(body); err != nil {
					return err
				}
				if err := encoder.Close(); err != nil {
					return err
				}
				if packed.Len() < len(body) && (ref == nil || packed.Len() < len(ref)) {
					if ref != nil {
						flags = resourceSeed | (flags & resourceReset)
						ref = nil
					}
					data = append(data[:21], packed.Bytes()...)
				}
			}
			if ref != nil {
				data = append(data[:21], ref...)
			}
			le.PutUint32(data[8:], flags|uint32(len(data)-21))
			// A nonzero tag reuses the preceding lane header. Always fence on
			// channel, RPC dependency and original length, even for identical data.
			if v2 && lane != 0 {
				key := [3]uint64{dependency, uint64(ch), uint64(n)}
				if flags == redrawDiff && key == previous[lane] && len(data)-21 <= 255 {
					data = bytes.Clone(data[20:])
					data[0] = byte(len(data) - 1)
				} else {
					data = append([]byte{0}, data...)
				}
				if flags&redrawMask != 0 {
					previous[lane] = key
				} else {
					previous[lane] = [3]uint64{}
				}
			}
		}
		if err := enqueue(lane, data); err != nil {
			return err
		}
	}
}

type sink struct {
	semantic bool
	v2       bool
	replicas [lanes + 1]replica
	receipt  func([12]byte) error
	sync.Mutex
	writer  io.Writer
	changed *sync.Cond
	counts  [lanes + 1]uint64
	ended   [lanes + 1]bool
	failed  bool
}

func (s *sink) emit(lane byte, seq uint64, data []byte) error {
	s.Lock()
	defer s.Unlock()
	var dep byte
	if lane == 0 {
		dep = byte(seq & 15)
		seq >>= 4
		if dep > lanes || dep == 0 && seq != 0 {
			return invalid
		}
	}
	for seq > s.counts[dep] && !s.ended[dep] && !s.failed {
		s.changed.Wait()
	}
	if s.failed || seq > s.counts[dep] {
		return invalid
	}
	if len(data) > 0 {
		if _, err := s.writer.Write(data); err != nil {
			return err
		}
	}
	s.counts[lane]++
	if s.receipt != nil && lane != 0 {
		b := replica{epoch: s.counts[lane]}
		if len(data) > 9 && data[4] == 0 && len(data) <= maxRedraw+9 {
			b.ch = le.Uint32(data)
			b.base = data[9:]
		}
		s.replicas[lane] = b
	}
	s.changed.Broadcast()
	return nil
}
func (s *sink) read(r io.Reader, lane byte) error {
	bases := history{}
	var slot resourceSlot
	var previous [21]byte
	for {
		var h [21]byte
		if s.v2 && lane != 0 {
			var tag [1]byte
			if _, err := io.ReadFull(r, tag[:]); err != nil {
				if err == io.EOF {
					return nil
				}
				return err
			}
			if tag[0] != 0 {
				if le.Uint32(previous[8:])&redrawMask == 0 {
					return invalid
				}
				h = previous
				le.PutUint32(h[8:], redrawDiff|uint32(tag[0]))
			} else if _, err := io.ReadFull(r, h[:]); err != nil {
				return invalid
			}
			if le.Uint32(h[8:])&redrawMask != redrawMask {
				previous = h
			}
		} else if _, err := io.ReadFull(r, h[:]); err != nil {
			if err == io.EOF {
				return nil
			}
			return err
		}
		seq, wire, ch, n := le.Uint64(h[:]), le.Uint32(h[8:]), le.Uint32(h[12:]), le.Uint32(h[17:])
		flags := wire & redrawMask
		resource := wire & resourceMask
		wire &^= redrawMask | resourceMask
		if resource != 0 && (!s.semantic || flags != 0 || ch == 0 || h[16] != 0 || n < 256 || n > 1<<20 || (resource&^resourceReset != resourceRef && resource&^resourceReset != resourceSeed)) {
			return invalid
		}
		if flags == redrawMask && s.receipt != nil && lane != 0 {
			if ch == 0 || wire > maxStatePacket || seq != 0 || n != 0 || h[16] != 0 || lane != byte(1+ch%lanes) {
				return invalid
			}
			if wire == 0 {
				if err := s.emit(lane, 0, nil); err != nil {
					return err
				}
				continue
			}
			if wire <= stateHeader {
				return invalid
			}
			p := make([]byte, wire)
			if _, err := io.ReadFull(r, p); err != nil {
				return err
			}
			if le.Uint32(p[16:]) != ch {
				return invalid
			}
			s.Lock()
			err := s.applyState(p, true)
			s.Unlock()
			if err != nil {
				return err
			}
			continue
		}
		if flags != 0 && (!s.v2 || flags == redrawMask || n > maxRedraw || n < 32 || ch == 0 || h[16] != 0) {
			return invalid
		}
		if wire > n || n > maxFrame || ch == 0 && lane != 0 || ch != 0 && byte(1+ch%lanes) != lane {
			return invalid
		}
		data := make([]byte, 9+int(n))
		copy(data, h[12:])
		if resource&resourceReset != 0 {
			slot = resourceSlot{ch: ch}
		}
		if resource&resourceRef != 0 {
			if slot.ch != ch || wire >= n {
				return invalid
			}
			ref := make([]byte, wire)
			if _, err := io.ReadFull(r, ref); err != nil {
				return err
			}
			restored, err := slot.cache.decode(ref, int(n))
			if err != nil || len(restored) != int(n) {
				return invalid
			}
			copy(data[9:], restored)
		} else if flags == redrawDiff {
			patch := make([]byte, wire)
			if _, err := io.ReadFull(r, patch); err != nil {
				return err
			}
			if err := restore(bases[ch], patch, data[9:]); err != nil {
				return err
			}
		} else if wire == n {
			if _, err := io.ReadFull(r, data[9:]); err != nil {
				return err
			}
		} else {
			if n > 1<<20 || ch == 0 || h[16] != 0 {
				return invalid
			}
			buf := make([]byte, wire)
			if _, err := io.ReadFull(r, buf); err != nil {
				return err
			}
			br := bytes.NewReader(buf)
			decoder := flate.NewReader(br)
			_, err := io.ReadFull(decoder, data[9:])
			var extra [1]byte
			count, end := decoder.Read(extra[:])
			decoder.Close()
			if err != nil || count != 0 || end != io.EOF || br.Len() != 0 {
				return invalid
			}
		}
		if resource&resourceSeed != 0 {
			spans := scanResources(data[9:])
			if len(spans) == 0 || slot.ch != ch {
				return invalid
			}

			// A compressed literal can still hit and refresh the cache.
			slot.cache.encodeSpans(data[9:], spans)
		}
		if h[16] == 2 {
			slot.drop(ch)
			delete(bases, ch)
		}
		if flags != 0 {
			if bases[ch] == nil && len(bases) >= 64 {
				clear(bases)
				return invalid
			}
			bases[ch] = data[9:]
		}
		if err := s.emit(lane, seq, data); err != nil {
			return err
		}
	}
}
func receiveFrames(conn *wire, control io.ReadWriter, stdout io.Writer) error {
	r := bufio.NewReaderSize(control, 65536)
	if framed, err := hello(r, stdout); !framed || err != nil {
		return err
	}
	s := &sink{semantic: semanticState(conn.Conn.ConnectionState().TLS.NegotiatedProtocol), writer: stdout, v2: modern(conn.Conn)}
	s.changed = sync.NewCond(&s.Mutex)
	if stateEnabled(conn.Conn) {
		ctx, cancel := context.WithCancel(conn.Context())
		var wg sync.WaitGroup
		if err := s.startState(ctx, conn, &wg); err != nil {
			cancel()
			return err
		}
		defer func() { cancel(); wg.Wait() }()
	}
	defer func() { s.Lock(); s.failed = true; s.changed.Broadcast(); s.Unlock() }()
	done := make(chan error, lanes+1)
	read := func(reader io.Reader, lane byte) {
		err := s.read(reader, lane)
		s.Lock()
		s.ended[lane] = true
		if err != nil {
			s.failed = true
			conn.CloseWithError(2, "invalid stream")
		}
		s.changed.Broadcast()
		s.Unlock()
		done <- err
	}
	go read(r, 0)
	for i := 1; i <= lanes; i++ {
		stream, err := conn.AcceptUniStream(conn.Context())
		if err != nil {
			return err
		}
		go func() {
			var id [1]byte
			if _, err := io.ReadFull(stream, id[:]); err != nil || uint64(id[0]) != uint64(stream.StreamID())/4+1 || id[0] > lanes {
				conn.CloseWithError(2, "invalid lane")
				done <- invalid
				return
			}
			read(stream, id[0])
		}()
	}
	for range lanes + 1 {
		if err := <-done; err != nil {
			return err
		}
	}
	return nil
}
