package main

import (
	"bytes"
	"regexp"
	"strconv"
	"strings"
)

// Only absolute, idempotent assignments can accompany replaceable cells.
// Keep the last assignment per key, in order, relative to a reliable frame.
// A query, relative operation or unknown control fences the whole paint.
type assignments []assignment
type assignment struct{ key, seq string }

func (s *assignments) put(key, seq string) bool {
	for i, a := range *s {
		if a.key == key {
			*s = append((*s)[:i], (*s)[i+1:]...)
			break
		}
	}
	if len(*s) >= 32 {
		return false
	}
	*s = append(*s, assignment{key, seq})
	return true
}

var absoluteMode = regexp.MustCompile("^\\x1b\\[\\?(1|25|66|1000|1002|1003|1006|2004)([hl])")
var colorSet = regexp.MustCompile("^(4;([0-9]{1,3})|10|11|12);(#[0-9a-fA-F]{6}|rgb:[0-9a-fA-F]{1,4}/[0-9a-fA-F]{1,4}/[0-9a-fA-F]{1,4})$")

func linkSafe(params, url string) bool {
	if len(params)+len(url) > 512 || url == "" && params != "" {
		return false
	}
	for _, v := range []string{params, url} {
		for _, r := range v {
			if r < 32 || r > 126 || r == ';' {
				return false
			}
		}
	}
	return true
}

// Validate segments independently. Joining across a control boundary
// could turn an incomplete escape or detached combining mark into a paint.
func (m *model) drawing(b []byte) bool {
	if !bytes.Contains(b, []byte("\x1b[?")) && !bytes.Contains(b, []byte("\x1b]")) {
		return drawBytes(b, m.complete)
	}
	settings := append(assignments(nil), m.settings...)
	start := 0
	linked, painted := false, false
	for i := 0; i < len(b); {
		if b[i] != 27 || i+1 >= len(b) {
			i++
			continue
		}
		if bytes.HasPrefix(b[i:], []byte("\x1b[?")) {
			painted = painted || i > start
			if !drawBytes(b[start:i], m.complete) {
				return false
			}
			match := absoluteMode.FindSubmatch(b[i:])
			if match == nil {
				return false
			}
			key := string(match[1])
			// Mouse protocols can be mutually exclusive. Preserve transitions
			// between protocols on the ordered path.
			if key == "1000" || key == "1002" || key == "1003" {
				for _, a := range settings {
					if strings.HasPrefix(a.key, "mouse") && !strings.HasPrefix(a.key, "mouse"+key) {
						return false
					}
				}
				// Keep both edges. If another mode was active at the
				// baseline, enabling this one can implicitly disable it.
				key = "mouse" + key + string(match[2])
			}
			if key == "1006" {
				key += string(match[2])
			}
			if !settings.put(key, string(match[0])) {
				return false
			}
			i += len(match[0])
		} else if b[i+1] == ']' {
			painted = painted || i > start
			if !drawBytes(b[start:i], m.complete) {
				return false
			}
			n := bytes.IndexAny(b[i+2:], "\x07\x1b")
			if n < 0 || n > 520 {
				return false
			}
			payload := b[i+2 : i+2+n]
			end := i + 2 + n + 1
			if b[end-1] == 27 {
				if end >= len(b) || b[end] != '\\' {
					return false
				}
				end++
			}
			if bytes.HasPrefix(payload, []byte("8;")) {
				params, url, ok := strings.Cut(string(payload[2:]), ";")
				if !ok || !linkSafe(params, url) {
					return false
				}
				linked = url != ""
			} else {
				parts := colorSet.FindSubmatch(payload)
				if parts == nil {
					return false
				}
				if len(parts[2]) != 0 {
					idx, _ := strconv.Atoi(string(parts[2]))
					if idx > 255 || strconv.Itoa(idx) != string(parts[2]) {
						return false
					}
				}
				if !settings.put("color"+string(parts[1]), string(b[i:end])) {
					return false
				}
			}
			i = end
		} else {
			i++
			continue
		}
		start = i
	}
	if !painted && start == len(b) || linked || !drawBytes(b[start:], m.complete) {
		return false
	}
	m.settings = settings
	return true
}
