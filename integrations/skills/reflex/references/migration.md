# Moving a session with Reflex

For an Amp thread, see [resume or delegate](amp.md#execution) before moving files. An Orb can run a separate task while the current pane stays open.

Reflex (the Mac app that runs your terminal, on this Mac or the one that
moved you here) moves a session between turns: it closes you where you are
and resumes the same conversation on the other machine, in the same project
at the same `~` path. You can't move yourself mid-turn, so you say where and
what the work needs, and end your turn. The user approves every move in
Reflex unless they set auto-approve in Settings. From another machine,
`reflex files` reaches that Reflex over herdr-core's line.

Everything goes through the `reflex` command (`reflex --help`). If it isn't on
PATH, it's at `/Applications/Reflex.app/Contents/Resources/scripts/reflex.sh`.
Run commands on the machine with `reflex exec NAME -- '...'` (exit codes
come back). Use `reflex files push NAME PATH` for existing files or projects.
Use `hc file write --on NAME PATH` when streaming stdin into a new file.

## Choose a destination

Wherever you are (this Mac, another Mac, a Google Cloud VM, a boat machine, or an instabox box), Reflex does the
copying, through the Mac it runs on: you say where to and what the work
needs. The machine is one Reflex named when it asked you to move, `here`
(the Mac Reflex runs on), one from `reflex machine available`, or a new sandbox
from your template (`reflex machine new --template`, on a Mac with
Reflex, when you have no machine yet; provider priority is `gcp`, `boat`, `instabox`).

### Say everything the work needs

The session should carry on there as if nothing moved. Only you know what
this work stands on, so before asking, go back over the conversation and
list every path it used: what you read, wrote, ran or were given.

- **Every other repository** you worked in (this project goes anyway). A
  worktree needs its repository too (the history lives there).
- **Files the user gave you**: a document in `~/Downloads`, a screenshot on
  the Desktop, a spec in `~/Documents`, a data set.
- **Work in progress outside git**: notes, handoff files, drafts, scratch
  folders (in `/tmp` too), generated data the next step reads, a local
  config the project needs.
- **Gitignored files the work needs** (a handoff note in `private/`, a
  `.env` the tests read): name each, since the project goes as git sees it.

Leave out what can be rebuilt there (`node_modules`, build output, caches),
and say what's too big to copy rather than waiting an hour. Then ask:

```sh
reflex move --to NAME ~/code/other-repo ~/Downloads/spec.pdf private/handoff.md
```

Reflex answers at once (or says it doesn't know NAME). It copies this
project as git sees it (tracked and untracked files and `.git`), each path
you named (a repository as git sees it, anything else as it is), your
logins to a machine Reflex made, and this conversation (its subagents'
transcripts and Claude's memory for the project too), each to the same
path there: `~/x` is `~/x`, `/tmp/x` is `/tmp/x`, and worktrees' `.git`
files point at the copies. Tell the user in a line or two where you're
going, what you named and what you left behind, and **end your turn**: it
closes you once you're idle and resumes this conversation there. If the
user pressed the move button, the move is approved already; otherwise
they approve it in Reflex. Commit nothing just for the move.

## After a move

On the other machine `$HOME` may differ (`/data/home` on instabox), but what was
copied is at the same `~` path and the conversation is the one you had.
Paths in earlier messages that start with the old home are now under the
new one. A tool that's missing: install it there.

By default a box has 4 vCPUs shared with the connection to the user's Mac.
Follow the user's and project's instructions for builds, test suites and
benchmarks. Limit concurrency or use a configured runner if the workload
would make the box unresponsive.

A sandbox's lifetime is Reflex's to keep: it renews it while you work or type in a
terminal, and after 15 idle minutes (10 minutes for lanes) stops a Google Cloud VM
(disk kept) or pauses an instabox box (memory kept), even if
you are waiting on a user answer or an idle window is open. Waiting prompts stay
in Reflex's inbox/rail, and answering a prompt or opening the terminal resumes
the sandbox automatically. Don't change its idle pause or stop it yourself, and
don't ask the user to.

### Something missing? Ask the Reflex that moved you

The Mac that moved this session is still there, a line away, and through
it every machine it reaches (`reflex machine available`; `reflex exec NAME …` asks
about one of them):

```sh
reflex files ls home ~/Downloads             # what's in a folder where you came from
reflex files fetch home ~/Downloads/spec.pdf ~/code/notes   # copy them here, same ~ path
reflex machine available                   # the machines that Reflex reaches
reflex exec home 'brew list | grep foo' # a command there: its output and exit code come back
reflex exec home --cwd ~/code/app --timeout 300 'git log --oneline -5'
reflex files fetch mini ~/notes/plan.md   # any machine that Reflex reaches, by name
reflex exec here 'sw_vers'           # "here": the Mac that Reflex runs on
```

The user allows each (or Settings allows them; commands from a box
ask unless the user chose Always allow, so ask for what you need in one
command rather than many);
`fetch` waits until the files are here, then prints where they went, and
`run` exits with the command's exit code. Prefer `fetch` for files and
reading them here. Don't move back on your own.

## When it fails

Nothing is lost: the session stays here until Reflex resumes it there. On a
failure, say what failed. If the machine is no use, ask before removing it with
`reflex machine rm NAME` (the user may want to look at it). Never remove a
machine Reflex didn't make.
