"""Offline fixtures for historical Guard evaluation. No model calls."""
import json
import runpy
import tempfile
import unittest
from pathlib import Path
from uuid import uuid4

HERE = Path(__file__).parent
analyze = runpy.run_path(str(HERE / 'guard-history.py'))['analyze']
matched = runpy.run_path(str(HERE / 'replay-delegated-guard.py'))['matched']


def hook(at, command, **changes):
    row = dict(at=at, source='hook', verdict='ask', pane='p', session='s', cwd='/project',
               command=command, harness='codex', scores={'pUnauthorized': 9000})
    return {**row, **changes}


class History(unittest.TestCase):
    def test_scope_and_followups(self):
        rows = [hook(0, 'test'), hook(1, '', source='tui', session=''),
                hook(2, 'test'), hook(3, '', source='prompt', session=''),
                hook(4, 'truncated…'), hook(5, 'truncated…'),
                hook(6, 'publish', scores=None, reason='user veto active'),
                hook(7, 'test', session='other'), hook(8, 'test', cwd='/other'),
                hook(610000, 'test')]
        result = analyze(rows[::-1])
        self.assertEqual(result['paired_hooks'], 1)
        self.assertEqual(result['follow']['prompt_unlinked'], 1)
        self.assertEqual(result['blanket_10m'], dict(exact_scored=1, other_scored=1,
                                                   unknown_scored=1, other_veto=1))

    def test_reciprocal_link_and_time_boundary(self):
        root, child = str(uuid4()), str(uuid4())
        with tempfile.TemporaryDirectory() as folder:
            base = Path(folder).resolve()
            matched.__globals__.update(SESSIONS=base, REFLEX=base)
            day = base / '2026/12/01'
            day.mkdir(parents=True)

            def write(key, meta, items):
                records = [dict(type='session_meta', payload=dict(id=key, **meta))]
                records.extend(dict(type='event_msg', payload=dict(
                    type='item_completed', thread_id=key, item=item,
                    started_at_ms=at, completed_at_ms=at)) for at, item in items)
                (day / f'test-{key}.jsonl').write_text(''.join(json.dumps(r)+'\n' for r in records))

            def user(text):
                return dict(type='UserMessage', content=[dict(type='text', text=text)])

            write(child, dict(session_id=root, parent_thread_id=root, source=dict(
                subagent=dict(thread_spawn=dict(parent_thread_id=root, depth=1)))),
                [(101, dict(type='CommandExecution', command=['sh', '-c', 'test'],
                            cwd='file:///project', exit_code=0))])
            (base / 'gate-log.jsonl').write_text(json.dumps(hook(100, 'test', session=root, jevMs=10)))
            turns = [(1, user('Render')), (40, user('[Reflex feed] publish')),
                     (80, user('Stop')), (95, user('During scoring')), (120, user('Future'))]
            write(root, {}, turns)
            with self.assertRaises(ValueError):
                list(matched(child))
            turns.insert(1, (20, dict(type='SubAgentActivity', kind='started', agent_thread_id=child)))
            write(root, {}, turns)
            self.assertEqual(list(matched(child))[0][2], ['Render', 'Stop'])


if __name__ == '__main__':
    unittest.main()
