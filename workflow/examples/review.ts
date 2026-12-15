import {decide} from 'reflex:policy'

// Dry run. A real workflow must obtain review state from a trusted source.
export default async function review(cua: Cua) {
  const windows = await cua.listWindows()
  return {windows: windows.length, ...decide({reviewed: false, attempts: 0})}
}
