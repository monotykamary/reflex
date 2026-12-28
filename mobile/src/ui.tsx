import {createContext, useContext} from 'react'
import {NativeModules, Pressable, StyleSheet, Text, View} from 'react-native'
import type {Action, Snapshot} from './contract'
export const light = {
  bg: '#f4f4f6',
  card: '#ffffff',
  ink: '#141418',
  dim: '#63636c',
  line: '#10101616',
  raised: '#1010160c',
  blue: '#295ddc',
  blocked: '#a35b00',
  done: '#137847',
  danger: '#c32d38',
}
export const dark = {
  bg: '#0b0b0d',
  card: '#151518',
  ink: '#f0f0f3',
  dim: '#aaaab4',
  line: '#ffffff1a',
  raised: '#ffffff10',
  blue: '#80a6ff',
  blocked: '#ffb021',
  done: '#40d187',
  danger: '#ff808b',
}
export const Palette = createContext(light)
// Navigation and content can be mounted in different React roots at once.
// Scope every dispatch to the host that supplied this snapshot.
export const Surface = createContext<Snapshot['screen'] | null>(null)
export function useSend() {
  const screen = useContext(Surface)
  if (!screen) throw new Error('Missing Reflex surface')
  return (action: Action) => NativeModules.ReflexHost.dispatch(JSON.stringify({...action, screen}))
}

export function Button({
  label,
  onPress,
  selected,
  danger,
  accessibilityLabel,
  disabled,
}: {
  label: string
  onPress: () => void
  selected?: boolean
  danger?: boolean
  accessibilityLabel?: string
  disabled?: boolean
}) {
  const c = useContext(Palette)
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      disabled={disabled}
      accessibilityState={{selected, disabled}}
      onPress={onPress}
      style={({pressed}) => [
        s.button,
        {backgroundColor: selected ? c.ink : c.raised, opacity: pressed || disabled ? 0.5 : 1},
      ]}
    >
      <Text style={[s.label, {color: selected ? c.bg : danger ? c.danger : c.blue}]}>{label}</Text>
    </Pressable>
  )
}

export function Card({children}: React.PropsWithChildren) {
  const c = useContext(Palette)
  return <View style={[s.card, {backgroundColor: c.card, borderColor: c.line}]}>{children}</View>
}

// Scroll behind floating navigation and leave the final row fully tappable.
// A fixed composer already reserves the same space outside the scroll view.
export function scrollContent({menuInset, composer}: Snapshot) {
  return menuInset && !composer ? [s.content, {paddingBottom: menuInset + 16}] : s.content
}

export const s = StyleSheet.create({
  content: {padding: 14, paddingBottom: 36, width: '100%', maxWidth: 760, alignSelf: 'center'},
  heading: {fontWeight: '700', fontSize: 24, letterSpacing: -0.7},
  section: {fontSize: 13, fontWeight: '600', marginTop: 16, marginBottom: 8, marginHorizontal: 4},
  card: {borderRadius: 16, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden'},
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 11,
    minHeight: 60,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  vertical: {flexDirection: 'column', alignItems: 'stretch'},
  wrap: {flexDirection: 'row', gap: 6, flexWrap: 'wrap'},
  button: {
    paddingHorizontal: 12,
    minHeight: 36,
    justifyContent: 'center',
    alignItems: 'center',
    borderRadius: 18,
    maxWidth: '100%',
  },
  title: {fontSize: 15, fontWeight: '600', letterSpacing: -0.2},
  detail: {fontSize: 13, lineHeight: 18},
  label: {fontSize: 13, fontWeight: '600'},
})
