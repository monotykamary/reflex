import {useContext, useEffect, useState} from 'react'
import {Image, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View} from 'react-native'
import {agentModel, initialSelection, statusWords} from '../../frontend/src/agentModel'
import type {Item, Snapshot} from './contract'
import {Button, Card, Palette, s, useSend} from './ui'

import {profileColors, profileName} from './appearance'
import {logos, reflexIcon} from './logos'

function Inbox({title, items, resume, clear}: {title: string; items?: Item[]; resume?: boolean; clear?: boolean}) {
  const send = useSend()
  const c = useContext(Palette)
  if (!items?.length) return null
  return (
    <>
      <View style={styles.bar}>
        <Text style={[s.section, {color: c.dim}]}>
          {title} {items.length}
        </Text>
        {clear && <Button label="Clear" onPress={() => send({type: 'clearUpdates'})} />}
      </View>
      <Card>
        {items.map((item) => (
          <View key={item.id} style={[s.row, s.vertical, {borderColor: c.line}]}>
            <Text style={[s.title, {color: c.ink}]}>{item.title}</Text>
            {!!item.detail && (
              <Text selectable style={[s.detail, {color: c.dim}]}>
                {item.detail}
              </Text>
            )}
            {(resume || item.pane || item.dismissible || !!item.options?.length) && (
              <View style={s.wrap}>
                {item.options?.map((o) => (
                  <Button
                    key={o.key}
                    label={o.label}
                    onPress={() => send({type: 'answer', id: item.id, key: o.key})}
                  />
                ))}
                {!!item.pane && <Button label="Open" onPress={() => send({type: 'open', pane: item.pane!})} />}
                {resume && <Button label="Resume" onPress={() => send({type: 'resume', id: item.id})} />}
                {item.dismissible && (
                  <Button label="Dismiss" onPress={() => send({type: 'dismiss', id: item.id})} />
                )}
              </View>
            )}
          </View>
        ))}
      </Card>
    </>
  )
}

export function Agents({data}: {data: Snapshot}) {
  const send = useSend()
  const c = useContext(Palette)
  const [selection, select] = useState(initialSelection)
  const [armed, arm] = useState('')
  useEffect(() => {
    if (!armed) return
    const timer = setTimeout(() => arm(''), 3500)
    return () => clearTimeout(timer)
  }, [armed])
  const source = (data.agents ?? []).map((a) => {
    const {harness, suffix} = profileName(a.harness, a.profile)
    return {
      ...a,
      machine: a.machine === 'This Mac' ? '' : a.machine,
      harness: harness.toLowerCase(),
      suffix,
      search: [a.title, a.label, harness + suffix, a.machine, a.machine && '@' + a.machine].join(' '),
    }
  })
  const model = agentModel(source, selection)
  const filter = (key: 'machine' | 'harness' | 'status', value: string, label: string) => {
    const active = (key === 'status' ? selection.status : model[key]) === value
    return (
      <Button
        key={key + '/' + value}
        label={label}
        selected={active}
        onPress={() => {
          arm('')
          select({...selection, [key]: active ? 'all' : value})
        }}
      />
    )
  }
  const working = source.filter((a) => a.status === 'working').length
  const offline = !data.connected && !data.loading
  return (
    <ScrollView
      contentContainerStyle={s.content}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      onScrollBeginDrag={() => arm('')}
      refreshControl={
        <RefreshControl refreshing={!!data.loading} tintColor={c.dim} onRefresh={() => send({type: 'refresh'})} />
      }
    >
      <View style={styles.bar}>
        <View style={styles.brand}>
          <Image source={reflexIcon} style={styles.icon} accessible={false} />
          <Text style={[s.heading, {fontSize: 20, color: c.ink}]}>Reflex</Text>
        </View>
        <Text style={[s.label, {color: offline ? c.blocked : working ? c.blue : c.dim}]}>
          {offline
            ? 'Offline'
            : data.loading
              ? 'Connecting…'
              : working
                ? working + ' working'
                : source.length + ' ' + (source.length === 1 ? 'agent' : 'agents')}
        </Text>
      </View>
      {(offline || !!data.error) && (
        <View style={{marginTop: 16}}>
          <Card>
            <View style={[s.row, {borderColor: c.line}]}>
              <View style={{flex: 1, gap: 4}}>
                <Text style={[s.title, {color: c.ink}]}>Cannot reach your Mac</Text>
                <Text style={[s.detail, {color: c.dim}]}>
                  {data.error || 'Check Tailscale or Wi-Fi and pull to refresh.'}
                </Text>
              </View>
              <Button label="Retry" onPress={() => send({type: 'refresh'})} />
            </View>
          </Card>
        </View>
      )}
      <Inbox title="Needs you" items={data.prompts} />
      {source.length > 0 && (
        <>
          <View style={[styles.search, {backgroundColor: c.card, borderColor: c.line}]}>
            <TextInput
              style={{color: c.ink, flex: 1, fontSize: 15, paddingVertical: 10}}
              accessibilityLabel="Search agents"
              placeholder="Search agents, harnesses, folders, or Macs…"
              placeholderTextColor={c.dim}
              value={selection.query}
              autoCapitalize="none"
              autoCorrect={false}
              onChangeText={(query) => {
                arm('')
                select({...selection, query})
              }}
            />
            {model.active && (
              <>
                <Text style={{color: c.dim}}>
                  {model.rows.length}/{source.length}
                </Text>
                <Button
                  label="×"
                  accessibilityLabel="Clear search and filters"
                  onPress={() => select(initialSelection)}
                />
              </>
            )}
          </View>
          <ScrollView
            horizontal
            keyboardShouldPersistTaps="handled"
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={{gap: 6}}
          >
            {model.harnesses.length > 1 &&
              ['all', ...model.harnesses].map((h) => filter('harness', h, h === 'all' ? 'All' : h))}
            {model.machines.length > 0 &&
              ['all', 'local', ...model.machines].map((m) =>
                filter('machine', m, m === 'all' ? 'All Macs' : m === 'local' ? 'This Mac' : m),
              )}
            {source.length > 2 &&
              (['working', 'blocked', 'done'] as const).map((k) => filter('status', k, statusWords[k]))}
          </ScrollView>
        </>
      )}
      <View style={styles.bar}>
        <Text style={[s.section, {color: c.dim}]}>Agents {model.rows.length || ''}</Text>
        <Button label="+ New / Resume" onPress={() => send({type: 'new'})} />
      </View>
      <Card>
        {model.rows.length === 0 && (
          <View style={styles.empty}>
            <Text style={[s.title, {color: c.ink}]}>
              {source.length
                ? 'No matching agents'
                : data.loading
                  ? 'Connecting to reflexd…'
                  : 'No agents running'}
            </Text>
            <Text style={[s.detail, {color: c.dim}]}>
              {source.length
                ? 'Try clearing your search or filter above.'
                : 'Ask below or tap + New / Resume to launch one.'}
            </Text>
          </View>
        )}
        {model.rows.map(({agent: a, depth}) => {
          const logo = logos.get(a.harness === 'pi-fabric' ? 'pi' : a.harness)
          const closing = armed === a.pane
          const tone =
            a.status === 'working'
              ? c.blue
              : a.status === 'blocked'
                ? c.blocked
                : a.status === 'done'
                  ? c.done
                  : c.dim
          const word = statusWords[a.status as keyof typeof statusWords] ?? a.status
          return (
            <View
              key={a.pane}
              style={[
                s.row,
                {
                  borderColor: c.line,
                  paddingLeft: 14 + depth * 22,
                },
              ]}
            >
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  arm('')
                  send({type: 'open', pane: a.pane})
                }}
                style={({pressed}) => [styles.open, {opacity: pressed ? 0.55 : 1}]}
              >
                <View style={[styles.dot, {backgroundColor: tone}]} />
                {!!logo && (
                  <Image style={[styles.logo, a.harness === 'opencode' && {tintColor: c.ink}]} source={logo} />
                )}
                <View style={{flex: 1, gap: 3}}>
                  <View style={styles.bar}>
                    <Text numberOfLines={1} style={[s.title, {color: c.ink, flex: 1}]}>
                      {a.title}
                    </Text>
                    {!!a.machine && (
                      <Text numberOfLines={1} style={[styles.machine, {backgroundColor: c.raised, color: c.dim}]}>
                        {a.machine}
                      </Text>
                    )}
                  </View>
                  <Text numberOfLines={1} style={[s.detail, {color: c.dim}]}>
                    {a.harness}
                    {!!a.suffix && <Text style={{color: profileColors(a.harness, data.dark).text}}>{a.suffix}</Text>}
                    {a.label && ' · ' + a.label}
                    {word && ' · ' + word}
                  </Text>
                </View>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={closing ? 'Confirm close session' : 'Close session'}
                hitSlop={6}
                style={styles.close}
                onPress={() => {
                  if (closing) send({type: 'close', pane: a.pane})
                  arm(closing ? '' : a.pane)
                }}
              >
                <Text style={{color: closing ? c.danger : c.dim, fontSize: closing ? 14 : 21}}>
                  {closing ? 'Close' : '×'}
                </Text>
              </Pressable>
            </View>
          )
        })}
      </Card>
      <Inbox title="Updates" items={data.updates} clear />
      {!data.prompts?.length && !data.updates?.length && source.length > 0 && data.connected && (
        <View style={styles.empty}>
          <Text style={[s.title, {color: c.done}]}>✓ All clear</Text>
          <Text style={[s.detail, {color: c.dim}]}>Nothing needs you right now.</Text>
        </View>
      )}
      <Inbox title="Stopped" items={data.stopped} resume />
      <Inbox title="Recently" items={data.receipts?.slice(0, 4)} />
    </ScrollView>
  )
}
const styles = StyleSheet.create({
  brand: {flexDirection: 'row', alignItems: 'center', gap: 8},
  icon: {width: 24, height: 24, borderRadius: 6},
  bar: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 6},
  search: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 16,
    marginBottom: 9,
    gap: 6,
    paddingHorizontal: 12,
    minHeight: 44,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
  },
  open: {flex: 1, flexDirection: 'row', gap: 9, alignItems: 'center', minHeight: 38},
  dot: {width: 8, height: 8, borderRadius: 4},
  logo: {width: 22, height: 22, resizeMode: 'contain'},
  machine: {maxWidth: '40%', fontSize: 11, borderRadius: 6, paddingHorizontal: 5, paddingVertical: 2},
  close: {minWidth: 30, minHeight: 34, alignItems: 'center', justifyContent: 'center'},
  empty: {padding: 20, gap: 6, alignItems: 'center'},
})
