// These scripts run in separate browser realms (the PWA, voxl iframe and its worklet).
interface Battery extends EventTarget {
  level: number
  charging: boolean
}
interface Navigator {
  getBattery?(): Promise<Battery>
  virtualKeyboard?: {show(): void}
  keyboard?: {lock(keys?: string[]): Promise<void>; unlock(): void}
}
interface HTMLVideoElement {
  webkitExitFullscreen?(): void
}
interface Document {
  webkitFullscreenElement?: Element
}
type NativeSurfaceEvent = {event: 'haptic' | 'terminalFocus'} | {pane: string} | {
  surface: 'feed' | 'desktops' | 'new' | 'palette'
  event: 'ready' | 'state' | 'exit' | 'created'
  streaming: boolean
  terminal: boolean
  pane?: string
  desktop?: string
  machine?: string
  locked?: boolean | null
  type?: 'unlock-request'
}
interface Window {
  reflexPageVisible?: boolean
  reflexSetPageVisible?: (visible: boolean) => void
  reflexHardwareKeyboard?: boolean
  reflexDeferPaletteFocus?: boolean
  reflexOpenPalette?: () => boolean
  reflexTerminalFocusAllowed?: boolean
  reflexFocusHardwareTerminal?: (reclaim?: boolean) => boolean
  reflexSetHardwareKeyboard?: (connected: boolean) => void
  reflexHostBack?: () => void
  reflexStreamBack?: () => boolean
  Terminal: typeof import('@xterm/xterm').Terminal
  FitAddon: {FitAddon: new () => import('@xterm/addon-fit').FitAddon}
  Unicode11Addon: {Unicode11Addon: new () => import('@xterm/addon-unicode11').Unicode11Addon}
  WebglAddon: {WebglAddon: new () => import('@xterm/addon-webgl').WebglAddon}
  ReflexTerminalController: new (options: TerminalOptions) => TerminalController
  ReflexTerminal?: Window['ReflexTerminalController'] | {postMessage(data: string): void}
  ReflexOptimisticEcho: {
    OptimisticEcho: new (options: EchoOptions) => EchoController
    findTuiEditorRange(screen: EchoScreen): {top: number; bottom: number} | null
    findTypingAnchor(screen: EchoScreen): unknown
    isSingleCellPrintable(ch: string): boolean
    constants: Record<string, number>
  }
  reflexTerminalInput?: (text: string) => boolean
  reflexStreamStats?: () => unknown
  __reflexVoxlOverlay?: boolean
  __reflexShowStats?: boolean
  __reflexNativeFullscreen?: (enabled: boolean, captured: boolean) => void
  __reflexNativeCanCapture?: (x: number, y: number) => boolean
  __reflexNativeCapture?: (state: 'captured' | 'released' | 'unavailable') => void
  __reflexNativeKey?: (
    type: string,
    key: string,
    code: string,
    mods: Partial<Record<'ctrl' | 'meta' | 'shift' | 'alt' | 'repeat', boolean>>,
  ) => void
  __reflexNativePosture?: (detail: Record<string, unknown>) => void
  __reflexLastNativePosture?: Record<string, unknown>
  __reflexOpenDesktop?: (machineId: string) => {ok: boolean; queued?: boolean; error?: string}
  webkit?: {messageHandlers: {
    reflexNative?: {postMessage(data: unknown): void}
    reflexTerminal?: {postMessage(data: NativeSurfaceEvent): void}
  }}
  voxlStats?: {fps: number; kbps: number; decodeMs: number; pipeMs: number; codec: string; queue: number}
  viewport?: {segments?: DOMRect[]}
  ReflexKeyboard?: {
    create(container: HTMLElement, opts?: Record<string, unknown>): {
      setScale(scale: string): void
      setVariant(variant: string): void
      setLayer(layer: string): void
      setFrontmostApp(appIdOrBundle: string | null, focusGen?: number): void
      setContext(ctx: {bundleId?: string | null; focusGen?: number; targetLabel?: string; title?: string}): void
      setMacMicActive(active: boolean): void
      setLocked(locked: boolean): void
      setExternalToolbar(enabled: boolean): void
      setMiniPad(enabled: boolean): void
      getMiniPadElement(): HTMLElement | null
      toggleCommandGrid(): boolean
      setCommandGridOpen(open: boolean): void
      isCommandGridOpen(): boolean
      setTargetLabel(label: string): void
      setLiveMirror(enabled: boolean): void
      setDictationLanguage(codeOrShort: string): string
      cycleDictationLanguage(): string
      startDictation(initialText?: string): void
      setDictationTranscript(text: string): void
      commitDictation(sendReturn: boolean): string
      cancelDictation(): void
      openShortcutBuilder(): void
      closeShortcutBuilder(): void
      getState(): Record<string, unknown>
      resetModifiers(): void
      releaseAllModifiers(): void
      destroy(): void
    }
  }
  __reflexOverlayApi?: Record<string, unknown>
}
declare class AudioWorkletProcessor {
  readonly port: MessagePort
}
declare function registerProcessor(name: string, processor: typeof AudioWorkletProcessor): void
declare const sampleRate: number
declare class MediaStreamTrackProcessor {
  constructor(options: {track: MediaStreamTrack})
  readable: ReadableStream<VideoFrame>
}

type TerminalFrame = {
  owner: string
  mode: string
  ptyCols: number
  ptyRows: number
  gen: number
  macOpen: boolean
  scaleObserver: boolean
}
interface TerminalOptions {
  stageEl: HTMLElement
  mountEl: HTMLElement
  touchEl: HTMLElement
  onStateChange?(state: TerminalFrame): void
  onConnectionChange?(live: boolean, label: string): void
  onToast?(message: string, opts?: {bad?: boolean}): void
  onFontSizeChange?(size: number): void
  onScrollStateChange?(up: boolean): void
  onRequestKeyboard?(): void
  getStreamMode?(): string
  getToken?(): string
  getThemeTuple(): string[]
  fontSize?: number
  lineHeight?: number
  scaleObserver?: boolean
  optimisticEcho?: boolean
  isRemoteHost?: boolean
}
interface TerminalController {
  open(pane: string): void
  close(): void
  streamStats(): unknown
  sendInput(data: string): void
  setTheme(theme: string[]): void
  setFontSize(size: number): void
  setScaleObserver(enabled: boolean): void
  setOptimisticEcho(enabled: boolean): void
  copyVisibleText(): string
  scrollToBottom(): void
  refit(): void
  takeSize(): void
  releaseSize(): void
}

interface EchoScreen {
  rows: number
  cols: number
  cursorX: number
  cursorY: number
  themeBgHex: string
  isScrolledUp: boolean
  cursorHidden: boolean
  isAlternate: boolean
  getCell(
    row: number,
    col: number,
  ): {ch: string; isInverse: boolean; isMuted: boolean; isDim: boolean; bgHex: string | null}
  getRowText(row: number): string
}
interface EchoOptions {
  readScreen?(): EchoScreen | null
  onRender?(state: {row: number; col: number; text: string; clearCols: number; bgHex: string | null} | null, matchedRow?: number): void
  enabled?: boolean
  isRemote?: boolean
  now?(): number
  setTimer?(callback: () => void, ms: number): number
  clearTimer?(id: number): void
}
interface EchoController {
  readonly anchor?: {wasFakeCursor: boolean} | null
  reset(): void
  configure(options: EchoOptions): void
  needsReconcile(): boolean
  onOutputApplied(): void
  onInput(data: string): void
  dispose(): void
}
interface HTMLVideoElement {
  webkitDisplayingFullscreen?: boolean
}
interface HTMLMediaElement {
  _userPaused?: boolean
}
interface VisualViewport {
  segments?: DOMRect[]
}
