"""Opt-in migration of named, direct hc routes. Run beside reflex-stream."""
import argparse
import json
import os
from pathlib import Path
import re
import shlex
import subprocess
import tempfile

helper = Path(__file__).resolve().with_name('reflex-stream')
wrapper = ('helper=$1; shift; if [ -x "$helper" ] && python3 -I -c "import zlib" 2>/dev/null; '
           'then exec python3 -I "$helper" "$@"; fi; exec "$@"')

def route(machine):
    target = machine['target']
    prefix = shlex.join(['sh','-c',wrapper,'reflex-stream',str(helper)]) + ' '
    if machine['via'] and target.startswith(prefix):
        if not re.fullmatch(r'/usr/bin/ssh -T -o BatchMode=yes -o ConnectTimeout=15 [\w@.-]+', target[len(prefix):]):
            raise ValueError('only direct Mac relays can be refreshed')
        return target
    if machine['via']:
        if not re.fullmatch(r'(?:/[\w./-]+/)?(?:instabox ssh m_\w+ --|boat ssh bx_\w+)', target):
            raise ValueError('expected a direct sandbox route')
    else:
        if not re.fullmatch(r'(?:[\w][\w.-]*@)?[\w][\w.-]*', target):
            raise ValueError('unsupported SSH alias')
        target = '/usr/bin/ssh -T -o BatchMode=yes -o ConnectTimeout=15 ' + target
    return prefix + target

def hc(*args, env=None):
    return subprocess.check_output(['hc',*args], env=env, timeout=60, text=True)

def find(name):
    return next((m for m in json.loads(hc('machine','ls','--json'))['machines'] if m['name']==name), None)

def add(m, via=None, env=None):
    args = ['machine','add','--json','--name',m['name']]
    if m['temporary']:
        args.append('--temp')
    if m.get('session'):
        args.extend(['--session',m['session']])
    if via or m['via']:
        args.extend(['--via', via or m['target']])
    else:
        args.append(m['target'])
    result = json.loads(hc(*args,env=env))
    if result['id'] != m['id']:
        raise RuntimeError('unexpected peer identity or connection state')

def migrate(name):
    m = find(name)
    if not m or m['state'] != 'connected' or not m.get('id'):
        raise ValueError('expected a connected machine')
    via = route(m)
    if not os.access(helper, os.X_OK):
        raise ValueError('missing relay')
    # Separate local core; the peer always uses its original session.
    with tempfile.TemporaryDirectory(dir='/tmp') as tmp:
        e = dict(os.environ, HC_SESSION='rxcheck'+os.path.basename(tmp),
                 XDG_STATE_HOME=tmp+'/state', XDG_RUNTIME_DIR=tmp)
        for k in ('HC_SOCKET','HC_TERMINAL_ID'):
            e.pop(k,None)
        if json.loads(hc("machine","ls","--json",env=e))["machines"]:
            raise RuntimeError("expected an isolated empty probe session")
        try:
            add(m,via,e)
            if hc('exec','--on',name,'--','printf','ready',env=e) != 'ready':
                raise RuntimeError('probe failed')
        finally:
            hc('server','stop',env=e)
    with tempfile.NamedTemporaryFile(dir=helper.parent, prefix='route-',suffix='.json',mode='w',delete=False) as file:
        json.dump(m,file)
        print(name,'backup',file.name,flush=True)
    if find(name) != m:
        raise RuntimeError('registration changed during probe')
    hc('machine','rm',name)
    try:
        add(m,via)
        if hc('exec','--on',name,'--','printf','ready') != 'ready':
            raise RuntimeError('post-install probe failed')
    except BaseException:
        current = find(name)
        if current and current['target'] == via:
            hc('machine','rm',name)
        if not find(name):
            add(m)
        raise
    print(name,'verified',m['id'],flush=True)

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('name')
    migrate(parser.parse_args().name)
