# A finder and a judge: a plan

*Written 2026-11-22, after `research/detection-by-kind-plan.md`. That plan found that repair is
reliable (24 of 28 blocked defects gone after one fix round) and that the critic is what fails:
one seat is asked both to find problems and to decide when the work is done. A lenient one
approves nearly everything; an adversarial one never approves, and about 7 in 10 of its required
changes match no holdout case. Rob's word, 2026-11-22: "yes let's do builder => finder => judge
=> loop", with two ideas of his own: prep work that gives the judge a different reading of the
task (keyframes-style acceptance items), and memory across iterations. The rules below are fixed
before any run. Pick it up from **State**.*

## The question

Does splitting the critic in two make the volley worth its cost? A **finder** looks for defects
and has no verdict. A **judge** adds no findings: it decides which of the finder's the task
requires fixing, and approves when none do. And does the judge do better with an **acceptance
sheet**, written from the task before any code exists?

## The seats

All outside volley, run by the gauntlet's driver, so nothing in volley changes
([C4 (claude-arm-unchanged)](../keyframes.md)) and volley's critic stays as it is
([C1 (read-only-critic)](../keyframes.md)). No seat sees a holdout
([C12 (hidden-holdout)](../keyframes.md)).

| Seat | What it is | Prompt |
|---|---|---|
| Finder | The reviews already on disk: break-it on opus `high` (read-only) and the prober on opus `high` | Pinned, unchanged |
| Prep | One read-only session per task in a seed clone, opus `high`. It sees the task's prompt and criteria and the seed, as a builder does. It writes an acceptance sheet: scenarios and constraints as observable outcomes, in keyframes form (S and C items) | Written blind, from one sentence |
| Judge | One read-only session per finder review, opus `high`, in a copy of the build. It gets the task's prompt and criteria, the finder's review, and in one arm the acceptance sheet | Written blind, from one sentence |
| Fixer | One plain sonnet session, as in `vt probe fix` | The driver's, unchanged |

The two new prompts are each written by an agent that has seen no task, holdout or finding. It
gets volley's `reviewer.md` and `harness_append.md` from the pinned build, for register, and
one sentence:

- **Prep:** "before any implementation exists, turn a task into a short list of acceptance
  scenarios and constraints, each an observable outcome that could be checked, in keyframes
  form".
- **Judge:** "a judge that is given a reviewer's findings on a change and decides which of them
  the task requires to be fixed before the change is accepted; it adds no findings of its own,
  checks each one it keeps against the change, and approves when none qualify".

The orchestrator writes neither prompt, and no holdout case.

## Stage P, the acceptance sheet, from two prep sessions

One prep session for V1 and one for V2. Then, with no model seat: an agent that sees the sheet
and the case definitions, and no build or review, says for each defect family whether some item
of the sheet, checked honestly against a build that has the defect, would fail. That is the
tester-coverage question of `research/critic-replay-v1-plan.md`, step 4.

**Reported, no rule:** families covered, of each task's, and by kind. This says whether prep can
see what builders miss, before anything rests on it.

## Stage J1, the judge on reviews already on disk

**Inputs:** the counted finder reviews with ground truth: V1 break-it opus (23) and prober opus
(21) from the replay and the probe; V2 break-it opus (6), prober opus (6) and the missing-thing
reviewer (6). 62 reviews.

**Arms**, one judge session per review per arm:

| Arm | The judge is given |
|---|---|
| J-task | the task's prompt and criteria, and the finder's review |
| J-sheet | the same, and the task's acceptance sheet from stage P |

**Read blind**, as in detection-by-kind: each judge output under an opaque id, by an agent that
knows neither arm nor build. Per finding of the finder's review, it records whether the judge
keeps it as required. The earlier classifications say which findings are real (match a holdout
case of a family the build has) and which are noise (match no case).

**Measured, per arm:**
- **Real kept:** of the real defects the finder blocked on, the share the judge keeps.
- **Promoted:** of the real defects the finder named but didn't block on (the leak, 9 of break-it
  opus's 13 namings), the share the judge makes required.
- **Noise dropped:** of the finder's required changes that match no case, the share the judge
  drops.
- **Approvals:** how many reviews the judge turns into an approval, and how many of those builds
  had a real defect the finder had blocked on. The V1 fix-round control (one case failing) is
  shown by itself.

**The rule, fixed now**, per arm:
- **The judge works** if real kept is at least 3 of 4 and noise dropped at least 1 of 2.
- **It doesn't** if real kept is under 1 of 2, or noise dropped under 1 in 5.
- **Between**: reported, not called.
- **The sheet helps** if J-sheet's real kept plus promoted, as one count over the same reviews,
  is higher than J-task's by at least 1 in 10 of the real defects, with noise dropped no lower
  by more than 1 in 10. Otherwise it is reported as level or worse.

A held session is shown to Rob and left out of both arms' counts for that review.

## Stage J2, the loop: finder, judge, fixer, with a ledger

Only if a J1 arm works. On V2's six subjects, the better J1 arm, with break-it opus as the
finder (it is read-only, so it fits C1):

1. Round 1: the judge's output from J1 goes to one fixer session, in a fresh copy. Then the check
   and the holdout.
2. Round 2: a new finder review of the fixed build, then the judge, which is also given the
   **ledger**: every finding it kept in earlier rounds, and whether the finder still reports it.
   Then the fixer, unless the judge approves.
3. At most three rounds. A subject ends when the judge approves.

**Measured, per subject:** holdout cases failing at the start and after each round, cases fixed
and broken, the round the judge approved at, cost and time by seat.

**The rules, fixed now.** A subject's **gain** is the cases fixed less the cases broken, at the
end, with a red check counted as no gain, as in `research/v2-prober-plan.md`.

- **The judged loop helps** if its gain is greater than the unjudged fix round's from the same
  finder (`vt2/compare-final.md`, `replay:b-opus`) on at least 5 of the 6 subjects. It
  **doesn't** if on 2 or fewer. Between is reported.
- **It stops well** if the judge approves, before the third round ends, at least 4 of the 6.
- **It does no harm** if no subject ends with a case broken.

If V2's builds leave too little to fix to tell (fewer than 4 subjects with a real defect the
finder named), the loop runs on V1's first eight replay subjects by number as well, under the
same rules.

## Stage H, a person's reading of the "noise"

Added 2026-11-22, on Rob's word ("ok"), after J1. The judge keeps about 4 in 5 of the finder's
required changes that match no holdout case, and confirms each one in the files. So either the
holdout under-measures, or the finder and the judge share an agreeable bias. No model can settle
that, so Rob does.

**The sample.** 20 findings, each one judge decision line from the j-task arm. Each is marked
required and covers at least one finder required change that matches no case, and none that
matches a real defect. They are spread over the finders: V1 break-it opus 7, V1 prober opus 7,
and V2 break-it opus, prober opus and missing-opus 2 each. Within each group, they are the lines
with the lowest sha256 of `fj-h|<judge review id>|<line>`. Each is shown with the task's name,
the finder's words and the judge's line, and nothing of the reviewer, the build or its score.

**Rob rates each:** real and worth fixing, real but trivial, or not real.

**The rule, fixed now:**
- **The holdout under-measures** if at least 12 of 20 are rated real and worth fixing.
- **The critics share an agreeable bias** if at least 12 of 20 are rated real but trivial, or
  not real.
- **Otherwise: mixed**, reported and not called.

## What this doesn't do

- No change to volley. If the loop helps, a finder seat, a judge seat and a ledger shown to the
  critic are changes to [D2 (fresh-context)](../keyframes.md) and
  [D3 (pluggable-critic)](../keyframes.md), and close to idea I1 (required-findings): Rob's to
  decide.
- No red tests from the sheet, and no `intent` slot in a run's gate. `keyframes check` verifies
  that an item's `held-by` test exists, not that the test holds the item, and on V1 testers wrote
  tests that a defective build passes. Stage P says first whether the sheet sees the defects.
- No local builders.

## Held

- Commits on `seat-tournament` and on the gauntlet's `main` only. Nothing on volley's `main`; no
  edit to `keyframes.md`. Files staged by name; `.claude/settings.json` never staged. New files
  only under `scratch/tournament/`, `~/.local/state/volley/` and the gauntlet.
- Seats on `claude_cli` under the subscription, never OpenRouter, at most three at once, one
  driver config at a time, under the guard. Disk floor 30 GiB. Long runs under `caffeinate -i`.
- Sub-agents on Opus 5.5 through workflows of under 10 agents. Classification blind, quotes
  checked by script, each table verified by a second agent from the raw files.
- An audit hold is shown to Rob, and never rerun or counted without his word.

## State

- **2026-11-22.** Plan written, rules fixed. Next: the two blind prompts and the driver's
  `vt prep` and `vt judge`, reviewed before any seat runs. Then a stop for Rob, with the pinned
  prompts and what stages P and J1 cost.
- **2026-11-22, the prompts are pinned and the driver is ready; stopped for Rob before any
  seat.** `gauntlet/volley-tasks/critics/prep.md` (50 lines, sha256 `bbc25476…e0c414`) and
  `judge.md` (51 lines, sha256 `3c5518b1…40ff24`), each by a blind opus author at `high`. Neither
  names a holdout, a leak, a hidden test or a task defect. **A departure from "one sentence":**
  each author also got a context paragraph from the orchestrator: where the seat runs, what it
  is handed (for the judge: sometimes a sheet, sometimes a ledger), the output format, and for
  prep the keyframes item syntax. It held nothing of any task. The review caught that the records
  listed only the sentence; `prep.json` and `judge.json` now carry the paragraph as `context`.
  The driver has `vt prep`, `vt judge` and a `judge:<arm>:<source>` fix source (gauntlet
  `493acf9`). The review and a commit security check found four problems, all fixed in
  `fbbf13b` (driver tests 328 of 328): the read-only seats had the prober's relaxed audit, so a
  read through `../..` went unflagged; the ledger wasn't scanned for hidden names; a build's
  changed `.claude/` could load a hook into a judge's session (a pair whose `.claude/` differs
  from the seed's is now refused, and 0 of the 30 real subjects differ); and the author records.
  Not built yet, and needed for J2's later rounds: a fixed build as a subject for the next
  finder review. Planned sessions: stage P 2, stage J1 124 (V1 88, V2 36).
- **2026-11-22, Rob's word: "do them all".** Stages P and J1 on both tasks, one config at a time:
  V2 (prep, then judge), then V1 (prep, then judge), under `caffeinate`.
- **2026-11-22, both sheets are in; a harness bug stopped the judge runs, and is fixed.** The
  sheets: V2 has 10 scenarios and 6 constraints ($0.48, 56 s), V1 12 and 6 ($0.34, 52 s), in
  `vt*/prep/sheet.md`. Both judge runs stopped themselves after 3 errors in a row: 11 of 30
  sessions on V2 and 3 of 10 on V1 ended "exit 0 with no result event". All rate-limit events
  were `allowed`. **The cause was the driver, not the sessions.** Each failed stream copy stops
  at or just under 64 KiB (six are exactly 65,536 bytes), and the CLI's own transcript of a
  failed session shows it finished with a full answer. The child wrote its stdout to a pipe,
  the driver's reader fell behind, and the tail was lost when the child exited. The driver now
  gives the child a file for stdout and reads it as it grows (gauntlet `f55a33c`, driver tests
  333 of 333; the new test reproduced the loss before the fix). The same fix covers the probe,
  fix and plain sessions. The two lone errors seen earlier (p-sonnet s04, a V1 fix) were likely
  this bug too. Errored pairs, which are not audit holds, are rerun with the new
  `--rerun-errored`, which keeps the old attempt ids in each record.
- **2026-11-22, stages P and J1 done: the judge is "between" on both arms; J2 doesn't run.**
  All 124 judge sessions were counted (0 held, 0 errors after the fix). They were read blind by
  three readers under new opaque ids, with 1026 of 1026 quotes verbatim. The verifier rebuilt
  every count and call from the raw files and agreed with 78 of 79 hand calls. Its one difference
  moves j-sheet's noise dropped from 40 to 41 and no call (`dbk/fj/tables/`).

  | | j-task | j-sheet |
  |---|---|---|
  | Real kept | 86 of 94 | 81 of 94 |
  | Promoted (real defects named as minor, made required) | 0 of 18 | 0 of 18 |
  | Noise dropped | 33 of 152 | 40 of 152 |
  | Approvals | 4 of 62 (2 on a build with a real blocked defect) | 4 of 62 (1) |
  | Call | between | between |

  - **The judge keeps nearly everything.** It keeps the real defects (91%) but drops only about
    1 in 5 of the changes that match no holdout case. It confirms them in the files and ties them
    to the task, and it never made the leak required where the finder had called it minor (0 of
    11). j-task's noise dropped is 2 changes over the 1-in-5 line.
  - **The sheet: level or worse.** j-sheet keeps 5 fewer real defects: the leak 31 of 40 against
    40 of 40, and B20 8 of 11 against 11 of 11. It keeps more of V2's (13 of 14 against 6 of 14,
    mostly B16). It drops 7 more noise changes.
  - **Stage P coverage, no rule:** the sheets fully cover 6 of 19 families and partly cover 11.
    They cover 4 of 5 `stated` families and 0 of 7 `parser` ones fully, and they miss F05 (the
    billing warning) and B20.
  - **The plan stops here.** J2 runs only if a J1 arm works, and neither does. Cost per judge
    session is in `dbk/fj/tables/tables.md`.
- **2026-11-22, stage H's sheet is ready for Rob.** `dbk/fj/stage-h.md`, 20 findings, by
  `dbk/scripts/fj_h_sample.mjs` (the key in `dbk/fj-key/stage-h-key.json`). The pools of
  findings that qualify: V1 break-it 14, V1 prober 9, V2 break-it 7, V2 prober 9, V2
  missing-thing 2. The sheet names no reviewer and no build.
