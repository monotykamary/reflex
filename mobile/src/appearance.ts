const tints = new Map([
  ['claude', '#d97857'],
  ['codex', '#6b73fa'],
  ['agy', '#4285f5'],
])

export function profileName(name: string, profile?: string) {
  const [harness, inline] = name.split('[', 2)
  const tag = profile || inline?.replace(/\]$/, '') || ''
  return {harness, suffix: tag ? '[' + tag + ']' : ''}
}

export function profileColors(harness: string, dark: boolean) {
  const tint = tints.get(harness.toLowerCase()) ?? (dark ? '#5c8cff' : '#3b6cf6')
  const ink = dark ? '#f0f0f3' : '#141418'
  // .profile-heading strong span uses color-mix(in srgb, var(--tint) 85%, var(--ink)).
  const text = tint.replace(/[0-9a-f]{2}/gi, (channel: string, index: number) => {
    const mixed = parseInt(channel, 16) * 0.85 + parseInt(ink.slice(index, index + 2), 16) * 0.15
    return Math.round(mixed).toString(16).padStart(2, '0')
  })
  return {tint, text}
}
