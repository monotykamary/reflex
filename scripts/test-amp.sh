#!/bin/sh
# Offline. No Amp accounts or credentials, no network.
set -eu
cd "$(dirname "$0")/.."
export REFLEX_TEST_BIN="$(sh scripts/terminal-adapter.sh)"
d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
export HOME="$d" XDG_CONFIG_HOME="$d/.config" PATH="$d/.local/bin:$PATH"
unset XDG_DATA_HOME HC_TERMINAL_ID HERDR_PANE_ID REFLEX_HARNESS_PROFILE
scripts/reflex.sh amp install >/dev/null
scripts/reflex.sh amp install >/dev/null
mkdir -p "$HOME/.local/bin" "$HOME/.reflex/profiles/codex/tom/codex/sessions"
cat > "$HOME/.local/bin/amp" <<'END'
#!/bin/sh
printf '%s\n' "$@"
cat
END
chmod +x "$HOME/.local/bin/amp"
printf '#!/bin/sh\nexec "%s/scripts/reflex.sh" "$@"\n' "$PWD" > "$HOME/.local/bin/reflex"
chmod +x "$HOME/.local/bin/reflex"
scripts/reflex.sh profile new 'amp[work]' >/dev/null
scripts/reflex.sh profile default 'amp[work]' >/dev/null
scripts/reflex.sh profile exec amp sh -c 'test "$XDG_DATA_HOME" = "$HOME/.reflex/profiles/amp/work/home/.local/share"'
scripts/reflex.sh amp import 'codex[tom]'  abc-1 </dev/null > "$d/args"
grep -qx -- --dry-run "$d/args"
grep -qx -- private "$d/args"
grep -qx "$HOME/.reflex/profiles/codex/tom/codex/sessions" "$d/args"
if scripts/reflex.sh amp import codex --all 2>/dev/null; then exit 1; fi
if scripts/reflex.sh amp import 'claude[missing]' abc 2>/dev/null; then exit 1; fi
scripts/reflex.sh amp import codex abc --upload-to test@example.com </dev/null > "$d/args"
grep -qx -- --expect-user-email "$d/args"
grep -qx test@example.com "$d/args"
! grep -qx -- --dry-run "$d/args"
echo 'unrelated stdin' | scripts/reflex.sh amp orb team/project 'Review tests' > "$d/args"
! grep -q unrelated "$d/args"
grep -qx -- -ox "$d/args"
grep -qx -- --no-archive-after-execute "$d/args"
scripts/reflex.sh amp follow T-abc 'Check result' </dev/null > "$d/args"
grep -qx -- continue "$d/args"
grep -qx -- T-abc "$d/args"
if scripts/reflex.sh amp follow --last test 2>/dev/null; then exit 1; fi
scripts/reflex.sh run --executor orb amp 'Check $HOME "test"' > "$d/args"
test "$(cat "$d/args")" = '--executor
orb
Check $HOME "test"'
if scripts/reflex.sh run --executor orb codex hey 2>/dev/null; then exit 1; fi
# Two controllers may independently dispatch the same resume to this host.
python3 - <<'PY'
import os, subprocess
cmd=['scripts/reflex.sh','profile','run','amp[work]','threads','continue','T-abc']
env=dict(os.environ, REFLEX_RESUME_ID='T-abc')
first=subprocess.Popen(cmd,env=env,stdin=subprocess.PIPE,stdout=subprocess.PIPE)
try:
    assert first.stdout.readline()==b'threads\n'
    other=subprocess.run(cmd,env=env,input=b'',capture_output=True,timeout=5)
    assert other.returncode and b'already resuming' in other.stderr, other
finally:
    first.communicate(timeout=5)
assert subprocess.run(cmd,env=env,input=b'',capture_output=True,timeout=5).returncode==0
PY
bun - <<'JS'
import assert from 'node:assert/strict'
import {readFileSync,writeFileSync,unlinkSync} from 'node:fs'
import register from './integrations/amp/reflex.ts'
const home = process.env.HOME
const msg = 'a "$HOME"\nb'
const launch = JSON.parse(Bun.spawnSync([process.env.REFLEX_TEST_BIN, 'amp', msg]).stdout.toString())
const r = Bun.spawnSync(launch,{env:{...process.env,PATH:home+'/.local/bin:/usr/bin:/bin'}})
assert.equal(r.stdout.toString(),'threads\ncontinue\nT-123\n'+msg)
const events = {}
const api = {on:(name,fn)=>events[name]=fn, system:{workspaceRoot:'file:///tmp'},
  helpers:{shellCommandFromToolCall:e=>({command:e.input.cmd})},logger:{log:()=>{}}}
register(api)
assert.deepEqual(events,{})
Object.assign(process.env,{HC_TERMINAL_ID:'t99',REFLEX_HARNESS_PROFILE:'amp[]'})
writeFileSync(home+'/.local/bin/hc','#!/bin/sh\necho "$@" > "$HOME/label"\n',{mode:0o700})
register(api)
const event = {thread:{id:'T-abc'},message:'question',tool:'Bash',input:{cmd:'pwd'}}
events['session.start'](event)
assert.equal(readFileSync(home+'/label','utf8').trim(),'label t99 reflex.session=T-abc')
const body = ()=> JSON.parse(readFileSync(home+'/.local/share/amp/reflex/T-abc.json')).body
events['agent.start'](event)
assert.equal(body(),'')
const messages=[{role:'assistant',stopReason:'end_turn',content:[{type:'thinking',text:'never show'},{type:'text',text:'## Header'}]}]
events['agent.end']({...event,messages,status:'cancelled'})
assert.equal(body(),'')
events['agent.end']({...event,messages,status:'done'})
assert.equal(body(),'## Header')
events['agent.end']({...event,thread:{id:'T-def'},messages:[{...messages[0],content:[{type:'text',text:'side thread'}]}],status:'done'})
assert.equal(body(),'## Header')
const gate = home+'/.local/lib/reflex/amp/reflex-gate.sh'
unlinkSync(gate) // Never follow a launcher symlink into the source or bundle.
let asks=0
const ctx={ui:{confirm:async opts=>{assert(opts.requireHuman); asks++;return false}}}
for (const [behavior,expected] of [['deny','reject-and-continue'],['allow','allow'],['ask','reject-and-continue'],['malformed','reject-and-continue']]) {
  const response = behavior==='malformed'?'bad':JSON.stringify({hookSpecificOutput:{decision:{behavior}}})
  writeFileSync(gate,"#!/bin/sh\ncat > \"$HOME/request\"\necho '"+response+"'\n",{mode:0o700})
  assert.equal((await events['tool.call'](event,ctx)).action,expected)
  assert.equal(JSON.parse(readFileSync(home+'/request')).tool_input.command,'pwd')
}
assert.equal(asks,2)
assert.equal(JSON.parse(readFileSync(home+'/request')).session_id,'T-abc')
await events['tool.call']({...event,thread:{id:'T-def'}},ctx)
assert.equal(JSON.parse(readFileSync(home+'/request')).agent_id,'T-def')
console.log('Amp launch, resume, imports, Markdown, tool guard and human fallback passed')
JS
