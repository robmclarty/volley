# Does volley help a local builder? Quick signals first

**17 December update.** For the current commands, isolation requirements, cost and
what has actually run, see [screen readiness](quick-signal-readiness.md) and
[cold-turn reconciliation](cold-turn-reconciliation.md). The original plan and
thresholds follow. Its commands predate the exclusive and live switches.

*Written 2026-12-07, after Rob turned down the five-to-nine-night `volley-local-eval-plan.md`. This
replaces that plan for now; it stays the reference for arms, lockdown and scoring, and a promising
signal here graduates to it. Twelve micro tasks, one run per task per arm, a 20-minute cap. Tasks
and runner are built and dry-run; nothing has run against a model. Pick it up from **State**.*

## The question, and what prior data predicts

On Claude, volley adds no accuracy over a bare `claude -p` (`loop-value-finding.md`). Its last
claim is for a small local builder ([D16 (larger-model-lays-out-the-work)](../keyframes.md),
[S4 (local-builder)](../keyframes.md)). Does opus laying out steps and probing make qwen3.8 27B's
repairs better on a hidden holdout, and does one opus probe plus one local fix, alone, raise a bare
local build's score? The priors are thin: one T1 bare run that died on a stream timeout (442/491)
and one arm_d replay on it ($1.58 probe, 107 min fix, 442 to 489). Micro tasks are single defects
that fit 32k with reading, so bare should do better than on T1. Predictions: bare fully fixes
about half the tasks; m05, m09, m10 and m12 mostly tie; steps+probe wins 3 to 6 tasks (**flat**)
and hits the cap on several; the replay gains on at least half the bare builds that missed.

## The tasks

Single-patch repairs of reckon 2 in `code/gauntlet/micro/`, one user report each (symptom and
example, never the cause or a spec section), validated with no model; every seed is green on
`node --test`. Hidden = hand-written + differential cases the seed fails, of 491. m01 and m02
share many hidden cases. Five guard cases per task catch a careless fix nearby.

| id | kind | hidden | id | kind | hidden |
|---|---|---|---|---|---|
| m01 | amount maths | 22+1 | m07 | parsing | 5+30 |
| m02 | amount maths, across modules | 14+17 | m08 | parsing / regression | 4+27 |
| m03 | errors | 9+5 | m09 | across modules (cli) | 3+1 |
| m04 | errors | 9+3 | m10 | across modules (cli) | 3+5 |
| m05 | errors / options | 3+2 | m11 | ledger | 4+14 |
| m06 | parsing | 1+31 | m12 | prices | 3+6 |

## The two comparisons

1. **Arms.** *Bare*: the local builder alone (`--critic none --verify never`, up to 10
   iterations). *Steps+probe*: opus lays out the work (`--lean --spec --steps`) and probes
   (`--verify always`, opus in every Claude seat, subscription login); the local model builds
   and fixes (3 iterations, `--max-cost-usd 4`; a stop there, exit 7, is called out in the
   report). Both arms trim the builder's history at 28k tokens so a run stays inside 32k.
2. **Replay, probe then fix only.** On each frozen bare build that missed hidden cases, a fresh
   opus session on the host, under a Seatbelt profile of its own, tries to break it and changes
   nothing (the frozen build is copied back in any case), then one local fix session gets the
   report, then a rescore (`arm_d.sh` as a stage). With `--control`, the same fix session also
   runs on the same frozen build with no report, so a gain can be laid on the probe and not on
   one more local session.

Hidden material is locked outside volley: the runner copies the scorer, `chmod 000`s the gauntlet
(except `driver/`), `scratch/`, `code/reckon`, `/tmp/microtask-scan`, volley's `research/`, the
other tasks' seeds, inputs and prompts, the other runs and what earlier runs left in `/tmp`, and
preflights that a read of each fails from the host and under every profile a run uses. The bare
and fix profiles also deny the whole gauntlet, private memory and other sessions' temp folders;
the probe's denies volley, the gauntlet, scratch and the volley sessions' transcripts. Seats get
an allowlisted environment (no API key, no SSH agent, no Claude session pointers) and a TMPDIR
of their own; builds are scored on a copy under Seatbelt. **Start the runs from a plain
terminal**: the driver refuses a live run inside a Claude Code session. While a run holds the
lock, `scratch/`, the gauntlet, `code/reckon` and volley's `research/` are unreadable to every
other session too. A Claude usage-limit stop (`rejected`, not a warning) is an infrastructure
failure: wait (not counted), resume once. So is an exit outside 0, 2, 4, 7, 8, 9 and the cap (an
Ollama hiccup is exit 3), or a run with no `run_end` or no builder turn. A run whose lock was
changed or whose text names hidden material is set apart, not counted. `micro restore` unlocks
after a crash; Ctrl-C stops the run in flight before it unlocks.

## Commands (from `code/gauntlet`)

```
node driver/cli.mjs micro run --arms bare,steps-probe --cap-min 20 [--tasks m01,m02]
node driver/cli.mjs micro replay --cap-min 20 --control
node driver/cli.mjs micro report      # tables, verdicts, guards, the "now" metrics
```

## Signal, time and spend

The higher holdout score wins a task; equal scores tie. **Promising**: steps+probe wins 8 or more
tasks (a count). **Flat**: under 8 wins, wins and losses within two. **Worse**: bare wins three
or more tasks more than it loses. The replay is promising if it gains on at least half the missed
builds and breaks no guard (the report reads the guard cases off each score log); the control's
score sits beside each replay. Expect many full-marks ties (bare solved m09 491/491 in 3 minutes
on the smoke run): with fewer than 8 non-tied tasks the arms' line can't be reached, and the
report says so. Each run also reports the "now" columns of `assay-metrics.md` and
where the cap fired. Time: about 6 to 10 hours for all 36 runs, 13 at worst, in sittings via
`--tasks`. Spend (list-price estimates, subscription login): about $15 to $40 in all.
A promising result goes to the detailed eval: more runs per cell, T1 and T2, and the long plan's
decision rules. Flat or worse is written up as a finding, and the long plan stays shelved.

## Open, for Rob

- **Steps sized for 32k**, with help against re-reading, is a change under `src/`. Run these arms
  on today's steps first as the baseline, then the change as a third arm? This plan assumes so.
- **`/tmp/microtask-scan`** names hidden case ids. It is locked during runs; delete it?

- **Cold turns** (`assay-metrics.md`): the runner now takes the prefill time of the tokens added
  since the previous turn off the first-token time before comparing with a prefill of the
  earlier part; the doc's whole-request rule flagged every turn that adds a big read to a short
  history (the smoke run's turn 2). Change the doc's definition to match?
- **Seed hints**, left as they are: m01's `divideHalfEven` names the rule, and m04 and m12 leave a
  parameter unused. They come from the gauntlet patches; changing them means new patches and a
  new validation. Four prompts were softened instead (m06, m09, m11, m12: a sentence that pointed
  at the cause is gone).
- **Steps-probe's seats are less held than the others.** Volley's own profile holds its builder's
  shell but leaves `/private/tmp/claude-<uid>` readable, and its opus seats run unheld on the
  host, so they could read the volley sessions' transcripts under `~/.claude/projects`. The
  chmod lock does not cover those (live sessions use them). Close other volley sessions during
  runs, or accept it; the audit would show a seat naming hidden material.

## State

- **2026-12-07.** Tasks built and validated; `micro` runner built (368/368 driver tests), dry-run
  clean for all 36 runs. Nothing run against a model. Next: Rob's answers, then `micro run`.
- **2026-12-07, later.** Smoke run: bare on m09 scored 491/491 (from 487) in 3 minutes, 8 turns,
  peak 15.4k tokens. A review then closed the leaks it found (other seeds readable, the whole
  environment passed to seats, an unheld probe, Ctrl-C leaving the lock off mid-run) and fixed
  usage-limit and infra classification, guards, cold turns and the replay's git. 383/383 driver
  tests; dry runs clean for all 24 arm runs and all 24 replay and control runs. The m09 bare
  record predates the softened prompt and the 28k trim, so the full run does it again. Next:
  the full run from a plain terminal.
