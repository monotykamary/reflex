package main

import (
	"context"
	"crypto/rand"
	"crypto/tls"
	"errors"
	"io"
	"sync"
	"syscall"
	"time"

	quic "github.com/quic-go/quic-go"
)

const compactProtocol = "reflex-hc/6"
const semanticProtocol = "reflex-hc/5"

func semanticState(p string) bool { return p == compactProtocol || p == semanticProtocol }
func resumable(p string) bool     { return semanticState(p) || p == resumeProtocol }

const resumeProtocol = "reflex-hc/4"
const window = 256 << 10

type capability [32]byte
type replacement struct {
	c       *quic.Conn
	control *quic.Stream
}
type parked struct {
	peer string
	next chan replacement
}
type registry struct {
	sync.Mutex
	entries map[capability]parked
}

func (r *registry) claim(token capability, p replacement) bool {
	r.Lock()
	defer r.Unlock()
	e, ok := r.entries[token]
	if !ok || e.peer != string(p.c.ConnectionState().TLS.PeerCertificates[0].Raw) {
		return false
	}
	select {
	case e.next <- p:
		delete(r.entries, token)
		return true
	default:
		return false
	}
}

// Each half-stream has a single consumer. Its logical position survives path
// changes, including bytes already copied into a parser's read-ahead buffer.
type half struct {
	io.Reader
	io.WriteCloser
}
type pathSet struct {
	*quic.Conn
	streams [lanes + 1]half
	changed chan struct{}
}
type progress struct {
	read, sent uint64
	tail       []byte
	fin        bool
	write      sync.Mutex
}

func (p *progress) record(b []byte, retain bool) {
	p.sent += uint64(len(b))
	if !retain {
		return
	}
	if len(b) >= window {
		p.tail = append(p.tail[:0], b[len(b)-window:]...)
		return
	}
	if len(p.tail)+len(b) > window {
		p.tail = p.tail[len(p.tail)+len(b)-window:]
	}
	p.tail = append(p.tail, b...)
}
func (p *progress) remaining(offset uint64) ([]byte, error) {
	if offset > p.sent || p.sent-offset > uint64(len(p.tail)) {
		return nil, invalid
	}
	return p.tail[len(p.tail)-int(p.sent-offset):], nil
}

type wire struct {
	*quic.Conn       // initial negotiation only
	ctx              context.Context
	cancel           context.CancelFunc
	gate             sync.RWMutex
	current          *pathSet
	pos              [lanes + 1]progress
	server           bool
	opened, accepted int
	receiptStop      chan struct{}
	stopOnce         sync.Once
}

func plain(c *quic.Conn) *wire           { return &wire{Conn: c, ctx: c.Context()} }
func (w *wire) Context() context.Context { return w.ctx }
func (w *wire) path() *pathSet           { w.gate.RLock(); defer w.gate.RUnlock(); return w.current }
func (w *wire) CloseWithError(code quic.ApplicationErrorCode, reason string) error {
	if w.cancel == nil {
		return w.Conn.CloseWithError(code, reason)
	}
	w.cancel()
	return w.path().CloseWithError(code, reason)
}
func (w *wire) SendDatagram(b []byte) error {
	if w.cancel == nil {
		return w.Conn.SendDatagram(b)
	}
	return w.path().SendDatagram(b)
}
func (w *wire) ReceiveDatagram(ctx context.Context) ([]byte, error) {
	if w.cancel == nil {
		return w.Conn.ReceiveDatagram(ctx)
	}
	for {
		p := w.path()
		b, err := p.ReceiveDatagram(ctx)
		if err == nil {
			return b, nil
		}
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-p.changed:
		}
	}
}

type logical struct {
	w *wire
	i int
}

func (l logical) Read(b []byte) (int, error) {
	w := l.w
	for {
		w.gate.RLock()
		p := w.current
		n, err := p.streams[l.i].Read(b)
		w.pos[l.i].read += uint64(n)
		w.gate.RUnlock()
		if err == nil || err == io.EOF || isStreamReset(err) {
			return n, err
		}
		if n > 0 {
			return n, nil
		}
		select {
		case <-p.changed:
		case <-w.ctx.Done():
			return 0, err
		}
	}
}
func isStreamReset(err error) bool {
	var reset *quic.StreamError
	return errors.As(err, &reset)
}
func (l logical) Write(b []byte) (int, error) {
	w := l.w
	total := 0
	var stop <-chan struct{}
	if l.i == 1 && !w.server {
		stop = w.receiptStop
	}
	for len(b) > 0 {
		x := &w.pos[l.i]
		x.write.Lock()
		w.gate.RLock()
		p := w.current
		n, err := p.streams[l.i].Write(b)
		x.record(b[:n], w.server || l.i != 0)
		w.gate.RUnlock()
		x.write.Unlock()
		total += n
		b = b[n:]
		if isStreamReset(err) {
			return total, err
		}
		if err != nil {
			select {
			case <-p.changed:
			case <-w.ctx.Done():
				return total, err
			case <-stop:
				return total, err
			}
		}
	}
	return total, nil
}
func (l logical) Close() error {
	w := l.w
	x := &w.pos[l.i]
	x.write.Lock()
	defer x.write.Unlock()
	w.gate.RLock()
	defer w.gate.RUnlock()
	x.fin = true
	err := w.current.streams[l.i].Close()
	if err != nil && !isStreamReset(err) && w.ctx.Err() == nil {
		// The replacement writer sends FIN after any missing suffix.
		w.current.CloseWithError(4, "FIN interrupted")
		return nil
	}
	return err
}
func (l logical) CancelWrite(code quic.StreamErrorCode) {
	if !l.w.server && l.i == 1 {
		l.w.stopOnce.Do(func() { close(l.w.receiptStop) })
	}
	if s, ok := l.w.path().streams[l.i].WriteCloser.(sender); ok {
		s.CancelWrite(code)
	}
}
func (l logical) StreamID() quic.StreamID { return quic.StreamID((l.i-1)*4 + 3) }

type sender interface {
	io.WriteCloser
	CancelWrite(quic.StreamErrorCode)
}
type receiver interface {
	io.Reader
	StreamID() quic.StreamID
}

func (w *wire) OpenUniStreamSync(ctx context.Context) (sender, error) {
	if w.cancel == nil {
		return w.Conn.OpenUniStreamSync(ctx)
	}
	if w.opened >= lanes || !w.server && w.opened > 0 {
		return nil, invalid
	}
	w.opened++
	return logical{w, w.opened}, nil
}
func (w *wire) OpenUniStream() (sender, error) { return w.OpenUniStreamSync(w.ctx) }
func (w *wire) AcceptUniStream(ctx context.Context) (receiver, error) {
	if w.cancel == nil {
		return w.Conn.AcceptUniStream(ctx)
	}
	if w.accepted >= lanes || w.server && w.accepted > 0 {
		return nil, invalid
	}
	w.accepted++
	return logical{w, w.accepted}, nil
}

// Open every lane before publishing the replacement. QUIC only advertises
// a unidirectional stream once it has data, hence the fixed lane preface.
func establish(ctx context.Context, r replacement, server bool) (*pathSet, error) {
	p := &pathSet{Conn: r.c, changed: make(chan struct{})}
	p.streams[0] = half{r.control, r.control}
	out, in := 1, lanes
	if server {
		out, in = in, out
	}
	deadline, _ := ctx.Deadline()
	for i := 1; i <= out; i++ {
		s, e := r.c.OpenUniStreamSync(ctx)
		if e != nil {
			return nil, e
		}
		s.SetWriteDeadline(deadline)
		if _, e = s.Write([]byte{byte(i)}); e != nil {
			return nil, e
		}
		s.SetWriteDeadline(time.Time{})
		p.streams[i].WriteCloser = s
	}
	for i := 1; i <= in; i++ {
		s, e := r.c.AcceptUniStream(ctx)
		if e != nil {
			return nil, e
		}
		s.SetReadDeadline(deadline)
		var id [1]byte
		if _, e = io.ReadFull(s, id[:]); e != nil {
			return nil, e
		}
		lane := int(id[0])
		if lane == 0 || lane > in || p.streams[lane].Reader != nil || int(s.StreamID()/4)+1 != lane {
			return nil, invalid
		}
		s.SetReadDeadline(time.Time{})
		p.streams[lane].Reader = s
	}
	return p, nil
}

// Quiesce the failed path before taking positions. Never retransmit hc
// stdin. If any accepted input is ambiguous, fail the attachment closed.
func (w *wire) swap(ctx context.Context, r replacement) error {
	old := w.path()
	p, err := establish(ctx, r, w.server)
	if err != nil {
		return err
	}
	old.CloseWithError(4, "replace")
	wake := context.AfterFunc(ctx, func() { r.c.CloseWithError(4, "replacement deadline") })
	defer wake()
	// Hold writers out until all replay goroutines own their respective lanes.
	for i := range w.pos {
		w.pos[i].write.Lock()
	}
	var replay [lanes + 1][]byte
	w.gate.Lock()
	defer w.gate.Unlock()
	defer func() {
		for i := range w.pos {
			x := &w.pos[i]
			if w.current != p || p.streams[i].WriteCloser == nil {
				x.write.Unlock()
				continue
			}
			go func(i int) {
				defer x.write.Unlock()
				s := p.streams[i].WriteCloser
				if len(replay[i]) > 0 {
					if _, err := s.Write(replay[i]); err != nil {
						p.CloseWithError(4, "replay interrupted")
						return
					}
				}
				if x.fin {
					if s.Close() != nil {
						p.CloseWithError(4, "FIN interrupted")
					}
				}
			}(i)
		}
	}()
	var positions [8 * (lanes + 1)]byte
	for i := range w.pos {
		le.PutUint64(positions[8*i:], w.pos[i].read)
	}
	if _, err = r.control.Write(positions[:]); err != nil {
		return err
	}
	if _, err = io.ReadFull(r.control, positions[:]); err != nil {
		return err
	}
	for i := range w.pos {
		replay[i], err = w.pos[i].remaining(le.Uint64(positions[8*i:]))
		if err != nil {
			return err
		}
	}
	// Both sides must agree before either parser can consume new bytes.
	if _, err = r.control.Write([]byte{1}); err != nil {
		return err
	}
	var ok [1]byte
	if _, err = io.ReadFull(r.control, ok[:]); err != nil {
		return err
	}
	if ok[0] != 1 {
		return invalid
	}
	if w.ctx.Err() != nil {
		return w.ctx.Err()
	}
	r.control.SetDeadline(time.Time{})
	w.current = p
	close(old.changed)
	return nil
}

func retryable(c *quic.Conn) bool {
	var e *quic.ApplicationError
	return !errors.As(context.Cause(c.Context()), &e) || e.ErrorCode == 4
}

func (w *wire) maintain(reg *registry, addr, session string, conf *tls.Config, token capability, next chan replacement) {
	defer func() {
		if w.ctx.Err() == nil {
			w.CloseWithError(2, "continuation ended")
		} else {
			w.path().CloseWithError(0, "finished")
		}
	}()
	for {
		p := w.path()
		var r replacement
		select {
		case <-w.ctx.Done():
			return
		case r = <-next:
		case <-p.Context().Done():
			if !retryable(p.Conn) {
				return
			}
		}
		ttl := 50 * time.Second
		if w.server {
			ttl = 60 * time.Second
		}
		budget, stop := context.WithTimeout(w.ctx, ttl)
		ok := w.recoverPath(budget, r, reg, addr, session, conf, &token, next)
		stop()
		if !ok {
			return
		}
	}
}

// A dropped handshake can be retried within the original deadline. Only
// publish the replacement capability once both position vectors agree.
func (w *wire) recoverPath(budget context.Context, r replacement, reg *registry, addr, session string, conf *tls.Config, token *capability, next chan replacement) bool {
	for budget.Err() == nil {
		var err error
		if r.c == nil {
			if w.server {
				select {
				case r = <-next:
				case <-budget.Done():
					return false
				}
			} else {
				dial, cancel := context.WithTimeout(budget, 2*time.Second)
				r.c, err = connect(dial, addr, conf)
				cancel()
				if err != nil && !errors.Is(precommit(err), unavailable) && !errors.Is(err, syscall.ENETDOWN) && !errors.Is(err, syscall.EHOSTDOWN) && !errors.Is(err, syscall.EADDRNOTAVAIL) {
					return false
				}
			}
		}
		if r.c != nil {
			attempt, cancel := context.WithTimeout(budget, 5*time.Second)
			candidate := *token
			err = w.replace(attempt, &r, session, &candidate)
			cancel()
			if err == nil {
				if w.server {
					reg.Lock()
					reg.entries[candidate] = parked{string(w.Conn.ConnectionState().TLS.PeerCertificates[0].Raw), next}
					reg.Unlock()
				}
				*token = candidate
				return true
			}
			var app *quic.ApplicationError
			if errors.Is(err, invalid) || errors.As(err, &app) && app.ErrorCode != 4 {
				r.c.CloseWithError(2, "resume refused")
				return false
			}
			if w.server {
				reg.Lock()
				reg.entries[*token] = parked{string(w.Conn.ConnectionState().TLS.PeerCertificates[0].Raw), next}
				reg.Unlock()
			}
			r.c.CloseWithError(4, "replacement interrupted")
			r = replacement{}
		}
		if !w.server {
			select {
			case <-budget.Done():
				return false
			case <-time.After(250 * time.Millisecond):
			}
		}
	}
	return false
}

func (w *wire) replace(ctx context.Context, r *replacement, session string, token *capability) error {
	if r.c.ConnectionState().TLS.NegotiatedProtocol != w.Conn.ConnectionState().TLS.NegotiatedProtocol || stateEnabled(r.c) != stateEnabled(w.Conn) {
		return invalid
	}
	deadline, _ := ctx.Deadline()
	if !w.server {
		var err error
		r.control, err = r.c.OpenStreamSync(ctx)
		if err != nil {
			return err
		}
		r.control.SetDeadline(deadline)
		if _, err = r.control.Write(append([]byte{byte(len(session))}, session...)); err != nil {
			return err
		}
		var ready [5]byte
		if _, err = io.ReadFull(r.control, ready[:]); err != nil {
			return err
		}
		if string(ready[:]) != "READY" {
			return invalid
		}
		if _, err = r.control.Write(append([]byte{2}, token[:]...)); err != nil {
			return err
		}
	} else {
		r.control.SetDeadline(deadline)
	}
	if err := w.issue(nil, nil, token, r.control); err != nil {
		return err
	}
	return w.swap(ctx, *r)
}
func (w *wire) issue(reg *registry, next chan replacement, token *capability, s *quic.Stream) error {
	if !w.server {
		_, err := io.ReadFull(s, token[:])
		return err
	}
	rand.Read(token[:])
	if reg != nil {
		reg.Lock()
		reg.entries[*token] = parked{string(w.Conn.ConnectionState().TLS.PeerCertificates[0].Raw), next}
		reg.Unlock()
	}
	_, err := s.Write(token[:])
	return err
}

func retained(parent context.Context, r replacement, reg *registry, addr, session string, conf *tls.Config) (*wire, error) {
	w := plain(r.c)
	w.server = reg != nil
	if !w.server {
		w.receiptStop = make(chan struct{})
	}
	var next chan replacement
	if w.server {
		next = make(chan replacement, 1)
	}
	var token capability
	ctx, stop := context.WithTimeout(parent, 5*time.Second)
	defer stop()
	deadline, _ := ctx.Deadline()
	r.control.SetDeadline(deadline)
	err := w.issue(reg, next, &token, r.control)
	if err == nil {
		w.current, err = establish(ctx, r, w.server)
	}
	if err != nil {
		if reg != nil {
			reg.Lock()
			delete(reg.entries, token)
			reg.Unlock()
			select {
			case extra := <-next:
				extra.c.CloseWithError(2, "setup failed")
			default:
			}
		}
		return nil, err
	}
	r.control.SetDeadline(time.Time{})
	w.ctx, w.cancel = context.WithCancel(parent)
	go func() {
		w.maintain(reg, addr, session, conf, token, next)
		if reg != nil {
			reg.Lock()
			for k, e := range reg.entries {
				if e.next == next {
					delete(reg.entries, k)
				}
			}
			reg.Unlock()
			select {
			case extra := <-next:
				extra.c.CloseWithError(2, "expired")
			default:
			}
		}
	}()
	return w, nil
}
