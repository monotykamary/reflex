// A receipt confirms daemon dispatch only. Retain counters, never keys,
// so a reconnect can resolve a lost ACK without executing a command twice.
const receipts = new Map<string,InputReceipts>()

export class InputReceipts {
  readonly token = crypto.randomUUID()
  private accepted = 0
  private dispatched = 0
  private bytes = 0
  private stopped = false
  private tail = Promise.resolve()
  constructor(private readonly pane: string) {}

  static async check(token:string,pane:string) {
    const old = receipts.get(token)
    if (!old || old.pane !== pane) return null
    old.stop()
    await old.tail
    return old.dispatched
  }

  submit(seq:number, size:number, action:()=>Promise<void>) {
    if (!Number.isSafeInteger(seq) || seq <= 0 || seq > this.accepted+1 || this.stopped) return null
    if (seq <= this.accepted) return this.tail.then(()=>this.dispatched)
    if (this.accepted-this.dispatched >= 256 || this.bytes+size > 1<<20) return null
    if (!this.accepted && receipts.size<2048) receipts.set(this.token,this)
    this.accepted = seq
    this.bytes += size
    this.tail = this.tail.then(async()=>{
      if (this.dispatched+1 !== seq) return
      try {
        await action()
        this.dispatched = seq
      } catch {
        this.stop()
      } finally {
        this.bytes -= size
      }
    })
    return this.tail.then(()=>this.dispatched)
  }

  stop() {
    if (this.stopped) return
    this.stopped = true
    if (receipts.has(this.token)) setTimeout(()=>receipts.delete(this.token),30000).unref()
  }
}
