// Terminal background, foreground and ANSI palette shared with mobile Settings.
export const THEMES: Record<string, [string, string, string]> = {
  'Tokyo Night': [
    '#1a1b26',
    '#c0caf5',
    '#15161e #f7768e #9ece6a #e0af68 #7aa2f7 #bb9af7 #7dcfff #a9b1d6 #414868 #f7768e #9ece6a #e0af68 #7aa2f7 #bb9af7 #7dcfff #c0caf5',
  ],
  'Tokyo Night Storm': [
    '#24283b',
    '#c0caf5',
    '#1d202f #f7768e #9ece6a #e0af68 #7aa2f7 #bb9af7 #7dcfff #a9b1d6 #414868 #f7768e #9ece6a #e0af68 #7aa2f7 #bb9af7 #7dcfff #c0caf5',
  ],
  'Tokyo Night Day': [
    '#e1e2e7',
    '#3760bf',
    '#e9e9ed #f52a65 #587539 #8c6c3e #2e7de9 #9854f1 #007197 #6172b0 #a1a6c5 #f52a65 #587539 #8c6c3e #2e7de9 #9854f1 #007197 #3760bf',
  ],
  'Catppuccin Mocha': [
    '#1e1e2e',
    '#cdd6f4',
    '#45475a #f38ba8 #a6e3a1 #f9e2af #89b4fa #f5c2e7 #94e2d5 #bac2de #585b70 #f38ba8 #a6e3a1 #f9e2af #89b4fa #f5c2e7 #94e2d5 #a6adc8',
  ],
  'Catppuccin Latte': [
    '#eff1f5',
    '#4c4f69',
    '#5c5f77 #d20f39 #40a02b #df8e1d #1e66f5 #ea76cb #179299 #acb0be #6c6f85 #d20f39 #40a02b #df8e1d #1e66f5 #ea76cb #179299 #bcc0cc',
  ],
  Dracula: [
    '#282a36',
    '#f8f8f2',
    '#21222c #ff5555 #50fa7b #f1fa8c #bd93f9 #ff79c6 #8be9fd #f8f8f2 #6272a4 #ff6e6e #69ff94 #ffffa5 #d6acff #ff92df #a4ffff #ffffff',
  ],
  'Gruvbox Dark': [
    '#1d2021',
    '#ebdbb2',
    '#282828 #cc241d #98971a #d79921 #458588 #b16286 #689d6a #a89984 #928374 #fb4934 #b8bb26 #fabd2f #83a598 #d3869b #8ec07c #ebdbb2',
  ],
  'GitHub Light': [
    '#ffffff',
    '#1f2328',
    '#24292f #cf222e #116329 #4d2d00 #0969da #8250df #1b7c83 #6e7781 #57606a #a40e26 #1a7f37 #633c01 #218bff #a475f9 #3192aa #8c959f',
  ],
}

export function themeSwatch(name: string, dark: boolean): [string, string] | undefined {
  const key = name === 'Auto' ? (dark ? 'Tokyo Night' : 'Tokyo Night Day') : name
  if (!Object.hasOwn(THEMES, key)) return
  const [bg, , ansi] = THEMES[key]
  return [bg, ansi.split(' ')[4]]
}
