import {useContext} from 'react'
import {Platform, Pressable, StyleSheet, Text, useWindowDimensions, View} from 'react-native'
import {themeSwatch} from '../../frontend/src/terminalThemes'
import type {Setting} from './contract'
import {dark, Palette} from './ui'

export function ThemePicker({row, change}: {row: Setting; change: (value: string) => void}) {
  const c = useContext(Palette)
  const {width, fontScale} = useWindowDimensions()
  const columns = width < 340 || fontScale > 1.35 ? 1 : 2
  const options = row.options ?? []
  const rows = []
  for (let i = 0; i < options.length; i += columns) {
    const pair = options.slice(i, i + columns)
    rows.push(
      <View key={pair[0].key} style={styles.line}>
        {pair.map(({key, label}) => {
          const [backgroundColor, color] = themeSwatch(key, c === dark) ?? [c.card, c.ink]
          const selected = key === row.value
          return (
            <Pressable
              key={key}
              accessibilityRole="button"
              accessibilityLabel={label}
              accessibilityState={{selected, disabled: row.disabled}}
              disabled={row.disabled}
              onPress={() => change(key)}
              style={({pressed}) => [
                styles.option,
                {backgroundColor: c.raised, borderColor: selected ? c.blue : 'transparent', opacity: pressed ? 0.6 : 1},
              ]}
            >
              <View style={[styles.swatch, {backgroundColor, borderColor: c.line}]}>
                <Text maxFontSizeMultiplier={1.35} style={[styles.sample, {color}]}>
                  Aa
                </Text>
              </View>
              <Text style={[styles.label, {color: c.ink}]}>{label}</Text>
            </Pressable>
          )
        })}
        {pair.length < columns && <View style={[styles.option, {borderColor: 'transparent'}]} />}
      </View>,
    )
  }
  return <View style={{gap: 8}}>{rows}</View>
}

const styles = StyleSheet.create({
  line: {flexDirection: 'row', gap: 8},
  option: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 10,
    paddingVertical: 9,
    borderRadius: 12,
    borderWidth: 1.5,
  },
  swatch: {
    width: 26,
    height: 26,
    borderRadius: 7,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sample: {fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace', fontWeight: '700', fontSize: 11},
  label: {flexShrink: 1, fontSize: 13, fontWeight: '500'},
})
