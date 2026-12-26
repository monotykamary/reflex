import {parseAskDirectives} from '../../frontend/src/askModel'
import {harnesses} from '../../frontend/src/harnesses.generated'
import {machineChoices, target, visibleCandidates} from './draft'
import {useContext, useEffect, useRef, useState} from 'react'
import {ActivityIndicator, Image, Pressable, ScrollView, StyleSheet, Text, TextInput, View} from 'react-native'
import type {Composer as ComposerState} from './contract'
import {Button, Card, Palette, s, useSend} from './ui'

declare const require: (path: string) => number

export function Composer({state}: {state: ComposerState}) {
  const c = useContext(Palette)
  const send = useSend()
  const [text, setText] = useState(state.text)
  const [choosing, choose] = useState(false)
  const [dismissed, dismiss] = useState(false)
  const machines = machineChoices(text, state.machines, choosing)
  const candidates = visibleCandidates(state, text, dismissed)
  function change(next: string) {
    dismiss(false)
    setText(next)
    const {text: prompt, machine, harness, profile} = parseAskDirectives(next, harnesses)
    const target = /^(local|this-mac|\.)$/i.test(machine)
      ? '.'
      : (state.machines?.find((name) => name.toLowerCase() === machine.toLowerCase()) ?? machine)
    send({type: 'draft', text: next, prompt, target, harness, profile})
  }
  const [height, resize] = useState(36)
  const machine = state.machine ?? ''
  const images = state.images ?? []
  const sending = !!state.sending
  const enabled = !!parseAskDirectives(text, harnesses).text && !sending
  // Keep typing local so asynchronous snapshots cannot rewind the cursor.
  // Hosts retain the draft across tab switches and clear it after acceptance.
  const submitted = useRef<string | null>(null)
  useEffect(() => {
    if (submitted.current === null || sending) return
    if (state.error) submitted.current = null
    else if (!state.text) {
      if (text === submitted.current) setText('')
      submitted.current = null
    }
  }, [state.text, state.error, sending, text])
  function submit(id = '') {
    if (!enabled) return
    choose(false)
    dismiss(false)
    submitted.current = text
    send({type: 'submit', text: text.trim(), machine, id})
  }
  return (
    <View style={styles.dock}>
      {!!state.error && (
        <Text accessibilityRole="alert" style={[s.detail, {color: c.danger}]}>
          {state.error}
        </Text>
      )}
      {machines.length > 0 && !sending ? (
        <ScrollView horizontal keyboardShouldPersistTaps="always" contentContainerStyle={styles.tray}>
          {machines.map((id) => (
            <Button
              key={id}
              label={target(id)}
              selected={id === machine}
              onPress={() => {
                if (!choosing) change('')
                dismiss(false)
                send({type: 'machine', id})
                choose(false)
              }}
            />
          ))}
        </ScrollView>
      ) : (
        enabled &&
        candidates.length > 0 && (
          <Card>
            <View style={{flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between'}}>
              <Text style={[s.label, {color: c.dim}]}>Send to</Text>
              <Button label="×" accessibilityLabel="Dismiss suggestions" onPress={() => dismiss(true)} />
            </View>
            <ScrollView keyboardShouldPersistTaps="always" style={{maxHeight: 156}}>
              {candidates.map((candidate) => (
                <Pressable
                  key={candidate.id}
                  accessibilityRole="button"
                  onPress={() => submit(candidate.id)}
                  style={({pressed}) => [
                    styles.candidate,
                    {borderColor: c.line, backgroundColor: pressed ? c.raised : c.card},
                  ]}
                >
                  <Text style={[s.label, {color: c.ink}]} numberOfLines={1}>
                    {candidate.title}
                  </Text>
                  {!!candidate.detail && (
                    <Text style={[s.detail, {color: c.dim}]} numberOfLines={1}>
                      {candidate.detail}
                    </Text>
                  )}
                </Pressable>
              ))}
            </ScrollView>
          </Card>
        )
      )}
      {images.length > 0 && (
        <ScrollView horizontal keyboardShouldPersistTaps="always" contentContainerStyle={styles.tray}>
          {images.map(({id, thumbnail}, index) => (
            <Pressable
              key={id}
              accessibilityRole="button"
              accessibilityLabel={'Remove image ' + (index + 1)}
              onPress={() => send({type: 'removeImage', id})}
              disabled={sending}
              style={[styles.thumb, {backgroundColor: c.raised}]}
            >
              {thumbnail ? (
                <Image source={{uri: thumbnail}} style={styles.thumb} />
              ) : (
                <Text style={{color: c.ink}}>{index + 1}</Text>
              )}
              <Text style={styles.remove}>×</Text>
            </Pressable>
          ))}
        </ScrollView>
      )}
      {!!machine && !choosing && (
        <Pressable accessibilityRole="button" disabled={sending} onPress={() => choose(true)}>
          <Text numberOfLines={1} style={[s.label, {color: c.blue}]}>
            @{target(machine)}
          </Text>
        </Pressable>
      )}
      <View style={[styles.compose, {backgroundColor: c.card, borderColor: c.line}]}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Attach image"
          disabled={sending}
          style={styles.tool}
          onPress={() => send({type: 'attach'})}
        >
          <Image source={require('./icons/attach.png')} style={{width: 18, height: 18, tintColor: c.dim}} />
        </Pressable>
        {!!state.machines?.length && (
          <Pressable
            disabled={sending}
            accessibilityRole="button"
            accessibilityLabel="Select machine"
            accessibilityState={{expanded: choosing}}
            style={styles.tool}
            onPress={() => choose(!choosing)}
          >
            <Text style={{fontWeight: '700', fontSize: 16, color: machine || choosing ? c.blue : c.dim}}>@</Text>
          </Pressable>
        )}
        <TextInput
          multiline
          accessibilityLabel="Ask your agents"
          placeholder="Ask your agents…"
          placeholderTextColor={c.dim}
          value={text}
          editable={!sending}
          onChangeText={change}
          submitBehavior="submit"
          returnKeyType="send"
          onSubmitEditing={() => submit()}
          onContentSizeChange={(event) =>
            resize(Math.max(36, Math.min(132, event.nativeEvent.contentSize.height)))
          }
          style={[styles.input, {color: c.ink, height}]}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Send"
          accessibilityState={{disabled: !enabled}}
          style={({pressed}) => [
            styles.submit,
            {backgroundColor: enabled ? c.ink : c.raised, opacity: pressed ? 0.6 : 1},
          ]}
          disabled={!enabled}
          onPress={() => submit()}
        >
          {sending ? (
            <ActivityIndicator size="small" color={c.blue} />
          ) : (
            <Image
              source={require('./icons/send.png')}
              style={{width: 16, height: 16, tintColor: enabled ? c.bg : c.dim}}
            />
          )}
        </Pressable>
      </View>
    </View>
  )
}
const styles = StyleSheet.create({
  dock: {width: '100%', maxWidth: 760, alignSelf: 'center', gap: 6, paddingHorizontal: 12, paddingVertical: 8},
  candidate: {paddingHorizontal: 14, paddingVertical: 9, borderBottomWidth: StyleSheet.hairlineWidth},
  compose: {borderRadius: 24, borderWidth: 1, flexDirection: 'row', alignItems: 'flex-end', padding: 5},
  tray: {gap: 8, paddingVertical: 3},
  thumb: {width: 42, height: 42, borderRadius: 9, alignItems: 'center', justifyContent: 'center'},
  remove: {
    position: 'absolute',
    right: -3,
    top: -3,
    color: '#fff',
    backgroundColor: '#222',
    fontSize: 14,
    width: 18,
    height: 18,
    borderRadius: 9,
    overflow: 'hidden',
    textAlign: 'center',
  },
  tool: {width: 32, height: 36, alignItems: 'center', justifyContent: 'center'},
  input: {flex: 1, minWidth: 0, fontSize: 16, lineHeight: 21, paddingHorizontal: 4, paddingVertical: 7},
  submit: {width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center'},
})
