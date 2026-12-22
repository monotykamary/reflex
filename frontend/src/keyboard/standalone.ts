// Standalone API for film/link, voxl remote desktop overlay, and the daemon's isolated keyboard harness.
import {create} from './controller'
import {
  LAYOUT,
  COMPACT_PORTRAIT_LAYOUT,
  COMPACT_SYMBOL_LAYOUT,
  CLAMSHELL_FULL_LAYOUT,
  APP_SHORTCUT_PRESETS,
  buildCharOutput,
  buildSpecialOutput,
  buildHardwareKeyForChar,
  buildHardwareKeyForSpecial,
  computeSlideTarget,
} from './layout'
import {rectSignedDistance, createTapZoneModel, resolveKeyHit} from './prediction'

const api = {
  create,
  LAYOUT,
  COMPACT_PORTRAIT_LAYOUT,
  COMPACT_SYMBOL_LAYOUT,
  CLAMSHELL_FULL_LAYOUT,
  APP_SHORTCUT_PRESETS,
  buildCharOutput,
  buildSpecialOutput,
  buildHardwareKeyForChar,
  buildHardwareKeyForSpecial,
  computeSlideTarget,
  rectSignedDistance,
  createTapZoneModel,
  resolveKeyHit,
}

;(window as Window & typeof globalThis & {ReflexKeyboard: typeof api}).ReflexKeyboard = api
