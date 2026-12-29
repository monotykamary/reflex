# Lanes: a box for work of its own (optional)

Most work needs no machine of its own: a worktree where you are is enough.
When some doesn't fit here (several agents at once that would fight over
this machine's CPUs or memory, a long build or test loop, something you
want kept apart), you can give it a lane: a Google Cloud VM (`gcp`) or
instabox box of its own (provider priority: `gcp`, then `instabox`). It's
your call; nothing makes one for you.

```sh
reflex lane new alg-a --repo ~/src/project                # worktree ~/src/project-alg-a on lane/alg-a
reflex lane new alg-b --repo ~/src/project-alg-b          # that worktree itself, on its own branch
reflex lane new perf --repo ~/src/project --branch fix/x --base origin/main --size e2-standard-8
```

It prints the machine (`lane-NAME`) and the worktree's path there. A clean
Instabox source can fork with repositories and dependencies in place.
For Google Cloud, Macs, Boat, or signed-in/unverifiable sources, Reflex creates
a new sandbox and copies the repository. Check any dependencies outside the
repository. From a sandbox with no provider login, the Reflex that moved you
makes it, with its own. At most 10 lanes are up at once.

You can run several agents on one lane. Give each agent its own checkout
using the project's preferred tools. For example, after preparing a second
checkout at `~/src/project-alg-a2`, start both workers on the lane.

```sh
reflex run --bg --on lane-alg-a --cwd ~/src/project-alg-a --name alg-a "${REFLEX_HARNESS_PROFILE:-claude}" "$(cat brief-a.md)"
reflex run --bg --on lane-alg-a --cwd ~/src/project-alg-a2 --name alg-a2 "${REFLEX_HARNESS_PROFILE:-claude}" "$(cat brief-a2.md)"
reflex feed --children                # inspect updates from both workers
```

Before fetching, make sure the lane repository contains the commits from
each checkout.

```sh
reflex lane fetch alg-a     # every branch the lane made or moved, back into the repository here
reflex lane rm alg-a        # refused while anything there isn't fetched, pushed or committed
reflex lane ls
```

A branch checked out here comes back as `lane-NAME/BRANCH`, to merge like a
remote's. An idle lane pauses itself after 10 minutes (only its disk costs)
and comes back in seconds; `reflex machine pause lane-NAME` pauses it now.
Follow the user's and project's instructions for running builds and tests.
Remove the lanes you made once their work is back. Ask before running
`reflex lane rm NAME --force`, which drops what's left.
