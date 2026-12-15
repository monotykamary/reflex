type Json = null | boolean | number | string | Json[] | {[key: string]: Json}
type Args = Record<string, unknown>
interface CuaWindow {pid: number; window_id: number; title: string; app_name: string}
type Selector = {name?: string; role?: string; text?: string; nth?: number}
type Target = Selector | string | number | [number, number]
interface CuaElement {element_token: string; role: string; label: string; value: string; enabled: boolean}
interface CuaApp {
  getState(options?: Args): Promise<Args>
  query(selector: Selector): Promise<CuaElement[]>
  waitFor(predicate: Args | Args[]): Promise<unknown>
  verify(predicate: Args | Args[]): Promise<unknown>
  click(target: Target): Promise<unknown>
  doubleClick(target: Target): Promise<unknown>
  rightClick(target: Target): Promise<unknown>
  typeText(text: string, target?: Target): Promise<unknown>
  pressKey(key: string, target?: Target): Promise<unknown>
  hotkey(keys: string[], target?: Target): Promise<unknown>
  scroll(target: Target, direction: string, amount?: number): Promise<unknown>
  drag(start: [number, number], end: [number, number]): Promise<unknown>
  setValue(target: Target, value: string): Promise<unknown>
  zoom(region: [number, number, number, number]): Promise<unknown>
}
interface Cua {
  getApp(target: string | {pid: number; windowId?: number}): Promise<CuaApp>
  launch(name: string): Promise<CuaApp>
  listApps(): Promise<Args[]>
  listWindows(options?: {pid?: number}): Promise<CuaWindow[]>
  sleep(ms: number): Promise<void>
  computer: {target: Args}
  call<T = unknown>(tool: string, args: Args): Promise<T>
}
interface HostCua {
  call<T = unknown>(tool: string, args?: Args, machine?: string): Promise<T>
  handoff(machine?: string): Promise<unknown>
  status(machine?: string): Promise<unknown>
}
