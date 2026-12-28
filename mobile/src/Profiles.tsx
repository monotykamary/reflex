import {useContext} from 'react'
import {Image, RefreshControl, ScrollView, Text, View} from 'react-native'
import {groupLimits, tokenLife, type Profile} from '../../frontend/src/profileModel'
import type {Snapshot} from './contract'
import {profileColors, profileName} from './appearance'
import {logos} from './logos'
import {Button, Card, dark, Palette, s, scrollContent, useSend} from './ui'

const date = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
})

function Usage({profile, launch}: {profile: Profile; launch?: boolean}) {
  const send = useSend()
  const c = useContext(Palette)
  const {name, status, usage} = profile
  const {harness, suffix} = profileName(name)
  const colors = profileColors(harness, c === dark)
  const logo = logos.get(harness === 'pi-fabric' ? 'pi' : harness)
  const warning =
    status?.warning ||
    status?.behind.length ||
    usage?.stale ||
    !usage?.windows.length ||
    (status?.expires != null && status.expires < Date.now())
  const subtitle = [usage?.plan, status?.expires && tokenLife(status.expires)].filter(Boolean).join(' · ')
  return (
    <Card>
      <View style={{padding: 14, gap: 10}}>
        <View style={{flexDirection: 'row', gap: 10, alignItems: 'center'}}>
          {!!logo && (
            <Image
              source={logo}
              style={{
                width: 30,
                height: 30,
                resizeMode: 'contain',
                tintColor: harness === 'opencode' ? c.ink : undefined,
              }}
            />
          )}
          <View style={{flex: 1, gap: 3}}>
            <Text style={[s.title, {color: c.ink}]}>
              {harness}
              <Text style={{color: colors.text}}>{suffix}</Text>
            </Text>
            <Text style={[s.detail, {color: warning ? c.blocked : c.dim}]}>
              {subtitle || (warning ? 'Check usage' : 'Signed in')}
            </Text>
          </View>
          {profile.isDefault && <Text style={[s.label, {color: c.blue}]}>Default</Text>}
        </View>
        {!!status?.owner && <Text style={[s.detail, {color: c.dim}]}>Refresh owner · {status.owner}</Text>}
        {!usage?.windows.length ? (
          <Text style={{color: c.dim}}>Usage unavailable</Text>
        ) : (
          groupLimits(usage.windows).map(([group, entries]) => (
            <View key={group} style={{gap: 8}}>
              <Text style={[s.label, {color: c.ink}]}>{group}</Text>
              {entries.map(({limit, span}) => {
                const used = Math.min(100, Math.max(0, limit.percent))
                return (
                  <View key={limit.label} style={{gap: 4}}>
                    <View style={{flexDirection: 'row', gap: 10, alignItems: 'center'}}>
                      <Text style={[s.detail, {color: c.dim}]}>{span}</Text>
                      <View style={{flex: 1, height: 6, borderRadius: 3, backgroundColor: c.line}}>
                        <View
                          style={{
                            width: `${used}%`,
                            height: 6,
                            borderRadius: 3,
                            backgroundColor: colors.tint,
                          }}
                        />
                      </View>
                      <Text style={[s.label, {color: c.ink}]}>{used}% used</Text>
                    </View>
                    {limit.resetsAt != null && used > 0 && (
                      <Text style={[s.detail, {color: c.dim}]}>Resets {date.format(limit.resetsAt)}</Text>
                    )}
                  </View>
                )
              })}
            </View>
          ))
        )}
        {usage?.stale && (
          <Text style={{color: c.blocked}}>
            Refresh failed{usage.at ? ' · Last known ' + date.format(usage.at) : ''}
          </Text>
        )}
        <View style={s.wrap}>
          {status?.current.map((m) => (
            <Text key={m} style={[s.label, {color: c.done}]}>
              ✓ {m}
            </Text>
          ))}
          {status?.behind.map((m) => (
            <Text key={m} style={[s.label, {color: c.blocked}]}>
              ⚠ {m} · Behind
            </Text>
          ))}
        </View>
        {launch && <Button label="New session" onPress={() => send({type: 'launchProfile', id: name})} />}
      </View>
    </Card>
  )
}
export function Profiles({data}: {data: Snapshot}) {
  const send = useSend()
  const c = useContext(Palette)
  const refresh = () => send({type: 'refresh'})
  return (
    <ScrollView
      contentContainerStyle={[scrollContent(data), {gap: 14}]}
      refreshControl={<RefreshControl refreshing={!!data.loading} onRefresh={refresh} tintColor={c.dim} />}
    >
      <View style={{flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between'}}>
        <Text style={[s.heading, {color: c.ink}]}>Profiles</Text>
        <Button label={data.loading ? 'Loading…' : 'Refresh'} disabled={data.loading} onPress={refresh} />
      </View>
      {!!data.error && (
        <Text accessibilityRole="alert" style={{color: c.danger}}>
          {data.error}
        </Text>
      )}
      {!data.loading && !data.error && !data.profiles?.length && (
        <Text style={{color: c.dim}}>No profiles on this machine yet.</Text>
      )}
      {data.profiles?.map((profile) => (
        <Usage key={profile.name} profile={profile} launch={data.canLaunchProfile} />
      ))}
    </ScrollView>
  )
}
