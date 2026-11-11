# Orchestrated lanes and the plan's brief: a spec

*Written 2026-11-11, from a chat in plumbbob about another developer's loop: an orchestrator that
writes no code briefs parallel builders, each owning its own files, checks what they return
against the files rather than their reports, and hands the result to a reviewer and a grader. The
claim is common and untested. Volley is the one place in the house that can test it, on a holdout
no seat sees. Its companion on plumbbob's side is `plumbbob/research/17-proof-reach-and-research.md`.
Nothing here is built or run. It waits on the headroom test's calibration
(`research/headroom-test-spec.md`). Pick it up from **State**.*

## The question

Two claims, measured apart:

1. **The arrangement.** Does splitting a task into lanes with disjoint paths, an orchestrator
   that writes no code, and a fresh reviewer, produce work that passes the holdout more often,
   or more cheaply, than one seat building the whole task?
2. **The brief.** Does a builder do better when the task arrives with a plan's per-step brief
   (the paths it owns, the file to copy the pattern from, the command that proves it) than with
   the task prompt alone? And does handing it the planning conversation as well add anything?

The second is the cheaper question, and the one plumbbob is about to bet a build on.

## What we already know

- **reckon 2 cannot answer either.** Every Claude seat, haiku at `low` included, passed all 491
  holdout cases on its first build (`seat-tournament-finding.md:34-45`). An arrangement cannot
  beat a perfect score, so these arms run only on headroom tasks, starting with V1.
- **The lanes method has been used, not measured.** The tournament itself was built by one
  orchestrator session, lanes with disjoint paths from the keyframes Map, then a fresh reviewer
  and one fix round (`seat-tournament-spec.md:325-352`). Five of seven reviews found something
  blocking, 12 blocking and 39 minor defects in all, every one under a green check
  (`headroom-test-spec.md:20-24`). That says the reviewer earns its place. It says nothing about
  whether lanes beat one seat.
- **Every call is already a fresh session** ([D2 (fresh-context)](../keyframes.md)). Only the
  workspace, the feedback, and failed check output carry over. So "plan in the same session, or
  execute in a fresh one" becomes, inside volley, "does the builder receive the planning
  conversation, or only its brief?"
- **Decomposing belongs above volley** (`specialist-seats-and-equilibrium.md:13-16`). An
  orchestrator that splits a task is a planner, so arm B is built outside the seat loop, not as a
  new seat.

## The arms

| Arm | What runs | How it is expressed |
| --- | --- | --- |
| **A** control | the default loop, the task prompt alone | the base config |
| **C** brief | the default loop, the task prompt plus a pinned brief | a task variant: `prompt.md` with `brief.md` appended |
| **C+** brief and transcript | as C, plus the planning conversation that produced the brief | a task variant |
| **B** lanes | an orchestrator splits the brief's steps into lanes by disjoint seam, runs one volley run per lane, checks each lane's diff against its seam and its proof, merges, then one fresh reviewer and one fix round | a driver-level runner, not a config overlay |

The brief is written once per task, by a plumbbob plan against the seed, and pinned in the task
folder beside `prompt.md`. Every C, C+ and B run reads the same bytes. One step of it looks like
this:

```md
3. [ ] feat(acp): resume a lean run as lean
   - seam: `src/acp/resume.ts`, `src/__tests__/resume.test.ts`
   - like: `src/acp/start.ts`
   - proof: `pnpm vitest run resume` passes; a resumed lean run reports `lean: true`
```

## What "good" means here

The tournament's measures, unchanged: trusted pass rate on the holdout, false pass rate (a green
visible check over a failing holdout, the defect the lanes reviews kept finding), cost per trusted
pass on the subscription meter, and wall clock. One more for B: how many lane diffs strayed
outside their seam, since a lane that strays defeats the point of lanes.

## Sizes

Three runs per arm per task. On V1 alone, A, C and C+ are nine runs on the default seat. B is
three runs once its runner exists. Calibration is the headroom test's, not this spec's.

## What each answer decides

- **C beats A** on trusted pass rate, at no more than 1.2 times the cost: plumbbob builds its
  `proof:` and `like:` lines as planned. **C ties A**: plumbbob still builds `proof:`, which is
  worth having for the checkpoint alone, and treats `like:` as advice with no claim on quality.
- **C+ beats C**: the transcript carries something the brief lost, and plumbbob's brief should
  say what. **C+ ties C**: a fresh context with the brief is enough, as D2 bets.
- **B beats C** at no more than 1.5 times the cost: fascicle gets a lanes example and runciter's
  scheduler uses lanes by seam. **B ties or loses to C**: the reviewer is the part worth keeping,
  and it already exists as a seat.

## Method

The headroom test's: built-in sub-agents gated by checkride and keyframes, as the tournament was
built. A and the two C arms need no code in volley: two task variants and a pinned brief. B needs a
runner in the gauntlet driver (`driver lanes`): read the brief, group steps by disjoint seam, run
`volley run` per lane in its own clone, check each lane's diff against its seam and its proof
command, merge, review, fix once. The runner touches nothing a `claude_cli` builder sees
([C4 (claude-arm-unchanged)](../keyframes.md)), and no lane, reviewer or brief sees the holdout
([C12 (hidden-holdout)](../keyframes.md)).

## Authority and stops

Stop before B's runner is built, with A, C and C+ scored, and wait for Rob's word. Stop if any
run would cross the meter ceiling the tournament set.

## Open questions

1. **Can a seat on another provider be scored?** Builders other than `claude_cli` run in the
   Docker sandbox, and the holdout is refused inside it (`seat-tournament-spec.md:454`), so today
   only `claude_cli` builders can be scored here. The brief question does not depend on the
   provider, and plumbbob wants its answer to hold for Ollama and OpenRouter seats too. Lean:
   score after the sandboxed build exits, on the host, against an export of the workspace, so
   the holdout never enters the sandbox; that needs its own look at C12 before anything is built.
2. **Who writes the brief?** A brief written by the strongest model flatters arm C. Lean: the
   default seat writes it through `/plumbbob:plan`, and the brief's author is recorded beside it.

## State

- **2026-11-11.** Spec written. Nothing built or run. Waiting on V1's `calibration.md` and on
  Rob's read of this spec.

## Deferred

- More than one task. Each headroom task added later gets the same three cheap arms first.
- `--builders N` on one task (`effort-ladder-and-ensemble.md:44-69`), which asks a different
  question: many attempts at one thing, not one attempt split in parts.
