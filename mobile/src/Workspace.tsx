import {useContext, useMemo} from 'react'
import {Alert, Pressable, ScrollView, Switch, Text, View} from 'react-native'
import type {Setting, Snapshot} from './contract'
import {ThemePicker} from './ThemePicker'
import {Profiles} from './Profiles'
import {Agents} from './Agents'

import {Navigation, Pairing} from './Shell'
import {Composer} from './Composer'
import {Button, Card, dark, light, Palette, Surface, s, scrollContent, useSend} from './ui'
export function Workspace({snapshot}: {snapshot: string}) {
  const data: Snapshot = useMemo(() => JSON.parse(snapshot), [snapshot])
  const colors = data.dark ? dark : light
  const backgroundColor = data.screen !== 'navigation' ? colors.bg : data.floating ? 'transparent' : colors.card
  return (
    <Surface.Provider value={data.screen}>
      <Palette.Provider value={colors}>
        <View style={{flex: 1, backgroundColor, paddingBottom: data.composer ? data.menuInset : 0}}>
          {data.screen === 'navigation' && <Navigation data={data} />}
          {data.screen === 'pairing' && <Pairing data={data} />}
          {data.screen === 'agents' && (
            <>
              <View style={{flex: 1}}>
                <Agents data={data} />
              </View>
              {data.composer && <Composer state={data.composer} />}
            </>
          )}
          {data.screen === 'profiles' && <Profiles data={data} />}
          {data.screen === 'settings' && <Settings data={data} />}
        </View>
      </Palette.Provider>
    </Surface.Provider>
  )
}

function Preference({row}: {row: Setting}) {
  const send = useSend()
  const c = useContext(Palette)
  const change = (value: string) => send({type: 'setting', id: row.id, value})
  const destructive = /signout|unpair|logout/i.test(row.id)
  const heading = (
    <View style={{flex: 1, gap: 3}}>
      <Text style={[s.title, {color: destructive ? c.danger : row.kind === 'button' ? c.blue : c.ink}]}>
        {row.title}
      </Text>
      {!!row.detail && <Text style={[s.detail, {color: c.dim}]}>{row.detail}</Text>}
    </View>
  )
  if (row.kind === 'button')
    return (
      <Pressable
        disabled={row.disabled}
        accessibilityRole="button"
        style={({pressed}) => [s.row, {opacity: pressed || row.disabled ? 0.5 : 1, borderColor: c.line}]}
        onPress={() =>
          destructive
            ? Alert.alert(row.title, row.detail, [
                {text: 'Cancel', style: 'cancel'},
                {text: row.title, style: 'destructive', onPress: () => change('')},
              ])
            : change('')
        }
      >
        {heading}
        <Text style={{color: c.dim}}>›</Text>
      </Pressable>
    )
  return (
    <View
      style={[s.row, {borderColor: c.line, opacity: row.disabled ? 0.55 : 1}, row.kind === 'select' && s.vertical]}
    >
      {heading}
      {row.kind === 'toggle' && (
        <Switch
          disabled={row.disabled}
          accessibilityLabel={row.title}
          value={row.value === 'true'}
          onValueChange={(value) => change(String(value))}
        />
      )}
      {row.kind === 'stepper' && (
        <>
          <Button
            label="−"
            disabled={row.disabled}
            accessibilityLabel={'Decrease ' + row.title}
            onPress={() => change('-1')}
          />
          <Text style={{color: c.ink, fontVariant: ['tabular-nums']}}>{row.value}</Text>
          <Button
            label="+"
            disabled={row.disabled}
            accessibilityLabel={'Increase ' + row.title}
            onPress={() => change('+1')}
          />
        </>
      )}
      {row.kind === 'select' && row.id === 'theme' && <ThemePicker row={row} change={change} />}
      {row.kind === 'select' && row.id !== 'theme' && (
        <View style={s.wrap}>
          {row.options?.map((option) => (
            <Button
              key={option.key}
              label={option.label}
              disabled={row.disabled}
              selected={option.key === row.value}
              onPress={() => change(option.key)}
            />
          ))}
        </View>
      )}
    </View>
  )
}

function Settings({data}: {data: Snapshot}) {
  const c = useContext(Palette)
  return (
    <ScrollView contentContainerStyle={scrollContent(data)}>
      <Text style={[s.heading, {color: c.ink}]}>Settings</Text>
      {data.sections?.map((section) => (
        <View key={section.title}>
          <Text style={[s.section, {color: c.dim}]}>{section.title}</Text>
          <Card>
            {section.rows.map((row) => (
              <Preference row={row} key={row.id} />
            ))}
          </Card>
        </View>
      ))}
    </ScrollView>
  )
}
