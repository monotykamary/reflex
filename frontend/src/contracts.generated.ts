// Generated from daemon/native/src/wire.rs by scripts/contracts.sh. Do not edit.

export interface AgentInfo {
  pane: string
  name: string
  kind: string
  status: string
  cwd: string
  title: string
  seq: number
  session: string
  parent?: string | null
  profile?: string | null
  blockKind?: string | null
  createdAtMs?: number | null
  deferAt?: number | null
  deferPaused?: boolean | null
}

export interface StoppedInfo {
  pane: string
  name: string
  kind: string
  cwd: string
  title: string
  session: string
  why: string
  at: string
  profile?: string | null
}

export interface StoppedResponse {
  ok: boolean
  stopped: Array<StoppedInfo>
}

export interface ActionInfo {
  type: string
  pane?: string | null
  cwd?: string | null
  kind?: string | null
  text?: string | null
  key?: string | null
  session?: string | null
  mode?: string | null
}

export interface OptionInfo {
  key: string
  label: string
  action: ActionInfo
}

export interface ItemInfo {
  id: number
  kind: string
  pane: string
  agent: string
  title: string
  body: string
  options: Array<OptionInfo>
  at: number
  approvalNonce?: string | null
  approveKey?: string | null
  denyKey?: string | null
  expiresAtMs?: number | null
}

export interface PendingInfo {
  id: number
  label: string
  action: ActionInfo
  due: number
  left: number
  item: number
}

export interface ReceiptInfo {
  id: number
  label: string
  ok: boolean
  detail: string
  at: number
}

export interface FeedSummaryInfo {
  rev: number
  open: number
  urgent: number
}

export interface FeedMediaInfo {
  path: string
  displayPath: string
  kind: string
  machine: string
  mime: string
}

export interface FeedOptionInfo {
  key: string
  label: string
  detail?: string | null
}

export interface FeedReplyInfo {
  id: string
  at: number
  author: string
  authorLabel: string
  body: string
  choiceKey?: string | null
  images?: Array<string> | null
  mediaPath?: string | null
  mediaDisplayPath?: string | null
  mediaIndex?: number | null
  mediaCount?: number | null
  mediaTimeMs?: number | null
  via: string
}

export interface FeedPostInfo {
  id: string
  seq: number
  at: number
  updatedAt: number
  source: string
  kind: string
  status: string
  authorPane: string
  authorName: string
  authorKind: string
  authorProfile?: string | null
  authorSession?: string | null
  cwd: string
  project: string
  machine: string
  title: string
  body: string
  media: Array<FeedMediaInfo>
  options: Array<FeedOptionInfo>
  mentions: Array<string>
  tags: Array<string>
  threadId?: string | null
  supersedes?: string | null
  supersededBy?: string | null
  replies: Array<FeedReplyInfo>
  userScore: number
  userUrgency: string
  userReason: string
  read?: boolean | null
  priority?: boolean | null
  needsAnswer?: boolean | null
}

export interface FeedPrefsInfo {
  rules: string
  likedExamples: Array<string>
  dismissedExamples: Array<string>
}

export interface FeedOpenResponse {
  ok: boolean
  pane?: string | null
  resumed?: boolean | null
  error?: string | null
}

export interface FeedReplyResponse {
  post?: FeedPostInfo | null
  ok: boolean
  delivered?: boolean | null
  queued?: boolean | null
  resumed?: boolean | null
  pane?: string | null
  error?: string | null
}

export interface FeedSnapshotResponse {
  ok: boolean
  rev: number
  open: number
  urgent: number
  projects: Array<string>
  prefs?: FeedPrefsInfo | null
  posts: Array<FeedPostInfo>
  overflow?: Array<string> | null
}

export interface StateInfo {
  now: number
  undo: number
  herdr: boolean
  folders: number
  agents: Array<AgentInfo>
  inbox: Array<ItemInfo>
  pending: Array<PendingInfo>
  receipts: Array<ReceiptInfo>
  feed?: FeedSummaryInfo | null
  version?: number | null
}

export interface RouteInfo {
  decision: string
  label?: string | null
  why?: string | null
  title?: string | null
  error?: string | null
  options?: Array<OptionInfo> | null
  action?: ActionInfo | null
}

export interface PostedInfo {
  ok?: boolean | null
  item?: number | null
}

export interface RankedInfo {
  bp: number
  label: string
  action: ActionInfo
}

export interface CandidatesResponse {
  ok: boolean
  ms?: number | null
  threshold?: number | null
  harness?: string | null
  decision?: RouteInfo | null
  ranked?: Array<RankedInfo> | null
  error?: string | null
}

export interface RouteResponse {
  ok: boolean
  route?: RouteInfo | null
  dispatch?: PendingInfo | null
  posted?: PostedInfo | null
  error?: string | null
}

export interface PaneResponse {
  ok: boolean
  text?: string | null
  error?: string | null
}

export interface FolderInfo {
  path: string
  short: string
  name: string
  desc: string
  branch: string
  ageHours: number
}

export interface FoldersResponse {
  ok: boolean
  folders?: Array<FolderInfo> | null
}

export interface GateEventInfo {
  id?: string | null
  at: number
  pane: string
  session?: string | null
  cwd?: string | null
  harness: string
  profile?: string | null
  source: string
  verdict: string
  rawVerdict: string
  command: string
  reason: string
  steer?: string | null
  shadow: boolean
  away?: boolean | null
  jevMs?: number | null
}

export interface GateLogCounts {
  total: number
  activeSession: number
  approve: number
  defer: number
  reject_hard: number
  ask: number
}

export interface GateStatusInfo {
  ok: boolean
  mode: string
  away: string
  isAway: boolean
  idleSec: number
  awayIdleSec: number
  undoMs: number
  shadow: boolean
  autoDefer?: string | null
  autoDeferSec?: number | null
  autoDeferAwaySec?: number | null
  sock: string
  logPath?: string | null
  providerError?: string | null
  counts?: GateLogCounts | null
  recent: Array<GateEventInfo>
}

export interface GateHookStatus {
  agy: boolean
  claude: boolean
  pi: boolean
  opencode: boolean
  amp?: boolean | null
  codex: string
}

export interface ComputerUse {
  id: string
  controller: string
  existingProfile: boolean
  observe: boolean
  state: string
  tool: string
  busy: boolean
}

export interface DesktopInfo {
  cua?: ComputerUse | null
  id: string
  name: string
  local: boolean
  online: boolean
  host?: string | null
  os?: string | null
  model?: string | null
  phase: string
  viewers: number
  readOnly?: boolean | null
  relayAvailable?: boolean | null
  voxlInstalled?: boolean | null
  voxlVersion?: string | null
  errorCode?: string | null
  error?: string | null
  accessibilityWarning?: boolean | null
  micDevice?: string | null
  micMissingLoopback?: boolean | null
  url?: string | null
  directUrl?: string | null
}

export interface DesktopsListResponse {
  ok: boolean
  desktops?: Array<DesktopInfo> | null
}

export interface DesktopLaunchResponse {
  ok: boolean
  mode?: string | null
  machine?: string | null
  baseUrl?: string | null
  cleanUrl?: string | null
  url?: string | null
  error?: string | null
}

export interface AuthGrantResponse {
  ok: boolean
  grant?: string | null
  baseUrl?: string | null
  url?: string | null
}
