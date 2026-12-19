// This module is concatenated with the controller by build.ts so the VM harness
// and the hydrated app use the same ordering and playback decisions.
class ReadingOrder {
  private ids: string[] = []

  reset() {
    this.ids = []
  }

  reconcile<T extends {id: string; urgent?: boolean}>(history: T[], unseen: T[], active: string): T[] {
    const pending = new Map([...history, ...unseen].map(item => [item.id, item]))
    const result: T[] = []
    for (const id of this.ids) {
      const item = pending.get(id)
      if (item) result.push(item)
      pending.delete(id)
    }
    const index = result.findIndex(item => item.id === active)
    if (index >= 0) {
      const urgent = unseen.filter(item => item.urgent && pending.delete(item.id))
      result.splice(index + 1, 0, ...urgent)
    }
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
