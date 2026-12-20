// Managed on-demand voxl sidecar supervisor, multi-Mac discovery, and
// authenticated HTTP + WebSocket reverse proxy (/desktop/<machine>/*).
//
// Design:
// - voxl runs strictly as an on-demand managed sidecar process (never linked
//   in-process: it takes over macOS's main dispatch queue, exits on display
//   sleep, and links GPL x264).
// - Local Mac sidecar binds strictly to 127.0.0.1:<ephemeral> with a fresh
//   128-bit VOXL_PASSWORD passed via env only (never CLI args).
// - Remote Mac sidecar runs over a single managed SSH tunnel forwarding
//   127.0.0.1:<localPort> -> remote 127.0.0.1:<remotePort>, passing
//   VOXL_PASSWORD on stdin line 1 and keeping stdin open so EOF/drop
//   immediately terminates remote voxl (zero leaked processes).
// - Every lifecycle transition and proxy access decision is governed by the
//   gdp-wired proven rules in daemon/src/voxl-policy.ts.

import {LinuxCamera, LINUX_CAMERA} from './linux-camera.ts'
import {MicPlayout} from './mic.ts'
import type {ServerWebSocket} from 'bun'
import {randomBytes} from 'node:crypto'
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs'
import {createServer as createNetServer} from 'node:net'
import {hostname} from 'node:os'
import {join} from 'node:path'
import * as Hc from './hc.ts'
import * as Host from './host.ts'
import * as Js from './js.ts'
import {
  canProxyDesktopRequest,
  EMPTY_VOXL_LIFECYCLE,
  stepVoxlLifecycle,
  type VoxlLifecycleState,
} from './voxl-policy.ts'

export const LOCAL_DESKTOP_ID = 'this-mac'
const MACHINE_ID_RE = /^[a-zA-Z0-9._-]{1,64}$/

export type VoxlQualityProfile = 'sharp' | 'balanced' | 'low-bandwidth' | 'stock' | 'custom'
export type VoxlX264Preset = 'ultrafast' | 'superfast' | 'veryfast' | 'faster' | 'fast'
export type VoxlClipboardMode = 'true' | 'in' | 'out' | 'false'
export type VoxlAudioBufferMode = 'adaptive' | 'low' | 'smooth'

export type VoxlStreamSettings = {
  profile: VoxlQualityProfile
  preset: VoxlX264Preset
  crf: number
  minKbps: number
  maxKbps: number
  framerate: number
  encoderThreads: number
  adaptiveThreads: boolean
  paintoverCrf: number
  paintoverBurst: number
  paintoverDelayMs: number
  captureScale: number
  maxCapturePixels: number
  audioEnabled: boolean
  audioBitrate: number
  audioBuffer: VoxlAudioBufferMode
  enableClipboard: VoxlClipboardMode
  enableResize: boolean
  resizeScale: number
  showCursor: boolean
  scrollPxPerNotch: number
  stripes: number
  convertThreads: number
  coalesceUs: number
  showStats: boolean
}

const VALID_X264_PRESETS = new Set<VoxlX264Preset>(['ultrafast', 'superfast', 'veryfast', 'faster', 'fast'])
const VALID_CLIPBOARD_MODES = new Set<VoxlClipboardMode>(['true', 'in', 'out', 'false'])
const VALID_AUDIO_BUFFER_MODES = new Set<VoxlAudioBufferMode>(['adaptive', 'low', 'smooth'])
const VALID_STRIPES = new Set([1, 2, 4])

const BASE_DEFAULTS: Omit<VoxlStreamSettings, 'profile'> = {
  // superfast unlocks H.264 High Profile (avc1.640033): in-loop deblocking + CABAC + 8x8 DCT,
  // eliminating ultrafast's harsh 16x16 macroblock edges while staying fast on Apple Silicon.
  // Keep minKbps at 2000 so voxl's RateCtl can back off under Wi-Fi/WAN jitter without
  // starving Opus audio on the shared WebSocket (clean links still slow-start up to 45 Mbps).
  preset: 'superfast',
  crf: 18,
  minKbps: 2000,
  maxKbps: 45000,
  framerate: 60,
  encoderThreads: 4,
  adaptiveThreads: false,
  paintoverCrf: 12,
  paintoverBurst: 3,
  paintoverDelayMs: 120,
  captureScale: 0,
  maxCapturePixels: 4096000,
  audioEnabled: true,
  audioBitrate: 128000,
  audioBuffer: 'adaptive',
  enableClipboard: 'true',
  enableResize: false,
  resizeScale: 0,
  showCursor: false,
  scrollPxPerNotch: 180,
  stripes: 1,
  convertThreads: 4,
  coalesceUs: 0,
  showStats: false,
}

export const VOXL_PRESETS: Record<Exclude<VoxlQualityProfile, 'custom'>, VoxlStreamSettings> = {
  sharp: {profile: 'sharp', ...BASE_DEFAULTS},
  balanced: {
    profile: 'balanced',
    ...BASE_DEFAULTS,
    preset: 'superfast',
    crf: 21,
    minKbps: 1500,
    maxKbps: 30000,
    framerate: 60,
    encoderThreads: 4,
    paintoverCrf: 14,
    paintoverBurst: 3,
    paintoverDelayMs: 150,
    audioBuffer: 'adaptive',
  },
  'low-bandwidth': {
    profile: 'low-bandwidth',
    ...BASE_DEFAULTS,
    preset: 'superfast',
    crf: 26,
    minKbps: 1000,
    maxKbps: 12000,
    framerate: 30,
    encoderThreads: 2,
    adaptiveThreads: true,
    paintoverCrf: 18,
    paintoverBurst: 2,
    paintoverDelayMs: 200,
    maxCapturePixels: 2073600,
    audioBitrate: 96000,
    audioBuffer: 'smooth',
  },
  stock: {
    profile: 'stock',
    ...BASE_DEFAULTS,
    preset: 'ultrafast',
    crf: 24,
    minKbps: 2000,
    maxKbps: 30000,
    framerate: 60,
    encoderThreads: 0,
    adaptiveThreads: false,
    paintoverCrf: 16,
    paintoverBurst: 3,
    paintoverDelayMs: 150,
    audioBuffer: 'low',
  },
}

export const DEFAULT_VOXL_SETTINGS: VoxlStreamSettings = {...VOXL_PRESETS.sharp}

const clampInt = (v: unknown, min: number, max: number, dflt: number): number => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN
  if (!Number.isFinite(n)) return dflt
  return Math.max(min, Math.min(max, Math.round(n)))
}

const clampFloat = (v: unknown, min: number, max: number, dflt: number): number => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN
  if (!Number.isFinite(n)) return dflt
  if (n <= 0) return 0
  return Math.max(min, Math.min(max, Math.round(n * 100) / 100))
}

const asBool = (v: unknown, dflt: boolean): boolean => {
  if (typeof v === 'boolean') return v
  if (typeof v === 'number') return v !== 0
  if (typeof v === 'string') {
    const l = v.trim().toLowerCase()
    if (l === 'true' || l === '1' || l === 'yes' || l === 'on') return true
    if (l === 'false' || l === '0' || l === 'no' || l === 'off') return false
  }
  return dflt
}

const ENCODER_KEYS: ReadonlyArray<keyof VoxlStreamSettings> = [
  'preset',
  'crf',
  'minKbps',
  'maxKbps',
  'framerate',
  'encoderThreads',
  'adaptiveThreads',
  'paintoverCrf',
  'paintoverBurst',
  'paintoverDelayMs',
  'captureScale',
  'maxCapturePixels',
  'audioEnabled',
  'audioBitrate',
  'enableClipboard',
  'enableResize',
  'resizeScale',
  'showCursor',
  'scrollPxPerNotch',
  'stripes',
  'convertThreads',
  'coalesceUs',
]

export function normalizeVoxlSettings(raw: unknown, base: VoxlStreamSettings = DEFAULT_VOXL_SETTINGS): VoxlStreamSettings {
  const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const rawProfile = typeof obj.profile === 'string' ? obj.profile.trim().toLowerCase() : ''
  const isNamedPreset = rawProfile === 'sharp' || rawProfile === 'balanced' || rawProfile === 'low-bandwidth' || rawProfile === 'stock'
  // If caller explicitly selected a named preset without also overriding encoder fields, apply that preset cleanly.
  const hasExplicitEncoderOverrides = ENCODER_KEYS.some((k) => obj[k] !== undefined)
  const seed: VoxlStreamSettings =
    isNamedPreset && !hasExplicitEncoderOverrides
      ? {...VOXL_PRESETS[rawProfile], showStats: obj.showStats !== undefined ? asBool(obj.showStats, base.showStats) : base.showStats}
      : isNamedPreset
        ? {...VOXL_PRESETS[rawProfile], showStats: base.showStats}
        : {...base}

  const presetRaw = typeof obj.preset === 'string' ? obj.preset.trim().toLowerCase() : ''
  const preset: VoxlX264Preset = VALID_X264_PRESETS.has(presetRaw as VoxlX264Preset) ? (presetRaw as VoxlX264Preset) : seed.preset
  const clipRaw = typeof obj.enableClipboard === 'string' ? obj.enableClipboard.trim().toLowerCase() : ''
  const enableClipboard: VoxlClipboardMode = VALID_CLIPBOARD_MODES.has(clipRaw as VoxlClipboardMode)
    ? (clipRaw as VoxlClipboardMode)
    : seed.enableClipboard
  const audioBufRaw = typeof obj.audioBuffer === 'string' ? obj.audioBuffer.trim().toLowerCase() : ''
  const audioBuffer: VoxlAudioBufferMode = VALID_AUDIO_BUFFER_MODES.has(audioBufRaw as VoxlAudioBufferMode)
    ? (audioBufRaw as VoxlAudioBufferMode)
    : seed.audioBuffer
  const minKbps = clampInt(obj.minKbps, 500, 25000, seed.minKbps)
  const maxKbps = Math.max(minKbps, clampInt(obj.maxKbps, 2000, 100000, seed.maxKbps))
  const rawStripes = clampInt(obj.stripes, 1, 4, seed.stripes)
  const stripes = VALID_STRIPES.has(rawStripes) ? rawStripes : 1

  const out: VoxlStreamSettings = {
    profile: isNamedPreset ? rawProfile : rawProfile === 'custom' ? 'custom' : seed.profile,
    preset,
    crf: clampInt(obj.crf, 10, 35, seed.crf),
    minKbps,
    maxKbps,
    framerate: clampInt(obj.framerate, 15, 120, seed.framerate),
    encoderThreads: clampInt(obj.encoderThreads, 0, 8, seed.encoderThreads),
    adaptiveThreads: asBool(obj.adaptiveThreads, seed.adaptiveThreads),
    paintoverCrf: clampInt(obj.paintoverCrf, 8, 30, seed.paintoverCrf),
    paintoverBurst: clampInt(obj.paintoverBurst, 0, 8, seed.paintoverBurst),
    paintoverDelayMs: clampInt(obj.paintoverDelayMs, 50, 1000, seed.paintoverDelayMs),
    captureScale: clampFloat(obj.captureScale, 0.5, 2.0, seed.captureScale),
    maxCapturePixels: clampInt(obj.maxCapturePixels, 921600, 8294400, seed.maxCapturePixels),
    audioEnabled: asBool(obj.audioEnabled, seed.audioEnabled),
    audioBitrate: clampInt(obj.audioBitrate, 32000, 320000, seed.audioBitrate),
    audioBuffer,
    enableClipboard,
    enableResize: asBool(obj.enableResize, seed.enableResize),
    resizeScale: clampFloat(obj.resizeScale, 0.5, 2.0, seed.resizeScale),
    showCursor: asBool(obj.showCursor, seed.showCursor),
    scrollPxPerNotch: clampInt(obj.scrollPxPerNotch, 40, 480, seed.scrollPxPerNotch),
    stripes,
    convertThreads: clampInt(obj.convertThreads, 1, 8, seed.convertThreads),
    coalesceUs: clampInt(obj.coalesceUs, 0, 16000, seed.coalesceUs),
    showStats: asBool(obj.showStats, seed.showStats),
  }

  // Auto-detect if current encoder values exactly match a built-in preset or are custom.
  const matched = (Object.keys(VOXL_PRESETS) as Array<Exclude<VoxlQualityProfile, 'custom'>>).find((name) => {
    const p = VOXL_PRESETS[name]
    return ENCODER_KEYS.every((k) => out[k] === p[k])
  })
  out.profile = matched ?? 'custom'
  return out
}

export function voxlSettingsChangedEncoder(a: VoxlStreamSettings, b: VoxlStreamSettings): boolean {
  return ENCODER_KEYS.some((k) => a[k] !== b[k])
}

export function voxlSettingsToArgs(
  s: VoxlStreamSettings,
  opts: {platform: 'macos' | 'linux'; readOnly: boolean},
): string[] {
  const args: string[] = [
    `--framerate=${s.framerate}`,
    `--preset=${s.preset}`,
    `--crf=${s.crf}`,
    `--min-kbps=${s.minKbps}`,
    `--max-kbps=${s.maxKbps}`,
    `--adaptive-threads=${s.adaptiveThreads ? 'true' : 'false'}`,
    `--paintover-crf=${s.paintoverCrf}`,
    `--paintover-burst=${s.paintoverBurst}`,
    `--paintover-delay-ms=${s.paintoverDelayMs}`,
    `--audio-enabled=${s.audioEnabled ? 'true' : 'false'}`,
    `--audio-bitrate=${s.audioBitrate}`,
    `--enable-clipboard=${s.enableClipboard}`,
    `--scroll-px-per-notch=${s.scrollPxPerNotch}`,
    `--stripes=${s.stripes}`,
    `--convert-threads=${s.convertThreads}`,
    `--coalesce-us=${s.coalesceUs}`,
  ]
  if (s.encoderThreads > 0) args.push(`--encoder-threads=${s.encoderThreads}`)
  if (opts.platform === 'macos') {
    if (s.captureScale > 0) args.push(`--capture-scale=${s.captureScale}`)
    args.push(`--max-capture-pixels=${s.maxCapturePixels}`)
    if (s.showCursor) args.push('--show-cursor=true')
    if (!opts.readOnly && s.enableResize) {
      args.push('--enable-resize')
      if (s.resizeScale > 0) args.push(`--resize-scale=${s.resizeScale}`)
    }
  } else if (!opts.readOnly && s.resizeScale > 0) {
    args.push(`--resize-scale=${s.resizeScale}`)
  }
  return args
}

export type DesktopMachine = {
  id: string
  name: string
  local: boolean
  target: string
  host: string
  online: boolean
  os: 'macos' | 'linux' | 'unknown'
  model: string
}

export type DesktopErrorCode =
  | ''
  | 'not_installed'
  | 'screen_recording_denied'
  | 'accessibility_denied'
  | 'display_asleep'
  | 'ssh_failed'
  | 'start_failed'
  | 'backoff'

type SidecarEntry = {
  machineId: string
  local: boolean
  target: string
  title: string
  state: VoxlLifecycleState
  port: number
  secret: string
  upstreamPrefix: string
  readOnly: boolean
  proc: ReturnType<typeof Bun.spawn> | null
  stdin: import('bun').FileSink | null
  startingPromise: Promise<StartResult> | null
  stderrTail: string
  errorCode: DesktopErrorCode
  errorMessage: string
  accessibilityWarning: boolean
  micDevice: string
  micMissingLoopback: boolean
  camera?: LinuxCamera
  activeMic?: MicPlayout
  startedAt: number
  lastActivityAt: number
}

export type StartResult =
  | {ok: true; port: number; secret: string; prefix: string}
  | {ok: false; code: DesktopErrorCode; error: string}

export type DesktopStatus = {
  id: string
  name: string
  local: boolean
  online: boolean
  host: string
  os: 'macos' | 'linux' | 'unknown'
  model: string
  phase: VoxlLifecycleState['phase']
  viewers: number
  readOnly: boolean
  relayAvailable: boolean | null
  voxlInstalled: boolean | null
  voxlVersion: string
  errorCode: DesktopErrorCode
  error: string
  accessibilityWarning: boolean
  micDevice: string
  micMissingLoopback: boolean
  url: string
  directUrl: string
}

export type LaunchResult =
  | {ok: true; mode: 'local' | 'direct' | 'proxy'; machine: string; baseUrl: string; cleanUrl: string; url: string}
  | {ok: false; error: string}

const TAILSCALE_CLIS = (home: string) => [
  '/Applications/Tailscale.app/Contents/MacOS/Tailscale',
  '/opt/homebrew/bin/tailscale',
  '/usr/local/bin/tailscale',
  join(home, '.local/bin/tailscale'),
  join(home, 'go/bin/tailscale'),
]

/**
 * Parse `tailscale serve status --json` and return the HTTPS URL forwarding
 * to `127.0.0.1:<localPort>` (or localhost / [::1]), or null if none.
 */
export function parseTailscaleServeUrl(serveJson: string, localPort: number): string | null {
  let root: Record<string, unknown>
  try {
    root = JSON.parse(serveJson) as Record<string, unknown>
  } catch {
    return null
  }
  const web = root?.Web
  if (!web || typeof web !== 'object') return null
  const want = new Set([`http://127.0.0.1:${localPort}`, `http://localhost:${localPort}`, `http://[::1]:${localPort}`])
  for (const [hostPort, entry] of Object.entries(web as Record<string, unknown>)) {
    if (!entry || typeof entry !== 'object') continue
    const handlers = (entry as Record<string, unknown>).Handlers
    if (!handlers || typeof handlers !== 'object') continue
    const idx = hostPort.lastIndexOf(':')
    if (idx <= 0) continue
    const host = hostPort.slice(0, idx)
    const port = Number(hostPort.slice(idx + 1))
    if (!host || !Number.isFinite(port) || port <= 0) continue
    for (const h of Object.values(handlers as Record<string, unknown>)) {
      if (!h || typeof h !== 'object') continue
      const proxy = String((h as Record<string, unknown>).Proxy ?? '').trim().replace(/\/+$/, '')
      if (want.has(proxy)) {
        return port === 443 ? `https://${host}` : `https://${host}:${port}`
      }
    }
  }
  return null
}

/**
 * Returns true when `version` (e.g. "0.1.143") supports single-use `?g=`
 * desktop bootstrap grants (introduced in 0.1.143).
 */
export function supportsDesktopGrant(version: string): boolean {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(version.trim())
  if (!m) return false
  const major = Number(m[1])
  const minor = Number(m[2])
  const patch = Number(m[3])
  if (major !== 0) return major > 0
  if (minor !== 1) return minor > 1
  return patch >= 143
}

const REMOTE_DIRECT_LAUNCH_SCRIPT = [
  'set -u',
  'code="$1"',
  'exp="$2"',
  'port=$(defaults read dev.reflex.app port 2>/dev/null || echo 47823)',
  'case "$port" in ""|*[!0-9]*) port=47823 ;; esac',
  'health=$(curl -fsS -m 1 "http://127.0.0.1:$port/api/health" 2>/dev/null || true)',
  'case "$health" in *\'"reflexd"\'*) ;; *) echo "NO_REFLEXD"; exit 0 ;; esac',
  'ts=""',
  'for c in /Applications/Tailscale.app/Contents/MacOS/Tailscale /opt/homebrew/bin/tailscale /usr/local/bin/tailscale "$HOME/.local/bin/tailscale" "$HOME/go/bin/tailscale"; do',
  '  if [ -x "$c" ]; then ts="$c"; break; fi',
  'done',
  '[ -n "$ts" ] || { echo "NO_TAILSCALE"; exit 0; }',
  'serve=$("$ts" serve status --json 2>/dev/null || echo "{}")',
  'ver=$(defaults read /Applications/Reflex.app/Contents/Info CFBundleShortVersionString 2>/dev/null || echo "")',
  'printf "PORT=%s\\nVER=%s\\nSERVE_BEGIN\\n%s\\nSERVE_END\\n" "$port" "$ver" "$serve"',
  'dir="$HOME/Library/Application Support/Reflex/grants"',
  'mkdir -p "$dir" && chmod 700 "$dir"',
  'umask 077',
  'printf "%s\\n" "$exp" > "$dir/$code"',
].join('\n') + '\n'

export type VoxlWsBridge = {
  machineId: string
  upstream: WebSocket | null
  queued: Array<string | Uint8Array>
  closed: boolean
  isCamera?: boolean
  linuxCamera?: LinuxCamera
  mic?: MicPlayout
}

export function normalizeMachineId(raw: string): string {
  const s = raw.trim()
  if (!s || s === '.' || s === 'local' || s === 'here' || s === LOCAL_DESKTOP_ID) return LOCAL_DESKTOP_ID
  return MACHINE_ID_RE.test(s) ? s : ''
}

export function findVoxlBinary(home: string): string | null {
  const override = process.env.REFLEX_VOXL?.trim()
  if (override && existsSync(override)) return override
  const pathDirs = (process.env.PATH ?? '').split(':').filter(Boolean)
  const candidates = [
    ...pathDirs,
    join(home, '.cargo/bin'),
    join(home, '.local/bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
  ]
  for (const dir of candidates) {
    const p = join(dir, 'voxl')
    if (existsSync(p)) return p
  }
  return null
}

export function findInstaboxBinary(home: string): string | null {
  const override = process.env.REFLEX_INSTABOX?.trim()
  if (override && existsSync(override)) return override
  const pathDirs = (process.env.PATH ?? '').split(':').filter(Boolean)
  const candidates = [
    ...pathDirs,
    join(home, '.local/bin'),
    join(home, '.bun/bin'),
    join(home, '.npm-global/bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
  ]
  for (const dir of candidates) {
    const p = join(dir, 'instabox')
    if (existsSync(p)) return p
  }
  return null
}

// hc may wrap an SSH alias or Instabox transport in Reflex Stream.
export function desktopTarget(raw: string): string {
  // Mesh peers may spell the executable as /Users/.../.local/bin/instabox.
  // Keep just the box identifier. Never run a path supplied by a peer.
  const wrapped = raw.includes(' reflex-stream ')
  const box = /(?:^| )(?:\/[\w./-]+\/)?instabox ssh ([\w][\w.-]*)(?: --)?$/.exec(raw)
  if (box && (wrapped || box.index === 0)) return 'instabox ssh ' + box[1] + ' --'
  if (!wrapped) return raw
  const ssh = / \/usr\/bin\/ssh -T -o BatchMode=yes -o ConnectTimeout=15 ((?:[\w][\w.-]*@)?[\w][\w.-]*)$/.exec(raw)
  return ssh?.[1] ?? ''
}

export function parseInstaboxTarget(target: string): string | null {
  const m = /^instabox\s+ssh\s+([a-zA-Z0-9._-]+)(?:\s+--)?$/.exec(target.trim())
  return m ? m[1]! : null
}

export function buildRemoteSshSpec(
  home: string,
  target: string,
  sshFlags: string[],
  remoteCmd?: string,
): {bin: string; args: string[]} | null {
  const boxId = parseInstaboxTarget(target)
  if (boxId) {
    const bin = findInstaboxBinary(home)
    if (!bin) return null
    const args = ['ssh', boxId, '--no-paste', '--', ...sshFlags]
    if (remoteCmd) args.push(remoteCmd)
    return {bin, args}
  }
  const args = [...sshFlags, target]
  if (remoteCmd) args.push('--', remoteCmd)
  return {bin: '/usr/bin/ssh', args}
}

function pickFreeLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createNetServer()
    s.unref()
    s.once('error', reject)
    s.listen(0, '127.0.0.1', () => {
      const addr = s.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      s.close(() => (port > 0 ? resolve(port) : reject(new Error('failed to pick free port'))))
    })
  })
}

function pickRemotePort(): number {
  return 39100 + Math.floor(Math.random() * 9800)
}

function randomSecret(): string {
  return randomBytes(16).toString('hex')
}

export function classifyStderr(text: string, machine = 'this Mac'): {code: DesktopErrorCode; message: string; accessibilityWarning: boolean} {
  const accessibilityWarning = /Accessibility permission is missing/i.test(text)
  if (/VOXL_ERR:not_installed/i.test(text)) {
    return {
      code: 'not_installed',
      message: `voxl is not installed on ${machine} (brew install x264 opus pkgconf esbuild && cargo install voxl-server).`,
      accessibilityWarning,
    }
  }
  // Only classify as Screen Recording denial when voxl explicitly failed the
  // CGPreflightScreenCaptureAccess check or ScreenCaptureKit reported a TCC
  // denial. voxl appends "(is Screen Recording allowed...?)" to *every*
  // shareable_display() error — including "display N is not available for
  // capture" when a headless/sleeping Mac's display hasn't woken up yet.
  if (
    /Screen Recording permission is missing|declined TCC|user declined|(?:not authorized|permission denied).*screen/i.test(
      text,
    )
  ) {
    return {
      code: 'screen_recording_denied',
      message:
        `Screen Recording permission is missing on ${machine}. Run Reflex there and allow it in System Settings → Privacy & Security → Screen & System Audio Recording. If missing, use + to add /Applications/Reflex.app, then reopen it.`,
      accessibilityWarning,
    }
  }
  if (
    /display\s+\d+\s+is not available for capture|no display\b|display is no longer connected|display is asleep|display asleep|waking the display|no shareable content|timed out listing displays/i.test(
      text,
    )
  ) {
    return {
      code: 'display_asleep',
      message: 'The display is asleep or offline (common on headless Macs). Retry to wake the display.',
      accessibilityWarning,
    }
  }
  if (/Permission denied|Connection refused|Could not resolve hostname|Operation timed out|Connection closed by remote/i.test(text)) {
    return {
      code: 'ssh_failed',
      message: 'Could not reach this Mac over SSH (asleep, offline, or SSH tunnel refused).',
      accessibilityWarning,
    }
  }
  return {code: '', message: '', accessibilityWarning}
}

function wakeMacDisplay(seconds = 15): void {
  if (process.platform !== 'darwin' || !existsSync('/usr/bin/caffeinate')) return
  try {
    const p = Bun.spawn(['/usr/bin/caffeinate', '-u', '-t', String(seconds)], {
      stdin: 'ignore',
      stdout: 'ignore',
      stderr: 'ignore',
    })
    p.unref?.()
  } catch {}
}

function keepMacDisplayAwakeForPid(pid: number): void {
  if (process.platform !== 'darwin' || pid <= 0 || !existsSync('/usr/bin/caffeinate')) return
  try {
    const p = Bun.spawn(['/usr/bin/caffeinate', '-d', '-w', String(pid)], {
      stdin: 'ignore',
      stdout: 'ignore',
      stderr: 'ignore',
    })
    p.unref?.()
  } catch {}
}

// A PulseAudio server alone isn't a microphone. Create a private source
// per interactive desktop and release only the module this launcher owns.
const LINUX_MIC_SETUP = `
micdir=
module=
cleanup_mic() {
  if [ -n "$module" ]; then pactl unload-module "$module" >/dev/null 2>&1 || :; fi
  if [ -n "$micdir" ]; then
    [ ! -p "$micdir/audio" ] || unlink "$micdir/audio"
    rmdir "$micdir" 2>/dev/null || :
  fi
}
trap cleanup_mic EXIT
if pactl info >/dev/null 2>&1 && micdir=$(mktemp -d /tmp/reflex-mic.XXXXXXXX); then
  module=$(pactl load-module module-pipe-source source_name=reflex_mic_$$ source_properties=device.description=Reflex_Microphone file="$micdir/audio" format=s16le rate=48000 channels=1 2>/dev/null)
  case "$module" in
    ''|*[!0-9]*) module= ;;
    *) set -- "$@" --microphone-enabled "--microphone-fifo=$micdir/audio" ;;
  esac
fi
`

// Probe on the destination Mac. If the HAL plug-in is absent or not yet
// loaded, leave device selection to voxl (BlackHole and other loopbacks).
export const MAC_MIC_SETUP = `
probe=/Library/Audio/Plug-Ins/HAL/ReflexMicrophone.driver/Contents/Helpers/ready
if [ -x "$probe" ] && "$probe" </dev/null; then
  set -- "$@" "--microphone-device=Reflex Microphone"
fi
`

const LOCAL_LINUX_VOXL = LINUX_MIC_SETUP + `
"$@" </dev/null &
vpid=$!
trap 'kill "$vpid" 2>/dev/null; wait "$vpid" 2>/dev/null' INT TERM HUP
wait "$vpid"
`

// POSIX remote launcher: reads VOXL_PASSWORD on stdin line 1 (never in ps aux),
// starts voxl strictly on remote 127.0.0.1:<port>, and terminates voxl the moment
// SSH stdin closes (EOF) so remote Macs never leak orphaned voxl processes.
//
// IMPORTANT: In non-interactive POSIX /bin/sh, background commands (`&`) get
// stdin redirected to /dev/null unless explicitly redirected from another FD.
// Duplicating stdin to FD 3 (`exec 3<&0`) before backgrounding ensures `cat <&3`
// blocks until the real SSH pipe hits EOF instead of immediately sending SIGTERM (143).
export const REMOTE_VOXL_LAUNCHER = [
  'exec 3<&0',
  'IFS= read -r VOXL_PASSWORD <&3 || exit 1',
  'export VOXL_PASSWORD',
  'PATH="$HOME/.cargo/bin:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"',
  'bin=$(command -v voxl 2>/dev/null || true)',
  '[ -n "$bin" ] || { echo "VOXL_ERR:not_installed" >&2; exit 127; }',
  'os=$(uname -s 2>/dev/null || echo "")',
  'if [ "$os" = "Darwin" ] && [ -x /usr/bin/caffeinate ]; then',
  '  /usr/bin/caffeinate -u -t 15 </dev/null >/dev/null 2>&1 3<&- &',
  'fi',
  'if [ "$os" = "Linux" ]; then',
  '  if [ -z "${DISPLAY:-}" ]; then',
  '    for xs in /tmp/.X11-unix/X*; do',
  '      [ -S "$xs" ] || continue',
  '      DISPLAY=":${xs##*/X}"',
  '      export DISPLAY',
  '      break',
  '    done',
  '  fi',
  '  if command -v xrandr >/dev/null 2>&1; then',
  '    cur=$(xrandr 2>/dev/null | sed -n "s/.*current \\([0-9]*\\) x \\([0-9]*\\).*/\\1 \\2/p" | head -n 1)',
  '    cw=${cur%% *}; ch=${cur##* }',
  '    if [ -n "$cw" ] && [ -n "$ch" ] && [ $(( (cw % 2) + (ch % 2) )) -ne 0 ]; then',
  '      xrandr -s 1280x800 2>/dev/null || xrandr -s 1920x1080 2>/dev/null || true',
  '    fi',
  '  fi',
  'fi',
  'port=$1; title=$2; ro=$3; shift 3',
  'if [ "$ro" = "1" ]; then',
  '  "$bin" --addr=127.0.0.1 --port="$port" --allowed-hosts=127.0.0.1,localhost --title="$title" --read-only "$@" </dev/null 3<&- &',
  'elif [ "$os" = "Linux" ]; then',
  LINUX_MIC_SETUP,
  '  "$bin" --addr=127.0.0.1 --port="$port" --allowed-hosts=127.0.0.1,localhost --title="$title" --enable-resize "$@" </dev/null 3<&- &',
  'else',
  MAC_MIC_SETUP,
  '  "$bin" --addr=127.0.0.1 --port="$port" --allowed-hosts=127.0.0.1,localhost --title="$title" --microphone-enabled "$@" </dev/null 3<&- &',
  'fi',
  'vpid=$!',
  'trap \'kill "$vpid" 2>/dev/null; wait "$vpid" 2>/dev/null\' INT TERM HUP',
  '(cat <&3 >/dev/null 2>&1; kill "$vpid" 2>/dev/null) &',
  'wpid=$!',
  'exec 3<&-',
  'wait "$vpid"',
  'rc=$?',
  'kill "$wpid" 2>/dev/null || true',
  'exit "$rc"',
].join('\n')

// Probe a remote Mac for a live GUI-session reflexd so hub-proxied streams can
// relay to the remote Mac's own reflexd (/desktop/this-mac/*), inheriting
// Reflex.app's macOS Screen Recording & Accessibility TCC permissions rather
// than spawning voxl under sshd-keygen-wrapper.
const REMOTE_RELAY_CHECK = [
  'set -u',
  'port=$(defaults read dev.reflex.app port 2>/dev/null || echo 47823)',
  'case "$port" in ""|*[!0-9]*) port=47823 ;; esac',
  'health=$(curl -fsS -m 1 "http://127.0.0.1:$port/api/health" 2>/dev/null || true)',
  'case "$health" in *\'"reflexd"\'*) ;; *) exit 1 ;; esac',
  'dir="$HOME/Library/Application Support/Reflex"',
  'case "$health" in',
  '  *\'"desktopRelay":true\'*) file="$dir/desktop-relay" ;;',
  '  *\'"desktopRelay"\'*) exit 1 ;;',
  '  *) file="$dir/token" ;;', // Compatibility with older Phone Remote installations.
  'esac',
  '[ -s "$file" ] || exit 1',
]

const REMOTE_DESKTOP_STATUS = [
  '[ "$(uname -s)" = Darwin ] || exit 1',
  'PATH="$HOME/.cargo/bin:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"',
  'if command -v voxl >/dev/null; then echo VOXL=yes; else echo VOXL=no; fi',
  ...REMOTE_RELAY_CHECK,
  'echo RELAY=yes',
].join('\n') + '\n'

const REMOTE_REFLEXD_RELAY_PROBE = [
  ...REMOTE_RELAY_CHECK,
  'tok=$(cat "$file")',
  '[ -n "$tok" ] || exit 1',
  'printf "PORT=%s\\nTOKEN=%s\\n" "$port" "$tok"',
].join('\n') + '\n'

function shSingleQuote(s: string): string {
  return "'" + s.replace(/'/g, "'\\''") + "'"
}

export class VoxlManager {
  private entries = new Map<string, SidecarEntry>()
  private idleTimer: ReturnType<typeof setInterval> | null = null
  private localNameCache: string | null = null
  private localVersionCache: {checkedAt: number; installed: boolean; version: string} | null = null
  private localServeCache: {checkedAt: number; port: number; url: string | null} | null = null
  private relayAvailable = new Map<string, boolean>()
  private remoteProbeCache = new Map<string, {checkedAt: number; installed: boolean; version: string; os: 'macos' | 'linux' | 'unknown'; model: string}>()
  private remoteDirectCache = new Map<string, {checkedAt: number; baseUrl: string}>()
  private settings: VoxlStreamSettings = {...DEFAULT_VOXL_SETTINGS}

  constructor(
    private readonly cfg: {
      home: string
      coreSock: string
      data: string
      web?: string
      idleTickMs?: number
    },
  ) {
    this.settings = this.loadSettings()
    const tickMs = cfg.idleTickMs ?? 60_000
    this.idleTimer = setInterval(() => this.onIdleTick(), tickMs)
    this.idleTimer.unref?.()
  }

  private settingsPath(): string {
    return join(this.cfg.data, 'voxl-settings.json')
  }

  private loadSettings(): VoxlStreamSettings {
    try {
      const p = this.settingsPath()
      if (existsSync(p)) {
        const raw = JSON.parse(readFileSync(p, 'utf8'))
        return normalizeVoxlSettings(raw, DEFAULT_VOXL_SETTINGS)
      }
    } catch {}
    return {...DEFAULT_VOXL_SETTINGS}
  }

  private saveSettings(s: VoxlStreamSettings) {
    try {
      mkdirSync(this.cfg.data, {recursive: true, mode: 0o700})
      writeFileSync(this.settingsPath(), JSON.stringify(s, null, 2) + '\n', {mode: 0o600})
    } catch {}
  }

  getSettings(): VoxlStreamSettings {
    return {...this.settings}
  }

  getEffectiveArgs(platform: 'macos' | 'linux' = process.platform === 'darwin' ? 'macos' : 'linux', readOnly = false): string[] {
    return voxlSettingsToArgs(this.settings, {platform, readOnly})
  }

  updateSettings(patch: unknown, opts: {restart?: boolean} = {}): {settings: VoxlStreamSettings; restarted: boolean; args: string[]} {
    const prev = this.settings
    const next = normalizeVoxlSettings(patch, prev)
    this.settings = next
    this.saveSettings(next)
    const encoderChanged = voxlSettingsChangedEncoder(prev, next)
    let restarted = false
    if (opts.restart !== false && encoderChanged) {
      const local = this.entries.get(LOCAL_DESKTOP_ID)
      if (local && (local.state.phase === 'running' || local.state.phase === 'starting')) {
        this.stop(LOCAL_DESKTOP_ID)
        restarted = true
      }
    }
    return {settings: {...next}, restarted, args: this.getEffectiveArgs()}
  }

  close() {
    if (this.idleTimer) {
      clearInterval(this.idleTimer)
      this.idleTimer = null
    }
    for (const id of [...this.entries.keys()]) {
      this.stop(id)
    }
  }

  private async localMachineName(): Promise<string> {
    if (this.localNameCache) return this.localNameCache
    if (process.platform === 'darwin') {
      const r = await Host.run('/usr/sbin/scutil', ['--get', 'ComputerName'], '', 4096, 1500)
      if (r.ok && r.v.status === 0 && r.v.out.trim()) {
        this.localNameCache = r.v.out.trim()
        return this.localNameCache
      }
    }
    this.localNameCache = hostname().replace(/\.local$/, '') || 'This Mac'
    return this.localNameCache
  }

  private async localVoxlInfo(): Promise<{installed: boolean; version: string}> {
    const now = Date.now()
    if (this.localVersionCache && now - this.localVersionCache.checkedAt < 15_000) {
      return {installed: this.localVersionCache.installed, version: this.localVersionCache.version}
    }
    const bin = findVoxlBinary(this.cfg.home)
    if (!bin) {
      this.localVersionCache = {checkedAt: now, installed: false, version: ''}
      return {installed: false, version: ''}
    }
    const r = await Host.run(bin, ['--version'], '', 4096, 2500)
    const ver = r.ok ? (r.v.out + ' ' + r.v.err).match(/\d+\.\d+\.\d+/)?.[0] ?? '' : ''
    this.localVersionCache = {checkedAt: now, installed: true, version: ver}
    return {installed: true, version: ver}
  }

  isReadOnly(id: string) {
    const entry = this.entries.get(id)
    return entry?.readOnly === true && (entry.state.phase === 'running' || entry.state.phase === 'starting')
  }

  async discoverMachines(): Promise<DesktopMachine[]> {
    const localName = await this.localMachineName()
    const out: DesktopMachine[] = [
      {
        id: LOCAL_DESKTOP_ID,
        name: localName,
        local: true,
        target: '',
        host: hostname().replace(/\.local$/, ''),
        online: true,
        os: process.platform === 'darwin' ? 'macos' : 'linux',
        model: process.platform === 'darwin' ? 'This Mac' : 'This Machine',
      },
    ]
    const seen = new Set<string>([LOCAL_DESKTOP_ID])

    // Discover ONLY your configured Reflex / herdr-core machines (Macs + added Instabox machines like workbench).
    if (this.cfg.coreSock) {
      const r = await Hc.call(this.cfg.coreSock, 'machine.list', '{}', 3000)
      if (r.ok) {
        for (const m of Js.asList(Js.get(r.v, 'machines'))) {
          const name = Js.textAt(m, 'name')
          const target = desktopTarget(Js.textAt(m, 'target') || Js.textAt(m, 'host'))
          const state = Js.textAt(m, 'state')
          const host = Js.textAt(m, 'host') || target
          const temp = Js.asBool(Js.get(m, 'temporary'))
          if (!target || !name || seen.has(name) || !MACHINE_ID_RE.test(name)) continue
          const boxId = parseInstaboxTarget(target)
          if (boxId) {
            if (name.startsWith('sc-')) continue
            seen.add(name)
            out.push({
              id: name,
              name,
              local: false,
              target,
              host,
              online: state === 'connected',
              os: 'linux',
              model: 'Instabox',
            })
            continue
          }
          // Skip boat and transient non-instabox sandboxes for now.
          if (temp || target.includes('boat ssh') || name.startsWith('lane-') || name.startsWith('sc-')) continue
          seen.add(name)
          const cached = this.remoteProbeCache.get(name)
          out.push({
            id: name,
            name,
            local: false,
            target,
            host,
            online: state === 'connected',
            os: cached?.os ?? 'unknown',
            model: cached?.model ?? '',
          })
        }
      }
    }

    return out
  }

  async localTailscaleServeUrl(localPort: number): Promise<string | null> {
    const now = Date.now()
    if (this.localServeCache && this.localServeCache.port === localPort && now - this.localServeCache.checkedAt < 15_000) {
      return this.localServeCache.url
    }
    let resolved: string | null = null
    for (const cli of TAILSCALE_CLIS(this.cfg.home)) {
      if (!existsSync(cli)) continue
      const r = await Host.run(cli, ['serve', 'status', '--json'], '', 65536, 2000)
      if (r.ok && r.v.status === 0) {
        resolved = parseTailscaleServeUrl(r.v.out, localPort)
        if (resolved) break
      }
    }
    this.localServeCache = {checkedAt: now, port: localPort, url: resolved}
    return resolved
  }

  /**
   * Resolve the best URL to launch a desktop stream:
   * - `this-mac`: local Tailscale HTTPS URL (or loopback) with a 60 s one-time grant.
   * - remote Mac: DIRECT to that Mac's own Tailscale HTTPS Reflex endpoint
   *   (zero SSH tunnel, zero hairpinning through this Mac) with a 60 s one-time
   *   grant whenever Reflex 0.1.143+ & Tailscale Serve are running there;
   *   otherwise falls back seamlessly to this Mac's SSH-tunneled `/desktop/<m>/` proxy.
   */
  async resolveLaunch(
    rawMachine: string,
    localPort: number,
    issueLocalGrant: () => Promise<string>,
  ): Promise<LaunchResult> {
    const id = normalizeMachineId(rawMachine)
    if (!id) return {ok: false, error: 'Invalid machine name'}
    const machines = await this.discoverMachines()
    const machine = machines.find((m) => m.id === id)
    if (!machine) return {ok: false, error: `Unknown machine: ${id}`}

    if (machine.local) {
      const localBase = (await this.localTailscaleServeUrl(localPort)) ?? `http://127.0.0.1:${localPort}`
      const grant = await issueLocalGrant()
      const cleanUrl = `${localBase}/desktop/${LOCAL_DESKTOP_ID}/`
      return {ok: true, mode: 'local', machine: LOCAL_DESKTOP_ID, baseUrl: localBase, cleanUrl, url: `${cleanUrl}?g=${grant}`}
    }

    if (machine.online && machine.target && !parseInstaboxTarget(machine.target)) {
      const direct = await this.probeAndGrantRemote(machine.id, machine.target)
      if (direct) {
        const cleanUrl = `${direct.baseUrl}/desktop/${LOCAL_DESKTOP_ID}/`
        return {ok: true, mode: 'direct', machine: machine.id, baseUrl: direct.baseUrl, cleanUrl, url: `${cleanUrl}?g=${direct.grant}`}
      }
    }

    // Fallback: SSH-tunneled hub proxy through this Mac's reflexd.
    const localBase = (await this.localTailscaleServeUrl(localPort)) ?? `http://127.0.0.1:${localPort}`
    const grant = await issueLocalGrant()
    const cleanUrl = `${localBase}/desktop/${encodeURIComponent(machine.id)}/`
    return {ok: true, mode: 'proxy', machine: machine.id, baseUrl: localBase, cleanUrl, url: `${cleanUrl}?g=${grant}`}
  }

  private async probeAndGrantRemote(machineId: string, target: string): Promise<{baseUrl: string; grant: string} | null> {
    const grant = randomBytes(16).toString('hex')
    const expiresAt = String(Date.now() + 60_000)
    const r = await Host.run(
      '/usr/bin/ssh',
      ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=4', '--', target, '/bin/sh', '-s', '--', grant, expiresAt],
      REMOTE_DIRECT_LAUNCH_SCRIPT,
      65536,
      6000,
    )
    if (!r.ok || r.v.status !== 0) return null
    const out = r.v.out
    const portMatch = /^PORT=(\d+)$/m.exec(out)
    const verMatch = /^VER=(.*)$/m.exec(out)
    const serveMatch = /SERVE_BEGIN\n([\s\S]*?)\nSERVE_END/.exec(out)
    if (!portMatch || !verMatch || !serveMatch) return null
    const port = Number(portMatch[1])
    const ver = verMatch[1]!.trim()
    if (!supportsDesktopGrant(ver)) return null
    const baseUrl = parseTailscaleServeUrl(serveMatch[1]!, port)
    if (!baseUrl) return null
    this.remoteDirectCache.set(machineId, {checkedAt: Date.now(), baseUrl})
    return {baseUrl, grant}
  }

  // The card polls every three seconds. Check setup off the request path,
  // without starting capture or returning any credential during discovery.
  private checkedSetup = new Map<string, number>()

  private async checkSetup(m: DesktopMachine) {
    const now = Date.now()
    if (now - (this.checkedSetup.get(m.id) ?? 0) < 30_000) return
    this.checkedSetup.set(m.id, now)
    const r = await Host.run('/usr/bin/ssh',
      ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=4', '--', m.target, '/bin/sh', '-s'],
      REMOTE_DESKTOP_STATUS, 4096, 5000)
    if (!r.ok || !/^VOXL=(yes|no)$/m.test(r.v.out)) {
      this.relayAvailable.delete(m.id)
      this.remoteProbeCache.delete(m.id)
      return
    }
    this.relayAvailable.set(m.id, /^RELAY=yes$/m.test(r.v.out))
    this.remoteProbeCache.set(m.id, {checkedAt: now, installed: /^VOXL=yes$/m.test(r.v.out), version: '', os: 'macos', model: ''})
  }

  async listStatus(): Promise<DesktopStatus[]> {
    const machines = await this.discoverMachines()
    const localInfo = await this.localVoxlInfo()
    return machines.map((m) => {
      if (!m.local && m.online && m.os !== 'linux' && m.target) void this.checkSetup(m)
      const e = this.entries.get(m.id)
      const remoteCache = !m.local ? this.remoteProbeCache.get(m.id) : undefined
      const directBase = !m.local ? this.remoteDirectCache.get(m.id)?.baseUrl : undefined
      return {
        id: m.id,
        name: m.name,
        local: m.local,
        online: m.online,
        host: m.host,
        os: m.os,
        model: m.model,
        phase: e?.state.phase ?? 'stopped',
        viewers: e?.state.viewers ?? 0,
        readOnly: e?.readOnly ?? false,
        relayAvailable: m.online ? this.relayAvailable.get(m.id) ?? null : null,
        voxlInstalled: m.local ? localInfo.installed : (remoteCache ? remoteCache.installed : null),
        voxlVersion: m.local ? localInfo.version : (remoteCache?.version ?? ''),
        errorCode: e?.errorCode ?? '',
        error: e?.errorMessage ?? '',
        accessibilityWarning: e?.accessibilityWarning ?? false,
        micDevice: e?.micDevice ?? '',
        micMissingLoopback: e?.micMissingLoopback ?? false,
        url: `/desktop/${encodeURIComponent(m.id)}/`,
        directUrl: directBase ? `${directBase}/desktop/${LOCAL_DESKTOP_ID}/` : '',
      }
    })
  }

  private getOrCreateEntry(m: DesktopMachine, readOnly: boolean): SidecarEntry {
    const existing = this.entries.get(m.id)
    if (existing) {
      existing.target = m.target
      existing.title = `${m.name} — Reflex`
      return existing
    }
    const entry: SidecarEntry = {
      machineId: m.id,
      local: m.local,
      target: m.target,
      title: `${m.name} — Reflex`,
      state: {...EMPTY_VOXL_LIFECYCLE},
      port: 0,
      secret: '',
      upstreamPrefix: '',
      readOnly,
      proc: null,
      stdin: null,
      startingPromise: null,
      stderrTail: '',
      errorCode: '',
      errorMessage: '',
      accessibilityWarning: false,
      micDevice: '',
      micMissingLoopback: false,
      startedAt: 0,
      lastActivityAt: Date.now(),
    }
    this.entries.set(m.id, entry)
    return entry
  }

  async ensureStarted(rawMachine: string, opts: {readOnly?: boolean; resetBackoff?: boolean} = {}): Promise<StartResult> {
    const id = normalizeMachineId(rawMachine)
    if (!id) return {ok: false, code: 'start_failed', error: 'Invalid machine name'}
    const machines = await this.discoverMachines()
    const machine = machines.find((m) => m.id === id)
    if (!machine) return {ok: false, code: 'start_failed', error: `Unknown machine: ${id}`}
    if (!machine.local && !machine.online) {
      return {ok: false, code: 'ssh_failed', error: `${machine.name} is currently offline or disconnected.`}
    }

    const wantReadOnly = Boolean(opts.readOnly)
    const entry = this.getOrCreateEntry(machine, wantReadOnly)

    // If mode changed (read-only <-> interactive) while running, restart cleanly.
    if (entry.state.phase === 'running' && entry.readOnly !== wantReadOnly && opts.readOnly !== undefined) {
      this.stop(id)
    }

    if (entry.state.phase === 'running' && entry.port > 0 && entry.secret) {
      entry.state = stepVoxlLifecycle(entry.state, 'request_start')
      entry.lastActivityAt = Date.now()
      return {ok: true, port: entry.port, secret: entry.secret, prefix: entry.upstreamPrefix}
    }

    if (entry.startingPromise) return entry.startingPromise

    if (entry.state.phase === 'backoff') {
      if (opts.resetBackoff) {
        entry.state = stepVoxlLifecycle(entry.state, 'reset_backoff')
      } else {
        return {
          ok: false,
          code: entry.errorCode || 'backoff',
          error: entry.errorMessage || 'voxl exited repeatedly; check Screen Recording permission or wake the display and retry.',
        }
      }
    }

    entry.readOnly = wantReadOnly
    entry.startingPromise = this.launchSidecarWithWakeRetry(entry).finally(() => {
      entry.startingPromise = null
    })
    return entry.startingPromise
  }

  private async launchSidecarWithWakeRetry(entry: SidecarEntry): Promise<StartResult> {
    const first = await this.launchSidecar(entry)
    if (first.ok || first.code !== 'display_asleep') return first
    if (!entry.local || process.platform !== 'darwin') return first
    // Display was asleep (common on headless Macs with virtual displays):
    // assert UserIsActive via caffeinate -u, wait briefly for WindowServer to
    // bring the display online, and retry once transparently.
    wakeMacDisplay(20)
    await Host.sleep(1200)
    if (entry.state.phase === 'backoff') {
      entry.state = stepVoxlLifecycle(entry.state, 'reset_backoff')
    }
    return this.launchSidecar(entry)
  }

  private async launchSidecar(entry: SidecarEntry): Promise<StartResult> {
    entry.stderrTail = ''
    entry.errorCode = ''
    entry.errorMessage = ''
    entry.accessibilityWarning = false
    entry.micDevice = ''
    entry.micMissingLoopback = false

    let localPort: number
    try {
      localPort = await pickFreeLoopbackPort()
    } catch (err) {
      return {ok: false, code: 'start_failed', error: String((err as Error)?.message ?? err)}
    }

    let secret = randomSecret()
    let upstreamPrefix = ''
    let remoteRelay = false
    entry.state = stepVoxlLifecycle(entry.state, 'request_start')
    entry.port = localPort
    entry.secret = secret
    entry.upstreamPrefix = ''
    entry.startedAt = Date.now()
    entry.lastActivityAt = Date.now()

    let proc: ReturnType<typeof Bun.spawn>
    if (entry.local) {
      const bin = findVoxlBinary(this.cfg.home)
      if (!bin) {
        this.cleanupEntryProcess(entry, 'not_installed', 'voxl is not installed on this Mac (brew install x264 opus pkgconf esbuild && cargo install voxl-server).')
        return {ok: false, code: 'not_installed', error: entry.errorMessage}
      }
      wakeMacDisplay(15)
      const faviconPath = this.cfg.web ? join(this.cfg.web, 'favicon.png') : ''
      const extraArgs = voxlSettingsToArgs(this.settings, {
        platform: process.platform === 'darwin' ? 'macos' : 'linux',
        readOnly: entry.readOnly,
      })
      const args = [
        bin,
        '--addr=127.0.0.1',
        `--port=${localPort}`,
        '--allowed-hosts=127.0.0.1,localhost',
        `--title=${entry.title}`,
        ...(faviconPath && existsSync(faviconPath) ? [`--favicon=${faviconPath}`] : []),
        ...(entry.readOnly ? ['--read-only'] : process.platform === 'linux' ? [] : ['--microphone-enabled']),
        ...extraArgs,
      ]
      const env: Record<string, string> = {}
      for (const [k, v] of Object.entries(process.env)) {
        if (v !== undefined) env[k] = v
      }
      env.VOXL_PASSWORD = secret
      try {
        const launcher = process.platform === 'linux' ? LOCAL_LINUX_VOXL : MAC_MIC_SETUP + 'exec "$@"'
        const command = entry.readOnly ? args : ['/bin/sh', '-c', launcher, 'reflex-voxl', ...args]
        proc = Bun.spawn(command, {stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', env})
      } catch (err) {
        this.cleanupEntryProcess(entry, 'start_failed', `Failed to start voxl: ${String((err as Error)?.message ?? err)}`)
        return {ok: false, code: 'start_failed', error: entry.errorMessage}
      }
      entry.stdin = null
    } else {
      const isInstabox = Boolean(parseInstaboxTarget(entry.target))
      // Prefer relaying over SSH to the remote Mac's own GUI reflexd so voxl
      // runs under Reflex.app's macOS Screen Recording & Accessibility TCC
      // permissions (rather than sshd-keygen-wrapper). Instabox runs Linux X11 directly.
      const relay = isInstabox ? null : await this.probeRemoteReflexd(entry.target)
      if (!isInstabox) this.relayAvailable.set(entry.machineId, !!relay)
      if (relay) {
        remoteRelay = true
        secret = relay.token
        upstreamPrefix = `/desktop/${LOCAL_DESKTOP_ID}`
        entry.secret = secret
        entry.upstreamPrefix = upstreamPrefix
        const args = [
          '/usr/bin/ssh',
          '-N',
          '-o',
          'BatchMode=yes',
          '-o',
          'ExitOnForwardFailure=yes',
          '-o',
          'ServerAliveInterval=15',
          '-o',
          'ServerAliveCountMax=3',
          '-o',
          'ConnectTimeout=12',
          '-o',
          'ControlMaster=no',
          '-o',
          'ControlPath=none',
          '-L',
          `127.0.0.1:${localPort}:127.0.0.1:${relay.port}`,
          entry.target,
        ]
        try {
          proc = Bun.spawn(args, {stdin: 'ignore', stdout: 'pipe', stderr: 'pipe'})
        } catch (err) {
          this.cleanupEntryProcess(entry, 'ssh_failed', `Failed to launch SSH relay: ${String((err as Error)?.message ?? err)}`)
          return {ok: false, code: 'ssh_failed', error: entry.errorMessage}
        }
        entry.stdin = null
      } else {
        const remotePort = pickRemotePort()
        const remoteExtra = voxlSettingsToArgs(this.settings, {
          platform: isInstabox ? 'linux' : 'macos',
          readOnly: entry.readOnly,
        })
          .map(shSingleQuote)
          .join(' ')
        const remoteCmd = `sh -c ${shSingleQuote(REMOTE_VOXL_LAUNCHER)} reflex-voxl ${remotePort} ${shSingleQuote(entry.title)} ${entry.readOnly ? '1' : '0'}${remoteExtra ? ' ' + remoteExtra : ''}`
        const sshFlags = [
          ...(isInstabox ? ['-T'] : []),
          '-o',
          'BatchMode=yes',
          '-o',
          'ExitOnForwardFailure=yes',
          '-o',
          'ServerAliveInterval=15',
          '-o',
          'ServerAliveCountMax=3',
          '-o',
          'ConnectTimeout=12',
          '-o',
          'ControlMaster=no',
          '-o',
          'ControlPath=none',
          '-L',
          `127.0.0.1:${localPort}:127.0.0.1:${remotePort}`,
        ]
        const spec = buildRemoteSshSpec(this.cfg.home, entry.target, sshFlags, remoteCmd)
        if (!spec) {
          this.cleanupEntryProcess(entry, 'ssh_failed', 'instabox CLI was not found on PATH.')
          return {ok: false, code: 'ssh_failed', error: entry.errorMessage}
        }
        try {
          proc = Bun.spawn([spec.bin, ...spec.args], {stdin: 'pipe', stdout: 'pipe', stderr: 'pipe'})
        } catch (err) {
          this.cleanupEntryProcess(entry, 'ssh_failed', `Failed to launch SSH tunnel: ${String((err as Error)?.message ?? err)}`)
          return {ok: false, code: 'ssh_failed', error: entry.errorMessage}
        }
        const sink = proc.stdin as import('bun').FileSink
        entry.stdin = sink
        try {
          // Send VOXL_PASSWORD on line 1, keeping stdin open so EOF stops remote voxl.
          sink.write(secret + '\n')
          await sink.flush()
        } catch (err) {
          this.cleanupEntryProcess(entry, 'ssh_failed', `SSH tunnel closed before auth: ${String((err as Error)?.message ?? err)}`)
          return {ok: false, code: 'ssh_failed', error: entry.errorMessage}
        }
      }
    }

    entry.proc = proc
    this.drainLogs(entry, proc, proc.stderr as ReadableStream<Uint8Array>)
    this.drainLogs(entry, proc, proc.stdout as ReadableStream<Uint8Array>)

    void proc.exited.then((code) => {
      if (entry.proc !== proc) return
      entry.camera?.close()
      entry.camera = undefined
      entry.activeMic?.stop()
      entry.activeMic = undefined
      entry.proc = null
      entry.stdin = null
      const diag = classifyStderr(entry.stderrTail, entry.local ? 'this Mac' : entry.machineId)
      entry.accessibilityWarning = diag.accessibilityWarning
      if (entry.state.phase === 'starting' || entry.state.phase === 'running') {
        entry.state = stepVoxlLifecycle(entry.state, 'process_exit')
        entry.port = 0
        entry.secret = ''
        entry.upstreamPrefix = ''
        if (diag.code) {
          entry.errorCode = diag.code
          entry.errorMessage = diag.message
        } else if (entry.state.phase === 'backoff') {
          entry.errorCode = 'backoff'
          entry.errorMessage = `voxl exited repeatedly (last exit ${code}).`
        } else {
          entry.errorCode = 'display_asleep'
          entry.errorMessage = `voxl exited (status ${code}; display may have gone to sleep).`
        }
        if (!entry.local && diag.code === 'not_installed') {
          this.remoteProbeCache.set(entry.machineId, {checkedAt: Date.now(), installed: false, version: '', os: 'macos', model: ''})
        }
      }
    })

    // Poll until ready (allows display wake / SSH tunnel setup up to 15s).
    const deadline = Date.now() + 15_000
    while (Date.now() < deadline) {
      if (entry.proc !== proc) {
        const diag = classifyStderr(entry.stderrTail, entry.local ? 'this Mac' : entry.machineId)
        const code = diag.code || entry.errorCode || 'start_failed'
        const msg = diag.message || entry.errorMessage || 'voxl exited during startup.'
        return {ok: false, code, error: msg}
      }
      try {
        if (remoteRelay) {
          const healthRes = await fetch(`http://127.0.0.1:${localPort}/api/health`, {signal: AbortSignal.timeout(700)})
          if (healthRes.ok) {
            const startRes = await fetch(`http://127.0.0.1:${localPort}/api/desktops/start`, {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${secret}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({machine: LOCAL_DESKTOP_ID, readOnly: entry.readOnly}),
              signal: AbortSignal.timeout(15_000),
            })
            const body = (await startRes.json()) as {ok?: boolean; code?: DesktopErrorCode; error?: string}
            if (body.ok) {
              if (entry.proc !== proc) break
              entry.state = stepVoxlLifecycle(entry.state, 'healthy')
              this.remoteProbeCache.set(entry.machineId, {checkedAt: Date.now(), installed: true, version: '', os: 'macos', model: ''})
              return {ok: true, port: localPort, secret, prefix: upstreamPrefix}
            }
            const errCode: DesktopErrorCode = body.code || 'start_failed'
            const errMsg = errCode === 'screen_recording_denied'
              ? classifyStderr('Screen Recording permission is missing', entry.machineId).message
              : body.error ? `${entry.machineId}: ${body.error}` : `Remote Reflex could not start voxl on ${entry.machineId}.`
            if (errCode === 'not_installed') {
              this.remoteProbeCache.set(entry.machineId, {checkedAt: Date.now(), installed: false, version: '', os: 'macos', model: ''})
            }
            this.cleanupEntryProcess(entry, errCode, errMsg)
            return {ok: false, code: errCode, error: errMsg}
          }
        } else {
          const res = await fetch(`http://127.0.0.1:${localPort}/healthz`, {signal: AbortSignal.timeout(700)})
          if (res.ok) {
            if (entry.proc !== proc) break
            entry.state = stepVoxlLifecycle(entry.state, 'healthy')
            const diag = classifyStderr(entry.stderrTail, entry.local ? 'this Mac' : entry.machineId)
            entry.accessibilityWarning = diag.accessibilityWarning
            if (entry.local) {
              keepMacDisplayAwakeForPid(proc.pid)
            } else {
              this.remoteProbeCache.set(entry.machineId, {checkedAt: Date.now(), installed: true, version: '', os: 'macos', model: ''})
            }
            return {ok: true, port: localPort, secret, prefix: upstreamPrefix}
          }
        }
      } catch {
        // still starting / waking display / establishing SSH forward
      }
      await Host.sleep(150)
    }

    const diag = classifyStderr(entry.stderrTail, entry.local ? 'this Mac' : entry.machineId)
    const code = diag.code || 'start_failed'
    const msg = diag.message || 'Timed out waiting for voxl to become ready on loopback.'
    this.stop(entry.machineId)
    entry.errorCode = code
    entry.errorMessage = msg
    return {ok: false, code, error: msg}
  }

  private async probeRemoteReflexd(target: string): Promise<{port: number; token: string} | null> {
    const r = await Host.run(
      '/usr/bin/ssh',
      ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=4', '--', target, '/bin/sh', '-s'],
      REMOTE_REFLEXD_RELAY_PROBE,
      8192,
      5000,
    )
    if (!r.ok || r.v.status !== 0) return null
    const portMatch = /^PORT=(\d+)$/m.exec(r.v.out)
    const tokMatch = /^TOKEN=(.+)$/m.exec(r.v.out)
    if (!portMatch || !tokMatch) return null
    const port = Number(portMatch[1])
    const token = tokMatch[1]!.trim()
    if (!Number.isFinite(port) || port <= 0 || !token) return null
    return {port, token}
  }

  private drainLogs(entry: SidecarEntry, proc: ReturnType<typeof Bun.spawn>, stream: ReadableStream<Uint8Array>) {
    const reader = stream.getReader()
    void (async () => {
      try {
        for (;;) {
          const {value, done} = await reader.read()
          if (done || !value) break
          if (entry.proc !== proc) continue
          const text = new TextDecoder().decode(value)
          entry.stderrTail = (entry.stderrTail + text).slice(-6144)
          if (/Accessibility permission is missing/i.test(text)) {
            entry.accessibilityWarning = true
          }
          const micMatch = /microphone:\s+playing into "([^"]+)"/i.exec(text)
          if (micMatch && micMatch[1]) {
            entry.micDevice = micMatch[1]
            entry.micMissingLoopback = false
          } else if (/microphone off:\s+no (?:loopback output device|output device "Reflex Microphone")/i.test(text)) {
            entry.micMissingLoopback = true
          }
        }
      } catch {
        // stream closed
      }
    })()
  }

  private cleanupEntryProcess(entry: SidecarEntry, code: DesktopErrorCode, message: string) {
    this.killProcess(entry)
    entry.state = stepVoxlLifecycle(entry.state, 'stop')
    entry.port = 0
    entry.secret = ''
    entry.upstreamPrefix = ''
    entry.errorCode = code
    entry.errorMessage = message
  }

  private killProcess(entry: SidecarEntry) {
    entry.camera?.close()
    entry.camera = undefined
    entry.activeMic?.stop()
    entry.activeMic = undefined
    const proc = entry.proc
    const stdin = entry.stdin
    entry.proc = null
    entry.stdin = null
    if (stdin) {
      try {
        void stdin.end()
      } catch {}
    }
    if (proc) {
      try {
        proc.kill('SIGTERM')
      } catch {}
      const timer = setTimeout(() => {
        try {
          proc.kill('SIGKILL')
        } catch {}
      }, 2000)
      timer.unref?.()
    }
  }

  stop(rawMachine: string): boolean {
    const id = normalizeMachineId(rawMachine)
    if (!id) return false
    const entry = this.entries.get(id)
    if (!entry) return false
    this.killProcess(entry)
    entry.state = stepVoxlLifecycle(entry.state, 'stop')
    entry.port = 0
    entry.secret = ''
    entry.upstreamPrefix = ''
    return true
  }

  private onIdleTick() {
    for (const entry of this.entries.values()) {
      const prev = entry.state.phase
      entry.state = stepVoxlLifecycle(entry.state, 'idle_tick')
      if (prev === 'running' && entry.state.phase === 'stopped') {
        this.killProcess(entry)
        entry.port = 0
        entry.secret = ''
        entry.upstreamPrefix = ''
      }
    }
  }

  getRunningUpstream(rawMachine: string): {machineId: string; port: number; secret: string; prefix: string} | null {
    const id = normalizeMachineId(rawMachine)
    if (!id) return null
    const entry = this.entries.get(id)
    if (!entry || entry.state.phase !== 'running' || entry.port <= 0 || !entry.secret) return null
    return {machineId: id, port: entry.port, secret: entry.secret, prefix: entry.upstreamPrefix}
  }

  // Authenticated HTTP reverse proxy for /desktop/<machine>/<subpath>.
  async proxyHttp(
    req: Request,
    rawMachine: string,
    subpath: string,
    auth: {authenticated: boolean; cookieAuth: boolean; sameOrigin: boolean},
  ): Promise<Response> {
    const id = normalizeMachineId(rawMachine)
    if (!id) return new Response('Invalid desktop machine', {status: 400})

    // Ensure voxl is running on demand when loading the page or an endpoint.
    const started = await this.ensureStarted(id, {resetBackoff: subpath === '/' || subpath === '/index.html'})
    if (!started.ok) {
      if (subpath === '/' || subpath === '/index.html') {
        return new Response(errorHtml(id, started.code, started.error), {
          status: 503,
          headers: {'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store'},
        })
      }
      return Response.json({ok: false, code: started.code, error: started.error}, {status: 503})
    }

    const allowed = canProxyDesktopRequest({
      authenticated: auth.authenticated,
      cookieAuth: auth.cookieAuth,
      sameOrigin: auth.sameOrigin,
      machineValid: Boolean(id),
      hasPerLaunchSecret: started.secret.length > 0,
      loopbackUpstream: started.port > 0,
    })
    if (!allowed) return new Response('Forbidden', {status: 403})

    const entry = this.entries.get(id)
    if (entry) entry.lastActivityAt = Date.now()

    if (req.method === 'GET' && subpath === '/reflex-mic' && !started.prefix) {
      return Response.json(entry?.activeMic?.stats() ?? null, {headers: {'cache-control': 'no-store'}})
    }

    // Serve Reflex's adaptive, click-free, drift-smoothed AudioWorklet for voxl's
    // /audio.js so downlink Opus playback absorbs video bursts and Tailscale jitter
    // without voxl's fixed 50 ms hard re-priming or snap-drops.
    if (req.method === 'GET' && subpath === '/audio.js' && this.cfg.web) {
      const audioWorkletPath = join(this.cfg.web, 'voxl-audio.js')
      if (existsSync(audioWorkletPath)) {
        try {
          const src = readFileSync(audioWorkletPath, 'utf8')
          const cfgHeader = `globalThis.__REFLEX_AUDIO_CFG=${JSON.stringify({mode: this.settings.audioBuffer})};\n`
          return new Response(cfgHeader + src, {
            status: 200,
            headers: {
              'content-type': 'text/javascript; charset=utf-8',
              'cache-control': 'no-store',
            },
          })
        } catch {}
      }
    }

    const url = new URL(req.url)
    // Strip Reflex's own ?t= / ?g= if present, never leaking credentials to voxl.
    url.searchParams.delete('t')
    url.searchParams.delete('g')
    const qs = url.searchParams.toString()
    const upstreamUrl = `http://127.0.0.1:${started.port}${started.prefix}${subpath}${qs ? '?' + qs : ''}`

    const headers = new Headers()
    for (const [k, v] of req.headers.entries()) {
      const lk = k.toLowerCase()
      if (
        lk === 'host' ||
        lk === 'authorization' ||
        lk === 'cookie' ||
        lk === 'origin' ||
        lk === 'referer' ||
        lk === 'x-reflex-token' ||
        lk === 'connection' ||
        lk === 'keep-alive' ||
        lk === 'transfer-encoding' ||
        lk === 'upgrade'
      ) {
        continue
      }
      headers.set(k, v)
    }
    headers.set('host', `127.0.0.1:${started.port}`)
    headers.set('authorization', `Bearer ${started.secret}`)

    try {
      const upstream = await fetch(upstreamUrl, {
        method: req.method,
        headers,
        body: req.method === 'GET' || req.method === 'HEAD' ? undefined : req.body,
        redirect: 'manual',
      })
      const respHeaders = new Headers()
      for (const [k, v] of upstream.headers.entries()) {
        const lk = k.toLowerCase()
        // Never leak upstream Basic Auth challenge or mismatched hop-by-hop headers.
        if (lk === 'www-authenticate' || lk === 'transfer-encoding' || lk === 'connection') continue
        respHeaders.set(k, v)
      }
      if (!respHeaders.has('cache-control')) respHeaders.set('cache-control', 'no-store')
      // Inject Reflex's fullscreen/hover-pill/hold-keys overlay into voxl's HTML
      // (guarded against double-injection when relaying through a remote reflexd).
      const ct = (respHeaders.get('content-type') || '').toLowerCase()
      if (upstream.status === 200 && (subpath === '/' || subpath === '/index.html') && ct.includes('text/html')) {
        let html = await upstream.text()
        if (!html.includes('/voxl-overlay.js')) {
          const statsTag = this.settings.showStats ? '<script>window.__reflexShowStats=true;</script>' : ''
          const tag = `${statsTag}<script defer src="/voxl-overlay.js"></script>`
          html = html.includes('</body>') ? html.replace('</body>', `${tag}\n</body>`) : html + tag
        }
        respHeaders.delete('content-length')
        return new Response(html, {
          status: upstream.status,
          statusText: upstream.statusText,
          headers: respHeaders,
        })
      }
      return new Response(upstream.body, {
        status: upstream.status,
        statusText: upstream.statusText,
        headers: respHeaders,
      })
    } catch (err) {
      return new Response(
        subpath === '/' ? errorHtml(id, 'start_failed', `Upstream voxl unreachable: ${String((err as Error)?.message ?? err)}`) : 'Bad Gateway',
        {status: 502, headers: {'content-type': subpath === '/' ? 'text/html; charset=utf-8' : 'text/plain; charset=utf-8'}},
      )
    }
  }

  // Open upstream WebSocket to 127.0.0.1:<port>/ws with Authorization: Bearer <VOXL_PASSWORD>.
  async attachWebSocket(
    clientWs: ServerWebSocket<unknown>,
    rawMachine: string,
    auth: {authenticated: boolean; cookieAuth: boolean; sameOrigin: boolean},
  ): Promise<VoxlWsBridge | null> {
    const id = normalizeMachineId(rawMachine)
    if (!id) {
      clientWs.close(1008, 'invalid machine')
      return null
    }
    const started = await this.ensureStarted(id)
    if (!started.ok) {
      clientWs.close(1011, started.error.slice(0, 120))
      return null
    }
    const allowed = canProxyDesktopRequest({
      authenticated: auth.authenticated,
      cookieAuth: auth.cookieAuth,
      sameOrigin: auth.sameOrigin,
      machineValid: Boolean(id),
      hasPerLaunchSecret: started.secret.length > 0,
      loopbackUpstream: started.port > 0,
    })
    if (!allowed) {
      clientWs.close(1008, 'forbidden')
      return null
    }

    const entry = this.entries.get(id)
    if (entry) {
      entry.state = stepVoxlLifecycle(entry.state, 'viewer_join')
      entry.lastActivityAt = Date.now()
    }

    const bridge: VoxlWsBridge = {
      machineId: id,
      upstream: null,
      queued: [],
      closed: false,
    }

    // Bun's WebSocket constructor accepts custom headers on server side.
    const WsCtor = WebSocket as unknown as new (url: string, opts: {headers: Record<string, string>}) => WebSocket
    const upstream = new WsCtor(`ws://127.0.0.1:${started.port}${started.prefix}/ws`, {
      headers: {
        Authorization: `Bearer ${started.secret}`,
        Host: `127.0.0.1:${started.port}`,
      },
    })
    upstream.binaryType = 'arraybuffer'
    bridge.upstream = upstream

    upstream.addEventListener('open', () => {
      if (bridge.closed) {
        try {
          upstream.close()
        } catch {}
        return
      }
      const pending = bridge.queued
      bridge.queued = []
      for (const msg of pending) this.forwardClientWsMessage(bridge, msg)
    })

    upstream.addEventListener('message', (ev) => {
      if (bridge.closed) return
      if (entry) entry.lastActivityAt = Date.now()
      if (bridge.mic && typeof ev.data === 'string' && ev.data.includes('"mic"')) {
        try {
          const ack = JSON.parse(ev.data)
          if (ack.t === 'mic' && ack.on === false) this.stopMic(bridge)
        } catch {}
      }
      try {
        if (typeof ev.data === 'string') clientWs.sendText(ev.data)
        else if (ev.data instanceof ArrayBuffer) clientWs.sendBinary(new Uint8Array(ev.data))
        else if (ArrayBuffer.isView(ev.data)) clientWs.sendBinary(new Uint8Array(ev.data.buffer, ev.data.byteOffset, ev.data.byteLength))
      } catch {
        this.closeWebSocket(bridge)
      }
    })

    upstream.addEventListener('close', (ev) => {
      if (!bridge.closed) {
        this.closeWebSocket(bridge)
        try {
          clientWs.close(ev.code >= 1000 && ev.code < 5000 ? ev.code : 1000, ev.reason || '')
        } catch {}
      }
    })

    upstream.addEventListener('error', () => {
      if (!bridge.closed) {
        this.closeWebSocket(bridge)
        try {
          clientWs.close(1011, 'upstream error')
        } catch {}
      }
    })

    return bridge
  }

  forwardClientWsMessage(bridge: VoxlWsBridge, msg: string | Buffer | Uint8Array) {
    if (bridge.closed) return
    if (bridge.linuxCamera) {
      if (this.entries.get(bridge.machineId)?.camera === bridge.linuxCamera) bridge.linuxCamera.onMessage(msg)
      return
    }
    if (!bridge.upstream) return
    const entry = this.entries.get(bridge.machineId)
    if (entry) entry.lastActivityAt = Date.now()
    const payload = typeof msg === 'string' ? msg : msg instanceof Uint8Array ? msg : new Uint8Array(msg)
    if (bridge.upstream.readyState === WebSocket.OPEN) {
      try {
        // A relayed Mac runs its own proxy. Buffer only once at the last hop.
        if (!bridge.isCamera && entry && !entry.readOnly && !entry.upstreamPrefix) {
          if (payload === 'mi,1' || payload === 'mi,0') {
            this.stopMic(bridge)
            if (payload === 'mi,1') {
              entry.activeMic?.stop()
              bridge.mic = entry.activeMic = new MicPlayout(packet => {
                try {
                  if (bridge.upstream?.readyState === WebSocket.OPEN) bridge.upstream.send(packet)
                } catch {
                  this.closeWebSocket(bridge)
                }
              })
            }
          } else if (typeof payload !== 'string' && bridge.mic?.push(payload)) return
        }
        bridge.upstream.send(payload)
      } catch {
        this.closeWebSocket(bridge)
      }
    } else if (bridge.upstream.readyState === WebSocket.CONNECTING && bridge.queued.length < 256) {
      bridge.queued.push(payload)
    }
  }

  private stopMic(bridge: VoxlWsBridge) {
    bridge.mic?.stop()
    const entry = this.entries.get(bridge.machineId)
    if (entry && entry.activeMic === bridge.mic) entry.activeMic = undefined
    bridge.mic = undefined
  }

  closeWebSocket(bridge: VoxlWsBridge) {
    this.stopMic(bridge)
    if (bridge.closed) return
    bridge.closed = true
    bridge.linuxCamera?.stop()
    const entry = this.entries.get(bridge.machineId)
    if (bridge.linuxCamera && entry?.camera === bridge.linuxCamera) entry.camera = undefined
    bridge.queued = []
    if (bridge.upstream) {
      try {
        bridge.upstream.close()
      } catch {}
      bridge.upstream = null
    }
    if (entry && !bridge.isCamera) {
      entry.state = stepVoxlLifecycle(entry.state, 'viewer_leave')
      entry.lastActivityAt = Date.now()
    }
  }

  useCameraProcess(machine: string) {
    const entry = this.entries.get(machine)
    return !!entry && (entry.readOnly || process.platform === 'linux')
  }

  attachCameraWebSocket(
    clientWs: ServerWebSocket<unknown>,
    rawMachine: string,
    auth: {authenticated: boolean; cookieAuth: boolean; sameOrigin: boolean},
  ): VoxlWsBridge | null {
    const id = normalizeMachineId(rawMachine)
    const entry = this.entries.get(id)
    const started = this.getRunningUpstream(id)
    if (!entry || !started || entry.readOnly) {
      clientWs.close(1008, 'camera requires an interactive desktop')
      return null
    }
    const allowed = canProxyDesktopRequest({
      authenticated: auth.authenticated,
      cookieAuth: auth.cookieAuth,
      sameOrigin: auth.sameOrigin,
      machineValid: Boolean(id),
      hasPerLaunchSecret: started.secret.length > 0,
      loopbackUpstream: started.port > 0,
    })
    if (!allowed) {
      clientWs.close(1008, 'forbidden')
      return null
    }
    const bridge: VoxlWsBridge = {
      machineId: id,
      upstream: null,
      queued: [],
      closed: false,
      isCamera: true,
    }

    if (!started.prefix) {
      const target = entry.target
      const camera = new LinuxCamera(format => {
        if (entry.local) return ['/bin/sh', '-c', LINUX_CAMERA, 'reflex-camera', format]
        const cmd = `sh -c ${shSingleQuote(LINUX_CAMERA)} reflex-camera ${format}`
        const flags = ['-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-o', 'ServerAliveInterval=10', '-o', 'ServerAliveCountMax=2']
        if (!parseInstaboxTarget(target)) return ['/usr/bin/ssh', ...flags, target, cmd]
        const spec = buildRemoteSshSpec(this.cfg.home, target, flags, cmd)
        if (!spec) throw new Error('Instabox unavailable')
        return [spec.bin, ...spec.args]
      }, (ready, error) => {
        clientWs.sendText(JSON.stringify({type: 'status', ready, sinkConnected: ready, error}))
        if (error) clientWs.close(1011)
      }, () => clientWs.close(1000, 'Camera session ended'))
      entry.camera?.close()
      bridge.linuxCamera = camera
      entry.camera = camera
      return bridge
    }

    const WsCtor = WebSocket as unknown as new (url: string, opts: {headers: Record<string, string>}) => WebSocket
    const upstream = new WsCtor(`ws://127.0.0.1:${started.port}${started.prefix}/cam`, {
      headers: {
        Authorization: `Bearer ${started.secret}`,
        Host: `127.0.0.1:${started.port}`,
      },
    })
    upstream.binaryType = 'arraybuffer'
    bridge.upstream = upstream

    upstream.addEventListener('open', () => {
      if (bridge.closed) {
        try {
          upstream.close()
        } catch {}
        return
      }
      const pending = bridge.queued
      bridge.queued = []
      for (const msg of pending) {
        try {
          upstream.send(msg)
        } catch {}
      }
    })

    upstream.addEventListener('message', (ev) => {
      if (bridge.closed) return
      try {
        if (typeof ev.data === 'string') clientWs.sendText(ev.data)
        else if (ev.data instanceof ArrayBuffer) clientWs.sendBinary(new Uint8Array(ev.data))
        else if (ArrayBuffer.isView(ev.data)) clientWs.sendBinary(new Uint8Array(ev.data.buffer, ev.data.byteOffset, ev.data.byteLength))
      } catch {
        this.closeWebSocket(bridge)
      }
    })

    upstream.addEventListener('close', (ev) => {
      if (!bridge.closed) {
        this.closeWebSocket(bridge)
        try {
          clientWs.close(ev.code >= 1000 && ev.code < 5000 ? ev.code : 1000, ev.reason || '')
        } catch {}
      }
    })

    upstream.addEventListener('error', () => {
      if (!bridge.closed) {
        this.closeWebSocket(bridge)
        try {
          clientWs.close(1011, 'upstream error')
        } catch {}
      }
    })

    return bridge
  }

  async stats(rawMachine: string): Promise<Record<string, unknown>> {
    const up = this.getRunningUpstream(rawMachine)
    if (!up) return {ok: false, error: 'not running'}
    try {
      const targetUrl = up.prefix
        ? `http://127.0.0.1:${up.port}/api/desktops/stats?machine=${LOCAL_DESKTOP_ID}`
        : `http://127.0.0.1:${up.port}/stats`
      const res = await fetch(targetUrl, {
        headers: {Authorization: `Bearer ${up.secret}`, Host: `127.0.0.1:${up.port}`},
        signal: AbortSignal.timeout(2000),
      })
      if (!res.ok) return {ok: false, error: `HTTP ${res.status}`}
      const data = (await res.json()) as Record<string, unknown>
      if (up.prefix) return data
      return {ok: true, stats: data, mic: this.entries.get(up.machineId)?.activeMic?.stats()}
    } catch (err) {
      return {ok: false, error: String((err as Error)?.message ?? err)}
    }
  }

  async openPermissions(rawMachine: string, pane: 'screen' | 'accessibility'): Promise<{ok: boolean; message: string}> {
    const id = normalizeMachineId(rawMachine)
    if (!id) return {ok: false, message: 'Invalid machine'}
    const prefUrl =
      pane === 'accessibility'
        ? 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility'
        : 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture'
    if (id === LOCAL_DESKTOP_ID) {
      const r = await Host.run('/usr/bin/open', [prefUrl], '', 4096, 5000)
      return {ok: r.ok && r.v.status === 0, message: r.ok && r.v.status === 0 ? 'Opened System Settings on this Mac.' : 'Could not open System Settings.'}
    }
    const machines = await this.discoverMachines()
    const m = machines.find((x) => x.id === id)
    if (!m || !m.target) return {ok: false, message: `Unknown machine: ${id}`}
    const r = await Host.run(
      '/usr/bin/ssh',
      ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', m.target, '--', `open ${shSingleQuote(prefUrl)}`],
      '',
      4096,
      12_000,
    )
    return {ok: r.ok && r.v.status === 0, message: r.ok && r.v.status === 0 ? `Opened System Settings on ${m.name}.` : `Could not reach ${m.name} over SSH.`}
  }
}

function escHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]!))
}

function errorHtml(machineId: string, code: DesktopErrorCode, message: string): string {
  const title =
    code === 'not_installed'
      ? `Install voxl on ${machineId}`
      : code === 'screen_recording_denied'
        ? 'Screen Recording Permission Needed'
        : code === 'display_asleep'
          ? 'Display Asleep'
          : 'Desktop Stream Unavailable'
  const cmd = code === 'not_installed' ? '<pre>brew install x264 opus pkgconf esbuild\ncargo install voxl-server</pre>' : ''
  const isPerm = code === 'screen_recording_denied'
  const actionsHtml = isPerm
    ? `<div class="stack">
      <button class="btn primary" id="openPermBtn">Open Screen Recording Settings</button>
      <div class="row">
        <button class="btn ghost" onclick="location.reload()">Retry</button>
        <a class="btn ghost" id="backBtn" href="/#desktops">Back to Reflex</a>
      </div>
    </div>`
    : `<div class="row">
      <button class="btn primary" onclick="location.reload()">Retry</button>
      <a class="btn ghost" id="backBtn" href="/#desktops">Back to Reflex</a>
    </div>`
  const scriptHtml = `<script>
  const nativeHost = Boolean(window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.reflexNative);
  const backBtn = document.getElementById('backBtn');
  if (nativeHost && backBtn) {
    backBtn.textContent = 'Close';
    backBtn.addEventListener('click', (e) => {
      e.preventDefault();
      window.webkit.messageHandlers.reflexNative.postMessage({action: 'close'});
    });
  }
  ${
    isPerm
      ? `document.getElementById('openPermBtn')?.addEventListener('click', async (e) => {
    const b = e.currentTarget;
    b.disabled = true;
    b.textContent = 'Opening System Settings…';
    try {
      const r = await fetch('/api/desktops/permissions', {
        method: 'POST',
        headers: {'content-type': 'application/json'},
        credentials: 'same-origin',
        body: JSON.stringify({machine: ${JSON.stringify(machineId)}, pane: 'screen'}),
      });
      const j = await r.json();
      b.textContent = j.ok ? 'Opened on Mac — toggle Reflex on, then Retry' : (j.message || 'Could not open System Settings');
    } catch {
      b.textContent = 'Could not open System Settings';
    } finally {
      setTimeout(() => { b.disabled = false; b.textContent = 'Open Screen Recording Settings'; }, 3500);
    }
  });`
      : ''
  }
</script>`
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escHtml(title)} — Reflex</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100dvh; display: grid; place-items: center; padding: 24px; background: #0c0c0d; color: #ededef; font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif; font-size: 14px; line-height: 1.5; -webkit-font-smoothing: antialiased; }
  .card { max-width: 440px; width: 100%; background: #171719; border: 1px solid rgba(255,255,255,.09); border-radius: 18px; padding: 24px; }
  h1 { margin: 0 0 8px; font-size: 18px; font-weight: 600; letter-spacing: -.015em; }
  p { margin: 0 0 18px; color: rgba(237,237,239,.68); font-size: 13.5px; line-height: 1.5; }
  pre { margin: 0 0 18px; padding: 12px 14px; border-radius: 10px; background: #0c0c0d; border: 1px solid rgba(255,255,255,.08); font-family: ui-monospace, "SF Mono", Menlo, monospace; font-size: 12px; line-height: 1.5; overflow-x: auto; color: #c0caf5; }
  .stack { display: flex; flex-direction: column; gap: 10px; }
  .row { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
  .btn { width: 100%; height: 40px; padding: 0 14px; border-radius: 11px; border: 0; font-family: inherit; font-size: 13.5px; font-weight: 600; line-height: 1; white-space: nowrap; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; text-decoration: none; transition: opacity .12s ease; }
  .btn:hover { opacity: .9; }
  .btn:disabled { opacity: .6; cursor: default; }
  .primary { background: #ededef; color: #0c0c0d; }
  .ghost { background: rgba(255,255,255,.08); color: #ededef; }
</style></head><body>
  <div class="card">
    <h1>${escHtml(title)}</h1>
    <p>${escHtml(message)}</p>
    ${cmd}
    ${actionsHtml}
  </div>
  ${scriptHtml}
</body></html>`
}
