import {useContext} from 'react'
import {ActivityIndicator, Image, Pressable, ScrollView, StyleSheet, Text, View} from 'react-native'
import {desktopIcon, reflexIcon} from './logos'
import type {Snapshot, Tab} from './contract'
import {Palette, s, useSend} from './ui'

declare const require: (path: string) => number
const tabs: {id: Tab; title: string; icon: number}[] = [
  {id: 'agents', title: 'Agents', icon: require('./icons/agents.png')},
  {id: 'feed', title: 'Feed', icon: require('./icons/feed.png')},
  {id: 'desktops', title: 'Desktops', icon: desktopIcon},
  {id: 'profiles', title: 'Profiles', icon: require('./icons/profiles.png')},
  {id: 'settings', title: 'Settings', icon: require('./icons/settings.png')},
]

export function Navigation({data}: {data: Snapshot}) {
  const send = useSend()
  const c = useContext(Palette)
  const vertical = !!data.vertical
  // The host also removes the navigation view from layout while Feed owns the screen.
  if (data.active === 'feed') return null
  return (
    <View
      style={[
        styles.bar,
        {backgroundColor: c.card, borderColor: c.line},
        vertical ? styles.rail : styles.bottom,
        data.floating && styles.floating,
      ]}
    >
      {tabs.map(({id, title, icon}) => {
        const selected = data.active === id
        const count = (id === 'agents' ? data.questions : id === 'feed' ? data.feed : 0) ?? 0
        const color = selected ? c.blue : c.dim
        return (
          <Pressable
            key={id}
            accessibilityRole="button"
            accessibilityLabel={title}
            accessibilityValue={count ? {text: String(count)} : undefined}
            accessibilityState={{selected}}
            testID={'tab-' + id}
            onPress={() => send({type: 'tab', id})}
            style={({pressed}) => [
              styles.tab,
              vertical ? styles.verticalTab : styles.bottomTab,
              {backgroundColor: selected && !data.floating ? c.blue + '1f' : pressed ? c.raised : 'transparent'},
            ]}
          >
            <Image source={icon} style={{width: 21, height: 21, tintColor: color}} />
            {!vertical && (
              <Text
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.8}
                style={{fontWeight: '600', fontSize: 11, color, paddingHorizontal: data.floating ? 6 : 0}}
              >
                {title}
              </Text>
            )}
            {count > 0 && (
              <View style={[styles.badge, {backgroundColor: data.dark ? '#ffb021' : '#ffb443'}]}>
                <Text maxFontSizeMultiplier={1.25} style={styles.count}>
                  {count > 99 ? '99+' : count}
                </Text>
              </View>
            )}
            {id === 'desktops' && data.streaming && <View style={[styles.live, {backgroundColor: c.done}]} />}
          </Pressable>
        )
      })}
    </View>
  )
}

const actions = {
  scan: 'Scan QR code',
  image: 'Open QR image',
  paste: 'Paste pairing link',
  manual: 'Enter address manually',
  demo: 'Try offline demo',
  classic: 'Open Classic Web App',
  cancel: 'Cancel',
}

export function Pairing({data}: {data: Snapshot}) {
  const send = useSend()
  const c = useContext(Palette)
  return (
    <ScrollView contentContainerStyle={styles.center}>
      <View style={styles.pair}>
        <Image source={reflexIcon} style={styles.brand} />
        <Text accessibilityRole="header" style={[s.heading, {color: c.ink, textAlign: 'center'}]}>
          Pair your Mac
        </Text>
        <Text style={[styles.copy, {color: c.dim}]}>
          On your Mac, open Desktops in Reflex and choose Connect Phone. Scan the QR code to pair this device.
        </Text>
        {!!data.error && (
          <Text accessibilityRole="alert" style={[s.detail, {color: c.danger}]}>
            {data.error}
          </Text>
        )}
        {data.loading && <ActivityIndicator accessibilityLabel="Pairing" color={c.blue} />}
        {(data.pairingActions ?? ['scan', 'image', 'paste']).map((id) => {
          const primary = id === 'scan'
          const disabled = !!data.loading && id !== 'cancel'
          return (
            <Pressable
              key={id}
              accessibilityRole="button"
              accessibilityLabel={actions[id]}
              disabled={disabled}
              accessibilityState={{disabled}}
              onPress={() => send({type: 'pairing', id})}
              style={({pressed}) => [
                styles.action,
                {
                  backgroundColor: primary ? c.ink : id === 'cancel' ? 'transparent' : c.card,
                  opacity: pressed || disabled ? 0.55 : 1,
                },
              ]}
            >
              <Text style={[s.title, {color: primary ? c.bg : id === 'cancel' ? c.dim : c.ink}]}>
                {actions[id]}
              </Text>
            </Pressable>
          )
        })}
      </View>
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  bar: {flex: 1, alignItems: 'center', justifyContent: 'center', gap: 4},
  bottom: {
    flexDirection: 'row',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  rail: {paddingHorizontal: 6, borderLeftWidth: StyleSheet.hairlineWidth},
  // SwiftUI draws the sliding selection under these five equal-width buttons.
  floating: {backgroundColor: 'transparent', borderTopWidth: 0, paddingHorizontal: 6, gap: 0},
  tab: {alignItems: 'center', justifyContent: 'center', gap: 3, borderRadius: 14},
  bottomTab: {flex: 1, height: '100%'},
  verticalTab: {width: '100%', height: 48},
  badge: {
    position: 'absolute',
    top: 1,
    left: '55%',
    paddingHorizontal: 4,
    minWidth: 16,
    height: 16,
    borderRadius: 9,
    justifyContent: 'center',
  },
  count: {color: '#111', fontSize: 10, fontWeight: '700', textAlign: 'center'},
  live: {position: 'absolute', top: 4, left: '62%', width: 7, height: 7, borderRadius: 4},
  center: {
    flexGrow: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 22,
    paddingVertical: 26,
  },
  pair: {gap: 10, width: '100%', maxWidth: 390},
  brand: {width: 74, height: 74, borderRadius: 18, alignSelf: 'center', marginBottom: 12},
  copy: {textAlign: 'center', fontSize: 15, lineHeight: 22, marginBottom: 14},
  action: {minHeight: 50, padding: 12, borderRadius: 16, alignItems: 'center', justifyContent: 'center'},
})
