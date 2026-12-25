// This module is concatenated with the controller by build.ts so the VM harness
// and the hydrated app use the same ordering and playback decisions.
class ReadingOrder {
  private ids: string[] = []
  private backlog = new Set<string>()

  readonly arrivals = new Set<string>()
  readonly prompts = new Set<string>()

  reset() {
    this.arrivals.clear()
    this.prompts.clear()
    this.ids = []
    this.backlog.clear()
  }

  visit(id: string) {
    for (const notices of [this.arrivals, this.prompts]) {
      if (id === this.ids[0]) notices.clear()
      else notices.delete(id)
    }
  }

  reconcile<T extends {id: string; type?: string}>(history: T[], unseen: T[], active: string, overflow: string[] = []): T[] {
    const pending = new Map([...history, ...unseen].map(item => [item.id, item]))
    const result: T[] = []
    for (const id of this.ids) {
      const item = pending.get(id)
      if (item) result.push(item)
      pending.delete(id)
    }
    const fresh = unseen.filter(item => !this.backlog.has(item.id) && pending.delete(item.id))
    for (const item of unseen) if (pending.delete(item.id)) result.push(item)
    this.backlog = new Set(overflow)
    // Test the position before insertion. Being displaced from the top
    // by a refresh does not itself qualify for a notification.
    const index = this.ids.indexOf(active)
    if (index >= 0 && result.some(item => item.id === active)) {
      for (const item of fresh) {
        if (item.type === 'live') this.prompts.add(item.id)
        else if (index > 0) this.arrivals.add(item.id)
      }
    }
    const available = new Set(unseen.map(item => item.id))
    for (const id of this.arrivals) if (!available.has(id)) this.arrivals.delete(id)
    for (const id of this.prompts) if (!available.has(id)) this.prompts.delete(id)
    result.unshift(...fresh)
    result.push(...pending.values())
    this.ids = result.map(item => item.id)
    return result
  }
}

class FeedPlayback {
  private owner: HTMLMediaElement | null = null

  private readonly eligible: (media: HTMLMediaElement) => boolean
  constructor(eligible: (media: HTMLMediaElement) => boolean) {
    this.eligible = eligible
  }

  release() {
    const previous = this.owner
    this.owner = null
    previous?.pause()
  }

  owns(media: HTMLMediaElement) {
    return this.owner === media && this.eligible(media)
  }

  accept(media: HTMLMediaElement) {
    if (!this.eligible(media)) {
      if (this.owner === media) this.owner = null
      media.pause()
      return false
    }
    if (this.owner !== media) {
      this.release()
      this.owner = media
    }
    return true
  }

  play(media: HTMLMediaElement) {
    if (!this.accept(media) || !media.paused) return
    // A pending play can settle after a swipe, a refresh, or an unmount.
    media
      .play()
      ?.then?.(() => {
        if (this.owner !== media || !this.eligible(media)) media.pause()
      })
      .catch(() => {
        if (this.owner === media && media.paused) this.owner = null
      })
  }

  retire(root: Element) {
    if (this.owner && root.contains?.(this.owner)) this.release()
    for (const media of root.querySelectorAll<HTMLMediaElement>('video, audio') || []) media.pause()
  }
}
