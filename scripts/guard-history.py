"""Read-only Guard history analysis. No network, command execution or provider calls.

Use the same --until-ms on each host. Retention favors reviews over approvals.
Counts describe retained events only. A follow-up is not proof of a second UI
prompt. Command completion is not an authorization label.
"""
import argparse
import json
from collections import Counter, defaultdict
from pathlib import Path
from time import time

DAY = 86400000


def category(r):
    if r['verdict'] != 'ask':
        return r['verdict']
    if r.get('scores'):
        return 'scored'
    if r['reason'].startswith('hard guardrail:'):
        return 'hard'
    if r['reason'].startswith('user veto'):
        return 'veto'
    return 'other'


def analyze(rows):
    rows = sorted(rows, key=lambda r: r['at'])
    hooks = [r for r in rows if r['source'] == 'hook']
    asks = [r for r in hooks if r['verdict'] == 'ask']
    follow = Counter()
    paired = set()
    for r in rows:
        if r['source'] not in ('prompt', 'tui') or r['verdict'] != 'ask':
            continue
        candidates = [i for i, h in enumerate(hooks)
                      if 0 <= r['at'] - h['at'] <= 15000 and r['pane'] == h['pane']
                      and (not r.get('session') or r['session'] == h['session'])
                      and (not r.get('command') or r['command'] == h['command'])]
        if len(candidates) == 1 and hooks[candidates[0]]['verdict'] == 'ask':
            paired.add(candidates[0])
            follow[r['source'] + '_possible'] += 1
        else:
            follow[r['source'] + '_unlinked'] += 1
    # Stress test only: what later actions would a ten-minute blanket grant
    # after a scored review reach? Never assume the review was accepted.
    history = defaultdict(list)
    exposure = Counter()
    for h in hooks:
        if not h.get('session') or not h.get('command'):
            continue
        key = (h['harness'], h.get('profile'), h['session'], h['pane'], h['cwd'])
        prior = [v for v in history[key] if h['at'] - v['at'] <= 600000]
        if prior:
            match = any(v['command'] == h['command'] and not h['command'].endswith('…')
                        for v in prior)
            ambiguous = h['command'].endswith('…') and any(
                v['command'] == h['command'] for v in prior)
            prefix = 'exact_' if match else 'unknown_' if ambiguous else 'other_'
            exposure[prefix + category(h)] += 1
        if category(h) == 'scored':
            history[key].append(h)
    return dict(hooks=Counter(map(category, hooks)), follow=follow, paired_hooks=len(paired),
                distinct_scored_sessions=len({r.get('session') for r in asks if category(r) == 'scored'}),
                clipped_asks=sum(r['command'].endswith('…') for r in asks),
                blanket_10m=exposure)



def outcomes(rows):
    # Bind execution evidence by thread, cwd, command and time. Never count
    # truncated commands, ambiguous matches or absent output as consent.
    groups = defaultdict(list)
    for row in rows:
        if row['source'] == 'hook' and row['harness'] == 'codex' and row['session']:
            groups[row['session']].append(row)
    roots = {Path.home() / '.codex/sessions'}
    roots.update((Path.home() / '.reflex/profiles/codex').glob('*/codex/sessions'))
    files = set()
    matches = defaultdict(list)
    for root in roots:
        for session in groups:
            if session.replace('-', '').isalnum():
                files.update(p.resolve() for p in root.glob('*/*/*/*-' + session + '.jsonl')
                             if p.resolve().is_relative_to(root.resolve()))
    for path in files:
        with path.open('rb') as stream:
            header = json.loads(stream.readline())['payload']
            thread = header.get('id')
            if thread not in groups:
                continue
            index = defaultdict(list)
            for row in groups[thread]:
                if row.get('cwd') and Path(row['cwd']).is_absolute() and not row['command'].endswith('…'):
                    index[row['command'], Path(row['cwd']).as_uri()].append(row)
            for line in stream:
                if b'CommandExecution' not in line or b'item_completed' not in line:
                    continue
                event = json.loads(line)
                data = event['payload']
                item = data.get('item', {})
                argv = item.get('command')
                if (event['type'] != 'event_msg' or data.get('thread_id') != thread
                        or data.get('type') != 'item_completed' or item.get('type') != 'CommandExecution'
                        or not isinstance(argv, list) or not argv or not isinstance(argv[-1], str)):
                    continue
                eligible = [r for r in index.get((argv[-1], item.get('cwd')), [])
                            if abs(r['at'] - data['started_at_ms']) < 5000]
                for r in eligible:
                    matches[id(r)].append(item.get('exit_code') if len(eligible) == 1 else None)
    counts = Counter()
    for group in groups.values():
        for r in group:
            codes = matches[id(r)]
            outcome = ('clipped' if r['command'].endswith('…') else
                       'unknown' if len(codes) != 1 or codes[0] is None else
                       'zero' if codes[0] == 0 else 'nonzero')
            counts[category(r) + '_' + outcome] += 1
    return counts


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--until-ms', type=int, default=int(time() * 1000))
    parser.add_argument('--split-ms', type=int)
    parser.add_argument('--outcomes', action='store_true', help='Join local root Codex transcripts')
    args = parser.parse_args()
    start = args.until_ms - DAY
    with (Path.home() / 'Library/Application Support/Reflex/gate-log.jsonl').open() as f:
        rows = [r for r in map(json.loads, f) if not r.get('shadow') and start <= r['at'] < args.until_ms]
    result = {'until_ms': args.until_ms, 'day': analyze(rows)}
    if args.outcomes:
        result['root_codex_execution'] = outcomes(rows)
    if args.split_ms:
        result['recent'] = analyze([r for r in rows if r['at'] >= args.split_ms])
    print(json.dumps(result, sort_keys=True))


if __name__ == '__main__':
    main()
