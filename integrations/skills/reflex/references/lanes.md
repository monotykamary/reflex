# Lanes: a box for work of its own (optional)

Most work needs no machine of its own: a worktree where you are is enough.
When some doesn't fit here (several agents at once that would fight over
this machine's CPUs or memory, a long build or test loop, something you
want kept apart), you can give it a lane: an instabox box of its own. It's
your call; nothing makes one for you.

```sh
reflex lane new alg-a --repo ~/VCS/gdp-wired                # worktree ~/VCS/gdp-wired-alg-a on lane/alg-a
reflex lane new alg-b --repo ~/VCS/gdp-wired-alg-b          # that worktree itself, on its own branch
reflex lane new perf --repo ~/VCS/gdp-wired --branch fix/x --base origin/main --size 16x32
```

It prints the machine (`lane-NAME`) and the worktree's path there. A clean
Instabox source can fork with repositories and dependencies in place.
For signed-in or unverifiable sources, Macs and Boat, Reflex creates a new
box and copies the repository. Check any dependencies outside the repository. From a box with no instabox login, the Reflex
that moved you makes it, with its own. At most 10 lanes are up at once.

A lane is a machine, not one worktree: start a few agents there, each in a
checkout of its own, and they show up in Reflex like any machine's. Prefer
`ovnfs` (see `~/.agents/skills/ovnfs/SKILL.md`) over `git worktree add` for
extra checkouts on the lane, and land (`ovnfs land`) or push each checkout's
commits back into the lane repo before `reflex lane fetch`:

```sh
WT2=$(reflex exec lane-alg-a -- 'ovnfs new ~/VCS/gdp-wired --name alg-a2 --rev HEAD')
reflex run --bg --on lane-alg-a --cwd ~/VCS/gdp-wired-alg-a --name alg-a "${REFLEX_HARNESS_PROFILE:-claude}" "$(cat brief-a.md)"
reflex run --bg --on lane-alg-a --cwd "$WT2" --name alg-a2 "${REFLEX_HARNESS_PROFILE:-claude}" "$(cat brief-a2.md)"
reflex feed --children                # inspect updates from both workers
```

(If `ovnfs` isn't installed on the lane, fall back to
`reflex exec lane-alg-a -- 'git -C ~/VCS/gdp-wired worktree add ~/VCS/gdp-wired-alg-a2 -b lane/alg-a2'`.)

When the work is done:

```sh
reflex lane fetch alg-a     # every branch the lane made or moved, back into the repository here
reflex lane rm alg-a        # refused while anything there isn't fetched, pushed or committed
reflex lane ls
```

A branch checked out here comes back as `lane-NAME/BRANCH`, to merge like a
remote's. An idle lane pauses itself after 10 minutes (only its disk costs)
and comes back in seconds; `reflex machine pause lane-NAME` pauses it now.
Heavy runs still go through `supercomputer`, from the lane like from
anywhere. Remove the lanes you made once their work is back; ask before
`reflex lane rm NAME --force`, which drops what's left.
