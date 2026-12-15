import {CAM_FRAME_H264_DELTA, CAM_FRAME_H264_KEY, CAM_FRAME_JPEG} from './cam-relay.ts'

// stdin is only an elementary video stream. Never accept a shell fragment,
// device path or FFmpeg options from a viewer. Only write to a loopback
// device explicitly named Reflex Camera, never a physical camera.
export const LINUX_CAMERA = `
set -eu
export LC_ALL=C
[ "$(uname -s)" = Linux ] || exit 40
case "$1" in
  h264) parser=h264parse; decoder=avdec_h264 ;;
  mjpeg) parser=jpegparse; decoder=jpegdec ;;
  *) exit 41 ;;
esac
for node in /sys/devices/virtual/video4linux/video*; do
  [ -r "$node/name" ] && [ "$(cat "$node/name")" = 'Reflex Camera' ] || continue
  dev=/dev/$(basename "$node")
  [ -c "$dev" ] && [ -w "$dev" ] || exit 42
  command -v ffmpeg >/dev/null || exit 43
  exec ffmpeg -nostdin -hide_banner -loglevel error -progress pipe:1 -nostats \\
    -threads 2 -probesize 32768 -analyzeduration 0 -flags low_delay -f "$1" -i pipe:0 \\
    -an -vf 'scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2' \\
    -pix_fmt yuv420p -f v4l2 "$dev"
done
# Unprivileged desktops can publish a PipeWire source without kernel modules.
command -v gst-launch-1.0 >/dev/null && command -v gst-inspect-1.0 >/dev/null || exit 44
for plugin in "$parser" "$decoder" pipewiresink; do
  gst-inspect-1.0 "$plugin" >/dev/null 2>&1 || exit 45
done
exec gst-launch-1.0 -v fdsrc fd=0 do-timestamp=true ! "$parser" ! "$decoder" ! \\
  videoconvert ! videoscale ! video/x-raw,format=I420,width=1280,height=720,pixel-aspect-ratio=1/1 ! \\
  queue max-size-buffers=2 leaky=downstream ! pipewiresink name=reflexcam mode=provide sync=false async=false \\
  'stream-properties=props,media.class=Video/Source,media.type=Video,media.role=Camera,node.name=reflex_camera,node.description=Reflex_Camera'
`

const errors: Record<number, string> = {
  40: 'Start Reflex on the remote Mac to use its camera extension',
  42: 'Allow write access to the Reflex Camera loopback device',
  43: 'Install FFmpeg on the Linux desktop',
  44: 'Set up Reflex Camera with v4l2loopback or PipeWire and GStreamer on Linux',
  45: 'Install GStreamer video parsers, decoders and the PipeWire plugin',
}

function launch(argv: string[]) {
  return Bun.spawn(argv, {stdin: 'pipe', stdout: 'pipe', stderr: 'ignore'})
}

export class LinuxCamera {
  private proc?: ReturnType<typeof launch>
  private format?: 'h264' | 'mjpeg'
  private busy = false
  private pending: Uint8Array[] = []
  private needKey = true
  private ready = false
  private timeout?: ReturnType<typeof setTimeout>

  constructor(
    private command: (format: 'h264' | 'mjpeg') => string[],
    private status: (ready: boolean, error?: string) => void,
    private disconnect?: () => void,
  ) {}

  onMessage(message: string | Uint8Array) {
    if (typeof message === 'string') {
      let control
      try { control = JSON.parse(message) } catch { return }
      if (control?.type === 'stop') this.stop()
      if (control?.type !== 'start') return
      const format = control.codec === 'h264' ? 'h264' : control.codec === 'jpeg' ? 'mjpeg' : null
      if (!format || (this.proc && this.format === format)) return
      this.stop()
      try {
        const proc = launch(this.command(format))
        this.proc = proc
        this.format = format
        this.timeout = setTimeout(() => this.fail('Linux camera did not start. Check the video device or PipeWire session.'), 15000)
        void this.monitor(proc)
        void proc.exited.then(code => {
          if (this.proc === proc) this.fail(errors[code] ?? 'Linux camera stopped. Check the video device or PipeWire session.')
        })
      } catch {
        this.fail('Could not launch the Linux camera')
      }
      return
    }
    const proc = this.proc
    if (!proc || message.length <= 5 || message.length > 4 * 1024 * 1024) return
    const kind = message[0]
    if (this.format === 'mjpeg' ? kind !== CAM_FRAME_JPEG : kind !== CAM_FRAME_H264_KEY && kind !== CAM_FRAME_H264_DELTA) return
    // Absorb a small burst while the SSH pipe drains. Once a reference
    // frame is lost, skip dependent deltas until the next keyframe.
    if (kind !== CAM_FRAME_H264_DELTA) this.pending = []
    else if (this.needKey || this.pending.length >= 3) {
      this.needKey = true
      return
    }
    this.needKey = false
    const frame = new Uint8Array(message.subarray(5))
    if (this.busy) this.pending.push(frame)
    else void this.write(proc, frame)
  }

  private async write(proc: ReturnType<typeof launch>, frame: Uint8Array) {
    this.busy = true
    try {
      proc.stdin.write(frame)
      await proc.stdin.flush()
      while (this.proc === proc && this.pending.length) {
        proc.stdin.write(this.pending.shift()!)
        await proc.stdin.flush()
      }
    } catch {
      // The exit handler reports the specific missing device/plugin error.
      if (this.proc === proc) proc.kill()
    } finally {
      if (this.proc === proc) this.busy = false
    }
  }

  private async monitor(proc: ReturnType<typeof launch>) {
    let output = ''
    try {
      for await (const bytes of proc.stdout) {
        if (this.proc !== proc) break
        if (this.ready) continue
        output = (output + new TextDecoder().decode(bytes)).slice(-8192)
        if (/frame=\s*[1-9]|reflexcam\.GstPad:sink: caps = video\/x-raw/.test(output)) {
          this.ready = true
          clearTimeout(this.timeout)
          this.status(true)
        }
      }
    } catch {}
  }

  private fail(error: string) {
    this.stop()
    this.status(false, error)
  }

  close() {
    this.stop()
    this.disconnect?.()
  }

  stop() {
    clearTimeout(this.timeout)
    const proc = this.proc
    this.proc = undefined
    this.pending = []
    this.busy = this.ready = false
    this.needKey = true
    if (proc) {
      try { void Promise.resolve(proc.stdin.end()).catch(() => {}) } catch {}
      if (proc.exitCode === null) proc.kill()
    }
  }
}
