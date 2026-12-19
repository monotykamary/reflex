// One value per playable slide. Zero is a valid timestamp.
struct CommentTime {
    private(set) var pinned = false
    private(set) var ms = 0

    // gdp: law focus pins: pinned == true
    // gdp: law first focus captures the cursor: old(pinned) || ms == cursor
    // gdp: law refocus restores the original: !old(pinned) || ms == old(ms)
    // gdp: law seek to the draft: result == ms
    mutating func focus(_ cursor: Int) -> Int {
        if !pinned { ms = cursor }
        pinned = true
        return ms
    }

    // gdp: law ordinary scrubbing never creates a draft: pinned == old(pinned)
    // gdp: law dragging moves a draft: !pinned || ms == target
    // gdp: law no draft means no change: pinned || ms == old(ms)
    mutating func scrub(_ target: Int) {
        if pinned { ms = target }
    }

    // gdp: law unfinished drafts survive blur: !hasDraft || (pinned == old(pinned) && ms == old(ms))
    // gdp: law empty drafts release the anchor: hasDraft || (!pinned && ms == 0)
    mutating func blur(_ hasDraft: Bool) {
        if !hasDraft { pinned = false; ms = 0 }
    }

    // gdp: law failure preserves the draft: success || (pinned == old(pinned) && ms == old(ms))
    // gdp: law success starts fresh: !success || (!pinned && ms == 0)
    mutating func complete(_ success: Bool) {
        if success { pinned = false; ms = 0 }
    }
}
