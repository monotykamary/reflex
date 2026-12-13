package main

const (
	resourceSeed  uint32 = 1 << 29
	resourceRef   uint32 = 1 << 28
	resourceReset uint32 = 1 << 27
	resourceMask         = resourceSeed | resourceRef | resourceReset
)

// At most one channel owns each lane's cache. Reset travels with the
// first resource record so a channel rebind never depends on cross-stream scheduling.
type resourceSlot struct {
	ch    uint32
	cache resourceCache
}

func (r *resourceSlot) drop(ch uint32) {
	if r.ch == ch {
		*r = resourceSlot{}
	}
}
func (r *resourceSlot) send(ch uint32, body []byte) (uint32, []byte) {
	if len(body) < 256 || len(body) > 1<<20 {
		return 0, nil
	}
	spans := scanResources(body)
	if len(spans) == 0 {
		return 0, nil
	}
	flags := resourceSeed
	if r.ch != ch {
		*r = resourceSlot{ch: ch}
		flags |= resourceReset
	}
	if ref := r.cache.encodeSpans(body, spans); ref != nil {
		return resourceRef | (flags & resourceReset), ref
	}
	return flags, nil
}
