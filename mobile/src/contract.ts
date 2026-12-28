export type Agent = {
  pane: string
  parent?: string | null
  seq: number
  createdAtMs?: number
  title: string
  label: string
  harness: string
  profile?: string
  status: string
  machine: string
}
export type Item = {
  id: string
  title: string
  detail?: string
  pane?: string
  options?: {key: string; label: string}[]
  dismissible?: boolean
}
export type Setting = {
  id: string
  title: string
  detail?: string
  disabled?: boolean
  value?: string
  options?: {key: string; label: string}[]
  kind: 'toggle' | 'select' | 'stepper' | 'button' | 'info'
}
export type Tab = 'agents' | 'feed' | 'desktops' | 'profiles' | 'settings'
export type Composer = {
  text: string
  machine?: string
  machines?: string[]
  images?: {id: string; thumbnail?: string}[]
  candidates?: {id: string; title: string; detail?: string}[]
  sending?: boolean
  error?: string
}
export type Snapshot = {
  dark: boolean
  screen: 'agents' | 'settings' | 'profiles' | 'navigation' | 'pairing'
  active?: Tab
  vertical?: boolean
  floating?: boolean
  menuInset?: number
  hideSearch?: boolean
  questions?: number
  feed?: number
  streaming?: boolean
  composer?: Composer
  pairingActions?: ('scan' | 'image' | 'paste' | 'manual' | 'demo' | 'classic' | 'cancel')[]
  connected: boolean
  loading?: boolean
  error?: string
  agents?: Agent[]
  prompts?: Item[]
  updates?: Item[]
  stopped?: Item[]
  receipts?: Item[]
  sections?: {title: string; rows: Setting[]}[]
  profiles?: import('../../frontend/src/profileModel').Profile[]
  canLaunchProfile?: boolean
}
export type Action =
  | {type: 'tab'; id: Tab}
  | {type: 'pairing'; id: 'scan' | 'image' | 'paste' | 'manual' | 'demo' | 'classic' | 'cancel'}
  | {type: 'draft'; text: string; prompt: string; target: string; harness: string; profile: string}
  | {type: 'machine' | 'removeImage'; id: string}
  | {type: 'attach'}
  | {type: 'submit'; text: string; machine: string; id: string}
  | {type: 'open' | 'close'; pane: string}
  | {type: 'answer'; id: string; key: string}
  | {type: 'dismiss' | 'resume' | 'launchProfile'; id: string}
  | {type: 'setting'; id: string; value: string}
  | {type: 'refresh' | 'new' | 'clearUpdates'}
