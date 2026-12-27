declare const require: (path: string) => number
export const desktopIcon = require('./icons/desktops.png')
export const reflexIcon = require('./icons/reflex.png')
export const logos = new Map<string, number>([
  ['agy', require('../../web/logos/agy.png')],
  ['amp', require('../../web/logos/amp.png')],
  ['claude', require('../../web/logos/claude.png')],
  ['codex', require('../../web/logos/codex.png')],
  ['gemini', require('../../web/logos/gemini.png')],
  ['openai', require('../../web/logos/openai.png')],
  ['opencode', require('../../web/logos/opencode.png')],
  ['openrouter', require('../../web/logos/openrouter.png')],
  ['pi', require('../../web/logos/pi.png')],
  ['subq', require('../../web/logos/subq.png')],
  ['typesafe', require('../../web/logos/typesafe.png')],
  ['vercel', require('../../web/logos/vercel.png')],
])
