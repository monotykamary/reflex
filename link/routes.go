package main

import (
	"context"
	"crypto/tls"
	"errors"
	"net"
	"strconv"
	"strings"
	"time"

	quic "github.com/quic-go/quic-go"
)

// Routes contain public addresses only. Every candidate must authenticate
// against the same pinned server certificate. Race handshakes, never inputs.
func candidates(raw string) ([]string, error) {
	addrs := strings.Split(raw, ",")
	if len(addrs) > 4 {
		return nil, usage
	}
	for _, addr := range addrs {
		h, p, e := net.SplitHostPort(addr)
		n, err := strconv.Atoi(p)
		ip := net.ParseIP(h)
		if e != nil || err != nil || n <= 0 || n > 65535 || len(h) > 253 || ip == nil && (!validName.MatchString(h) || strings.Contains(h, "@")) || ip != nil && (ip.IsUnspecified() || ip.IsMulticast()) {
			return nil, errors.New("invalid Reflex Link endpoint")
		}
	}
	return addrs, nil
}

func connect(ctx context.Context, raw string, conf *tls.Config) (*quic.Conn, error) {
	addrs, err := candidates(raw)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	type result struct {
		c   *quic.Conn
		err error
	}
	ch := make(chan result)
	for index, addr := range addrs {
		go func() {
			if index > 0 {
				select {
				case <-ctx.Done():
					return
				case <-time.After(time.Duration(index) * 125 * time.Millisecond):
				}
			}
			host, port, _ := net.SplitHostPort(addr)
			// Bound DNS resolution with the same precommit deadline as the dial.
			ips, e := net.DefaultResolver.LookupIPAddr(ctx, host)
			var c *quic.Conn
			if e != nil || len(ips) == 0 {
				e = unavailable
			} else {
				for i, ip := range ips {
					sub, stop := context.WithCancel(ctx)
					if i == 0 && len(ips) > 1 {
						stop()
						sub, stop = context.WithTimeout(ctx, 650*time.Millisecond)
					}
					opts := options()
					if conf.NextProtos[0] == relayProtocol {
						opts = relayConfig()
					}
					c, e = quic.DialAddr(sub, net.JoinHostPort(ip.String(), port), conf, opts)
					stop()
					if e == nil || !errors.Is(precommit(e), unavailable) {
						break
					}
				}
			}
			select {
			case ch <- result{c, e}:
			case <-ctx.Done():
				if c != nil {
					c.CloseWithError(0, "unused route")
				}
			}
		}()
	}
	failure := unavailable
	for range addrs {
		select {
		case <-ctx.Done():
			return nil, failure
		case r := <-ch:
			if r.err == nil {
				return r.c, nil
			}
			if e := precommit(r.err); !errors.Is(e, unavailable) {
				failure = e
			}
		}
	}
	return nil, failure
}
