// reflex-link carries the local hc machine protocol directly over QUIC.
// Each server exposes one fixed hc session, never a remote shell command.
package main

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"syscall"
	"time"

	quic "github.com/quic-go/quic-go"
)

const alpn = "reflex-hc/3"
const v2Protocol = "reflex-hc/2"

var validName = regexp.MustCompile("^[a-zA-Z0-9_][a-zA-Z0-9_.@-]{0,199}$")
var unavailable = errors.New("direct link unavailable before commit")
var usage = errors.New("usage: reflex-link init | allow NAME CLIENT_CERT | invite NAME CLIENT_CERT HOST:PORT[,HOST:PORT] | pair TARGET INVITE | pair TARGET HOST:PORT SERVER_CERT | serve IP:PORT [SESSION] | dial TARGET [SESSION] | probe TARGET [SESSION] | relay IP:PORT LEFT RIGHT | path RELAY listen|forward PORT")

type identity struct {
	Certificate string
	Key         []byte
}
type endpoint struct {
	Address     string
	Certificate string
}

var b64 = base64.RawURLEncoding

func save(path string, value any) error {
	data, err := json.Marshal(value)
	if err != nil {
		return err
	}
	file, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	if _, err = file.Write(data); err != nil {
		file.Close()
		return err
	}
	return file.Close()
}
func load(path string, v any) error {
	data, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	return json.Unmarshal(data, v)
}
func initIdentity(path string) error {
	var id identity
	if err := load(path, &id); errors.Is(err, os.ErrNotExist) {
		pub, key, err := ed25519.GenerateKey(rand.Reader)
		if err != nil {
			return err
		}
		serial, err := rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 128))
		if err != nil {
			return err
		}
		cert := &x509.Certificate{SerialNumber: serial, Subject: pkix.Name{CommonName: "Reflex link"}, DNSNames: []string{"reflex.invalid"},
			NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().AddDate(3, 0, 0), KeyUsage: x509.KeyUsageDigitalSignature,
			ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth, x509.ExtKeyUsageClientAuth}}
		raw, err := x509.CreateCertificate(rand.Reader, cert, cert, pub, key)
		if err != nil {
			return err
		}
		id = identity{b64.EncodeToString(raw), key.Seed()}
		if err = save(path, id); err != nil {
			return err
		}
	} else if err != nil {
		return err
	}
	fmt.Println(id.Certificate)
	return nil
}

func public(value string) (*x509.Certificate, error) {
	raw, err := b64.DecodeString(value)
	if err != nil {
		return nil, err
	}
	cert, err := x509.ParseCertificate(raw)
	if err != nil {
		return nil, err
	}
	if cert.IsCA || cert.PublicKeyAlgorithm != x509.Ed25519 || cert.VerifyHostname("reflex.invalid") != nil {
		return nil, errors.New("invalid peer certificate")
	}
	return cert, nil
}
func config(path string, peers []string, server bool) (*tls.Config, error) {
	var id identity
	if err := load(path, &id); err != nil {
		return nil, err
	}
	cert, err := public(id.Certificate)
	if err != nil {
		return nil, err
	}
	if len(id.Key) != ed25519.SeedSize {
		return nil, errors.New("invalid identity")
	}
	key := ed25519.NewKeyFromSeed(id.Key)
	if !key.Public().(ed25519.PublicKey).Equal(cert.PublicKey) {
		return nil, errors.New("identity does not match certificate")
	}
	pool := x509.NewCertPool()
	for _, p := range peers {
		c, err := public(p)
		if err != nil {
			return nil, err
		}
		pool.AddCert(c)
	}
	if len(peers) == 0 {
		return nil, errors.New("no trusted peers")
	}
	conf := &tls.Config{Certificates: []tls.Certificate{{Certificate: [][]byte{cert.Raw}, PrivateKey: key}}, NextProtos: []string{compactProtocol, semanticProtocol, resumeProtocol, alpn, v2Protocol, "reflex-hc/1"}, MinVersion: tls.VersionTLS13}
	if server {
		conf.ClientAuth = tls.RequireAndVerifyClientCert
		conf.ClientCAs = pool
	} else {
		conf.RootCAs = pool
		conf.ServerName = "reflex.invalid"
	}
	conf.VerifyConnection = func(state tls.ConnectionState) error {
		if len(state.PeerCertificates) != 1 {
			return errors.New("unexpected certificate chain")
		}
		for _, pin := range peers {
			if b64.EncodeToString(state.PeerCertificates[0].Raw) == pin {
				return nil
			}
		}
		return errors.New("unknown peer")
	}
	return conf, nil
}
func address(s string) error {
	host, port, err := net.SplitHostPort(s)
	if err != nil || net.ParseIP(host) == nil || net.ParseIP(host).IsUnspecified() || port == "" {
		return errors.New("use an explicit IP:port")
	}
	_, err = net.ResolveUDPAddr("udp", s)
	return err
}
func options() *quic.Config {
	// State packets fit within the minimum QUIC path MTU. Avoid sending
	// padded discovery probes on short terminal connections. Bulk transfers
	// may benefit from negotiating larger packets on both peers.
	return &quic.Config{
		DisablePathMTUDiscovery: os.Getenv("REFLEX_LINK_PMTUD") != "1",
		EnableDatagrams:         true,
		HandshakeIdleTimeout:    2 * time.Second,
		MaxIdleTimeout:          12 * time.Second,
		KeepAlivePeriod:         3 * time.Second,
		MaxIncomingStreams:      1,
		MaxIncomingUniStreams:   lanes,
	}
}
func run(args []string) error {
	home, err := os.UserHomeDir()
	if err != nil {
		return err
	}
	dir := os.Getenv("REFLEX_LINK_DIR")
	if dir == "" {
		dir = filepath.Join(home, ".reflex", "link")
	}
	id := filepath.Join(dir, "identity.json")
	if len(args) == 0 {
		return usage
	}
	if args[0] == "init" {
		for _, d := range []string{"allowed", "routes"} {
			if err := os.MkdirAll(filepath.Join(dir, d), 0700); err != nil {
				return err
			}
		}
		return initIdentity(id)
	}
	if args[0] == "relay" || args[0] == "path" {
		return pathCommand(args, id, dir)
	}
	if len(args) < 2 {
		return usage
	}
	name := args[1]
	if args[0] != "serve" && !validName.MatchString(name) {
		return usage
	}
	route := filepath.Join(dir, "routes", name+".json")
	session := ""
	if len(args) == 3 && args[0] != "allow" && args[0] != "pair" {
		session = args[2]
		if !validName.MatchString(session) {
			return usage
		}
	}
	switch args[0] {
	case "invite":
		if len(args) != 4 {
			return usage
		}
		if _, err = candidates(args[3]); err != nil {
			return err
		}
		if _, err = public(args[2]); err != nil {
			return err
		}
		var own identity
		if err = load(id, &own); err != nil {
			return err
		}
		if err = save(filepath.Join(dir, "allowed", name+".json"), args[2]); err != nil {
			return err
		}
		card, _ := json.Marshal(endpoint{Address: args[3], Certificate: own.Certificate})
		fmt.Println("reflex://" + b64.EncodeToString(card))
		return nil
	case "pair":
		var peer endpoint
		switch {
		case len(args) == 4:
			peer = endpoint{args[2], args[3]}
		case len(args) == 3 && strings.HasPrefix(args[2], "reflex://"):
			card, e := b64.DecodeString(strings.TrimPrefix(args[2], "reflex://"))
			if e != nil || json.Unmarshal(card, &peer) != nil {
				return usage
			}
		default:
			return usage
		}
		if _, err = candidates(peer.Address); err != nil {
			return err
		}
		if _, err = public(peer.Certificate); err != nil {
			return err
		}
		return save(route, peer)
	case "allow":
		if len(args) != 3 {
			return usage
		}
		if _, err = public(args[2]); err != nil {
			return err
		}
		return save(filepath.Join(dir, "allowed", name+".json"), args[2])
	case "serve":
		if len(args) > 3 {
			return usage
		}
		if err = address(name); err != nil {
			return err
		}
		var peers []string
		files, err := filepath.Glob(filepath.Join(dir, "allowed", "*.json"))
		if err != nil {
			return err
		}
		for _, file := range files {
			var value string
			if err = load(file, &value); err != nil {
				return err
			}
			peers = append(peers, value)
		}
		conf, err := config(id, peers, true)
		if err != nil {
			return err
		}
		return serve(name, session, conf)
	case "dial", "probe":
		if len(args) > 3 {
			return usage
		}
		var peer endpoint
		if err = load(route, &peer); err != nil {
			return err
		}
		conf, err := config(id, []string{peer.Certificate}, false)
		if err != nil {
			return err
		}
		if os.Getenv("REFLEX_LINK_BYTES") == "1" {
			conf.NextProtos = []string{"reflex-hc/1"}
		}
		return dial(peer.Address, session, conf, args[0] == "probe")
	}
	return usage
}
func main() {
	if err := run(os.Args[1:]); err != nil {
		fmt.Fprintln(os.Stderr, "reflex-link:", err)
		if errors.Is(err, unavailable) {
			os.Exit(75)
		}
		os.Exit(1)
	}
}

func serverOptions() *quic.Config {
	opt := options()
	// One reverse stream carries v3 state receipts independently of hc stdin.
	opt.MaxIncomingUniStreams = 1
	return opt
}

func serve(addr, session string, conf *tls.Config) error {
	bin, err := exec.LookPath("herdr-core")
	if err != nil {
		bin, err = exec.LookPath("hc")
		if err != nil {
			return err
		}
	}
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	var active sync.WaitGroup
	defer active.Wait()
	listener, err := quic.ListenAddr(addr, conf, serverOptions())
	if err != nil {
		return err
	}
	defer listener.Close()
	fmt.Fprintln(os.Stderr, "reflex-link listening", listener.Addr())
	reg := &registry{entries: make(map[capability]parked)}
	slots := make(chan struct{}, 32)
	for {
		conn, err := listener.Accept(ctx)
		if errors.Is(err, context.Canceled) {
			return nil
		}
		if err != nil {
			return err
		}
		select {
		case slots <- struct{}{}:
			active.Add(1)
			go func() { defer active.Done(); defer func() { <-slots }(); handle(ctx, reg, conn, session, bin) }()
		default:
			conn.CloseWithError(1, "busy")
		}
	}
}
func handle(parent context.Context, reg *registry, conn *quic.Conn, session, bin string) {
	owned := true
	defer func() {
		if owned {
			conn.CloseWithError(0, "finished")
		}
	}()
	ctx, cancel := context.WithTimeout(conn.Context(), 5*time.Second)
	defer cancel()
	control, err := conn.AcceptStream(ctx)
	if err != nil {
		return
	}
	control.SetDeadline(time.Now().Add(5 * time.Second))
	var size [1]byte
	if _, err = io.ReadFull(control, size[:]); err != nil {
		return
	}
	hello := make([]byte, int(size[0]))
	if _, err = io.ReadFull(control, hello); err != nil || string(hello) != session {
		conn.CloseWithError(3, "wrong session")
		return
	}
	if _, err = control.Write([]byte("READY")); err != nil {
		return
	}
	var commit [1]byte
	if _, err = io.ReadFull(control, commit[:]); err != nil {
		return
	}
	v4 := resumable(conn.ConnectionState().TLS.NegotiatedProtocol)
	if v4 && commit[0] == 2 {
		var token capability
		if _, err = io.ReadFull(control, token[:]); err == nil && reg.claim(token, replacement{conn, control}) {
			owned = false
		}
		return
	}
	if commit[0] != 1 {
		return
	}
	control.SetDeadline(time.Time{})
	w := plain(conn)
	var pipe io.ReadWriteCloser = control
	if v4 {
		w, err = retained(parent, replacement{conn, control}, reg, "", session, nil)
		if err != nil {
			return
		}
		defer w.CloseWithError(0, "finished")
		pipe = logical{w, 0}
	}
	childCtx, stop := context.WithCancel(w.Context())
	defer stop()
	args := []string{"connect"}
	if session != "" {
		args = append(args, "--session", session)
	}
	child := exec.CommandContext(childCtx, bin, args...)
	for _, v := range os.Environ() {
		if !strings.HasPrefix(v, "HC_SESSION=") && !strings.HasPrefix(v, "HC_SOCKET=") && !strings.HasPrefix(v, "HC_TERMINAL_ID=") {
			child.Env = append(child.Env, v)
		}
	}
	child.WaitDelay = 2 * time.Second
	child.Stderr = os.Stderr
	input, err := child.StdinPipe()
	if err != nil {
		return
	}
	output, err := child.StdoutPipe()
	if err != nil {
		return
	}
	if child.Start() != nil {
		return
	}
	wake := context.AfterFunc(childCtx, func() { output.Close(); input.Close() })
	defer wake()
	var upstream *inlet
	if modern(conn) {
		upstream = newInlet(input)
		upstream.fail = stop
	}
	go func() {
		var err error
		if upstream != nil {
			err = upstream.pump(pipe)
		} else {
			_, err = io.Copy(input, pipe)
		}
		input.Close()
		if err != nil {
			stop()
		}
	}()
	err = sendFrames(w, pipe, output, upstream)
	if err != nil {
		stop()
	}
	status := child.Wait()
	if err != nil || status != nil {
		w.CloseWithError(2, "hc ended")
		return
	}
	pipe.Close()
	// QUIC close is not a delivery fence. The receiver closes after all FINs.
	select {
	case <-w.Context().Done():
	case <-time.After(15 * time.Second):
	}
}

func precommit(err error) error {
	var ne net.Error
	var app *quic.ApplicationError
	if errors.Is(err, context.DeadlineExceeded) || errors.As(err, &ne) && ne.Timeout() ||
		errors.Is(err, syscall.ECONNREFUSED) || errors.Is(err, syscall.EHOSTUNREACH) || errors.Is(err, syscall.ENETUNREACH) ||
		errors.As(err, &app) && app.ErrorCode == 1 {
		return unavailable
	}
	return err
}
func dial(addr, session string, conf *tls.Config, probe bool) error {
	ctx, cancel := context.WithTimeout(context.Background(), 1800*time.Millisecond)
	defer cancel()
	conn, err := connect(ctx, addr, conf)
	if err != nil {
		return precommit(err)
	}
	defer conn.CloseWithError(0, "finished")
	control, err := conn.OpenStreamSync(ctx)
	if err != nil {
		return precommit(err)
	}
	deadline, _ := ctx.Deadline()
	control.SetDeadline(deadline)
	if _, err = control.Write(append([]byte{byte(len(session))}, session...)); err != nil {
		return precommit(err)
	}
	var ready [5]byte
	if _, err = io.ReadFull(control, ready[:]); err != nil {
		return precommit(err)
	}
	if string(ready[:]) != "READY" {
		return errors.New("server rejected session")
	}
	if probe {
		fmt.Println(conn.ConnectionState().TLS.NegotiatedProtocol, "ready")
		return nil
	}
	// Once committed, never fall through to SSH or replay buffered input.
	if _, err = control.Write([]byte{1}); err != nil {
		return err
	}
	control.SetDeadline(time.Time{})
	w := plain(conn)
	var pipe io.ReadWriteCloser = control
	if resumable(conn.ConnectionState().TLS.NegotiatedProtocol) {
		w, err = retained(context.Background(), replacement{conn, control}, nil, addr, session, conf)
		if err != nil {
			return err
		}
		defer w.CloseWithError(0, "finished")
		pipe = logical{w, 0}
	}

	go func() {
		_, err := io.Copy(pipe, os.Stdin)
		if err != nil {
			w.CloseWithError(2, "input failed")
			return
		}
		pipe.Close()
	}()
	return receiveFrames(w, pipe, os.Stdout)
}
