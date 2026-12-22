import {useLayoutEffect, useRef} from 'react'
import {create, type KeyDeckController, type Options, type Scale} from './keyboard/controller'
import {viewStore} from './store'

type Keyboard = {options: Options; scale: Scale}
export const keyboard = viewStore<Keyboard | null>(null)

function KeySurface({options, scale}: Keyboard) {
  const host = useRef<HTMLDivElement>(null)
  const controller = useRef<KeyDeckController | null>(null)
  useLayoutEffect(() => {
    const element = host.current
    if (!element) return
    const instance = create(element, options)
    controller.current = instance
    return () => {
      instance.destroy()
      controller.current = null
    }
  }, [options])
  useLayoutEffect(() => {
    controller.current?.setScale(scale)
  }, [scale, options])
  return <div ref={host} />
}

export function CodeKeys() {
  const current = keyboard.useSnapshot()
  return current ? <KeySurface {...current} /> : null
}
