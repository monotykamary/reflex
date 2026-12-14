// Standalone API for film/link and the daemon's isolated keyboard harness.
import {create} from './controller'
import {LAYOUT, buildCharOutput, buildSpecialOutput, computeSlideTarget} from './layout'
import {rectSignedDistance, createTapZoneModel, resolveKeyHit} from './prediction'
const api = {
  create,
  LAYOUT,
  buildCharOutput,
  buildSpecialOutput,
  computeSlideTarget,
  rectSignedDistance,
  createTapZoneModel,
  resolveKeyHit,
}
;(window as Window & typeof globalThis & {ReflexKeyboard: typeof api}).ReflexKeyboard = api
