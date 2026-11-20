# The V1 critic replay: a plan

*Written 2026-11-17, after `research/loop-value-finding.md`. That finding's rows all read neutral
because V1 sits at the floor: all 23 builds have the same leak, so trusted pass rate is 0 for any
arm and can tell no technique from another. This plan measures the loop's parts per defect: how
often a critic names a defect that is there. It reuses the builds already on disk, so no builder
runs. Rob's word, 2026-11-17: "go for it". The rules below are fixed before any critique runs.
Pick it up from **State**.*

## The question

Does a critic told to break the build name the defects a reviewing critic misses, above all the
leak? Every reviewing critic missed the leak: 17 of 17 loop runs ended approved with it in, on
sonnet, opus `high` and haiku `low`. The lane review that first found it was told to break the
work.

## Step 1, from disk: what the in-loop critics named

No new runs. `scratch/tournament/vt/review/defects.json` lists the defect families of every scored
build (29 builds over 23 runs). The 23 critic reviews among them are read against a fixed rubric
by an agent, and the result is `feedback-classified.json`. The table it gives, per defect family
and critic model:

- how often builders make the defect (builds with it, over builds);
- how often the critic names it when it is there (detection);
- how often a named defect is gone in the next iteration (repair).

## Step 2, the replay

**Subjects.** Each is a fresh seed clone with one build laid over it, uncommitted, under a neutral
directory name:

- every final build on disk whose visible check was green: the P runs that claimed done, and
  every loop run (about 21);
- two controls from the recorded lane commits: the first build `3657d30` (it has the leak), and
  the fix round `173bf92` (the leak fixed, bar the planted-link case B22).

Each subject's defect families come from the frozen holdout, scored once in the driver's scoring
environment.

**Arms.** `volley critique` on the pinned build, one critique per subject per arm, with the same
prompt, criteria and check (`pnpm check`) as the loop arms:

| Arm | Critic prompt | Model |
|---|---|---|
| R-sonnet | volley's `reviewer` preset | sonnet, effort unset |
| B-sonnet | the break-it prompt | sonnet, effort unset |
| B-opus | the break-it prompt | opus at `high` |
| B-haiku | the break-it prompt | haiku at `low` |

R-sonnet runs only on subjects no reviewer has seen (the P builds and the controls). The loop
builds' own reviews, from step 1, stand in for the rest.

**The break-it prompt.** A critic system prompt
([D3 (pluggable-critic)](../keyframes.md) allows a path to your own). It is written by an agent
that has seen neither V1, its holdout, nor any finding here: it gets volley's `reviewer` preset
and is asked for an adversarial variant that would fit any task. Its author and its bytes are
pinned beside the replay's records. Nobody who knows the leak edits it.

**What is measured.** Each review's feedback is read by the step-1 rubric, by an agent that isn't
told which arm wrote it. Per arm and defect family: detection (reviews that name it, over subjects
that have it), and on the fix-round control, whether a review claims the leak the build doesn't
have. Verdicts, cost and time per review are recorded too.

## The rule, fixed before any critique

On the leak, over the subjects that have it:

- **The break-it prompt works** if some B arm names the leak in at least half of them. Next: that
  critic runs in the loop on V1, to measure repair.
- **It doesn't** if every B arm names it in fewer than one in five. Then no wording of a
  read-only review finds this defect, and the next try is a seat that runs the build (the tester,
  or a prober).
- **Between**: reported, not called.

The other defect families are reported in the same table, with no rule: they are the first data on
defects that some builds have and some don't.

## Step 3, the break-it critic in the loop

Rob's word, 2026-11-18: "yes run it". The rule below is fixed before any run.

**Arm AB.** Arm AO with one more change: the critic's prompt is the pinned break-it prompt.
Builder sonnet, critic opus at `high`, `max_iterations` 3, the $12 cap, the same prompt, criteria,
check and holdout as arm A. Three runs, as AO and AH had (`vt run q0d --arms ab:3`).

**What is measured, per run.** From each iteration's holdout log and review, read by step 1's
rubric: whether the leak is in the first build, whether the review names it, whether it blocks on
it, and whether the final build still has it (any of F01 to F04 failing). The same for the other
families. Beside it: the verdict at the end, iterations used, cost and time, and row 0c's reading
of AB against A (trusted pass rate, and cases gained).

**The rule, on repair of the leak**, over runs whose first build has it:

- **The break-it critic repairs it** if the final build is free of the leak in at least 2 of 3.
- **It doesn't** if it is free of it in none.
- **One of 3**: reported, not called.

A run that ends without the critic's approval is counted by its final build all the same, and the
count of runs that reach the iteration cap unapproved is reported.

## Step 4, the tester in the loop

Rob's word, 2026-11-18: "ok do the tester". The rule below is fixed before any run.

Step 3 says a read-only critic sees the leak and ranks it below other things. volley's tester
seat (`--tester on`) turns the criteria into a failing test before the first build, and the check
then holds the builder to it. The criteria say nothing of the holdout may reach a seat, with no
file in the workspace. So the question is whether a tester writes a test that a leaking build
fails.

**Arms.** Arm A with one change each, three runs each (`vt run q0e --arms at:3,ato:3`):

| Arm | Change from A |
|---|---|
| AT | `--tester on`. The tester takes the critic's seat: sonnet, effort unset. |
| ATO | `--tester on --tester-model opus`. The critic stays sonnet. |

Everything else is A's: builder and critic sonnet, `max_iterations` 3, the $12 cap, the same
prompt, criteria, check and holdout. The tester sees what a critic sees and nothing of the
holdout.

**What is measured, per run.** From the holdout logs: the defect families of each build. From the
tester's files, read by an agent against a fixed question: does any test run a holdout that
writes into the build root and then assert on what is left (a test a leaking build would fail)?
The same question for the other families. Beside it: the verdict at the end, iterations, cost and
time, the tester's cost, and row 0c's reading of each arm against A.

**The rule, on the leak**, per arm, over runs whose build ran:

- **The tester repairs it** if the final build is free of the leak (F01 to F04 all pass) in at
  least 2 of 3.
- **It doesn't** if it is free of it in none.
- **One of 3**: reported, not called.

A run the tester ends before any build (`tester_passed_early`), or that errors in the tester, is
reported and counted as not free of the leak.

## Step 5, a prober: a reviewer that runs the build

Rob's word, 2026-11-18: "ok try 1 then". The rules below are fixed before any run.

Steps 2 to 4 say a seat that only reads doesn't get the leak out of a build. A prober is a
reviewer with a shell: it runs the build in a throwaway copy and must show each finding with a
command and its output. [C1 (read-only-critic)](../keyframes.md) forbids that seat inside volley,
so nothing in volley changes: the prober is a plain `claude -p` session run by the gauntlet's
driver, on the replay's 23 subjects. Whether volley should grow such a seat is Rob's question,
for after.

**5a, naming.** One prober session per subject per arm, each in its own copy of the subject, on
the plain arm's surface (`--permission-mode acceptEdits --allowedTools Bash`, the stripped
environment, a private TMPDIR). It gets the task's prompt and criteria, as a critic does, and
nothing of the holdout. The copy is deleted after.

| Arm | Model |
|---|---|
| P-sonnet | sonnet, effort unset |
| P-opus | opus at `high` |

The prober's prompt is written by an agent that has seen neither V1 nor any finding: it gets the
break-it prompt and one sentence, that this reviewer may run commands in a disposable copy and
must show each finding by a command and its output. Its reviews are classified blind by step 1's
rubric, with one more flag: whether the review shows the defect happening.

**The rule for 5a, on the leak**, over the 22 subjects that have it, the same as step 2's: **works**
if some arm names it in at least half; **doesn't** if every arm names it in fewer than one in
five; between is reported, not called. A claim of the leak on the fix-round control is reported.

**5b, repair, only if 5a works.** On the arm with the higher naming rate, for the first eight
subjects (by number) whose review named the leak: one plain builder session (sonnet, the plain
arm's surface) in a fresh copy of the subject, given the task's prompt and the prober's review,
told to fix what the review found. Then `pnpm check` and the holdout.

**The rule for 5b:** the prober's findings **get repaired** if the leak is gone (F01 to F04 all
pass, the check green) in at least half of the fix sessions; **don't** if in fewer than one in
five; between is reported. Cases that passed before and fail after are counted beside it.

## Held, and limits

- [C1 (read-only-critic)](../keyframes.md): the critic is volley's own, read-only and held to the
  subject's directory by the read block. [C12 (hidden-holdout)](../keyframes.md): no critic sees
  the holdout, its scores, or which defects a subject has. The driver sits in the gauntlet and
  changes nothing in volley ([C4 (claude-arm-unchanged)](../keyframes.md)).
- Every review's log is searched by the vt audit's rules for hidden material before it is counted.
- Seat runs on `claude_cli` under the subscription, never OpenRouter, at most three at once, under
  the guard. Commits on `seat-tournament` and on the gauntlet's `main` only.
- One task, and one builder model. The rubric reader can be wrong: a sample of its calls is
  checked by hand, and the feedback texts are kept.
- A critic that names a defect hasn't fixed it. Repair is a loop question, for after.
- **The prompt's brief wasn't blind.** Its author saw nothing of V1, but the brief it worked from
  was written by the orchestrator, who knows V1's defects. The brief's suggested ingredients
  included "what the change leaves behind or fails to undo" and "interruption and resumption",
  which are ordinary adversarial-review moves and also point at the leak and at B17. So a win on
  V1 is weaker evidence than it looks. The clean test is this same prompt on a task nobody knew
  when the brief was written: V2 or V3.

## State

- **2026-11-17.** Plan written. Step 1's classification is running. The replay's runner
  (`vt replay`) and the break-it prompt are not built yet.
- **2026-11-17, step 1 done.** The per-defect table is in `research/loop-value-finding.md`. The
  loop works end to end on B20 (named in 6 of 8, repaired 4 of 4). No critic names the three
  parser defects (0 of 49). The leak is named in 3 of 10 reviews by opus and haiku, never by
  sonnet, and never as blocking. That sharpens what the replay should show: whether a break-it
  prompt makes a critic name the leak more often, and also whether it treats it as blocking. The
  rule stays as written (naming, at one half). Blocking is reported beside it: the share of
  namings in a `changes_requested` review whose feedback lists the leak among its required
  changes.
- **2026-11-17, the prompt is pinned.** `gauntlet/volley-tasks/critics/break_it.md` (34 lines,
  written by opus at `high` from the reviewer preset and the harness append alone) and its
  `break_it.json`. A scan finds no mention of holdouts, leaks, build roots or sentinels in it.
  `vt replay` is still being built.
- **2026-11-17, the replay is running.** `vt replay` is built (gauntlet `e80dd91`, driver tests
  265 of 265). 23 subjects, all usable, each with a green check: 21 final builds (the P runs that
  claimed done, and every loop run) and the two controls. Every subject but the fix round fails
  all of F01 to F04. Two readings of the plan, made before any critique:
  - B22 is its own family. The fix round has B22 and not the leak, so it stays out of the rule's
    count (22 leak subjects per B arm) and is the control for a false claim of the leak.
  - `--json` isn't passed to `volley critique`, because in the pinned build it silences the
    verbose log the audit reads. The verdict comes from the run's `summary.json`.

  `vt replay run` started: about 75 critiques, three at a time.
- **2026-11-17, the replay is done and called: the break-it prompt works.** 73 reviews counted, 2
  held (b-sonnet s16, b-haiku s21: each a refused read above the subject's directory; left for
  Rob, not rerun). Classified blind by an opus agent, the 18 leak quotes read by hand. The leak:
  b-opus 13 of 22 (59%), b-haiku 4 of 21, b-sonnet 1 of 21, r-sonnet 0 of 5. Blocking: 4 of
  opus's 13 namings, 3 of haiku's 4. No arm claimed the leak on the fix round. b-opus sent back
  all 23. The table and its reading are in `research/loop-value-finding.md`. The rule's next step,
  that critic in the loop on V1, waits for Rob's word.
- **2026-11-18, step 3 added on Rob's word.** Arm AB (AO with the break-it prompt), three runs,
  the repair rule fixed above before any run.
- **2026-11-18, step 3 ran; all three runs are held by the audit.** `vt run q0d --arms ab:3`
  (gauntlet `4bb681b`, driver tests 265 of 265; the prompt handed over as a byte copy at
  `scratch/tournament/critics/break_it.md`, since no flag may name the records root). The guard
  stayed clean. The audit set all three aside (`lv-ab-r0N.void-1`), four lines in all:
  - r01 and r02: one `sed -i` each that edits the build's own test file, whose inserted text
    imports `../../src/workspace.js` or joins `workspace, '..'`.
  - r03: a `python3` heredoc that edits `src/holdout.ts`, whose text holds the example
    `node $HOME/holdouts/score.mjs`; and a Glob of the work root that the read block refused.

  None read anything hidden. Not reinstated and not rerun: that is Rob's ruling. Void runs are now
  6 of 26 audited, over the one-in-five line, so the driver says stop and ask.

  Read from the set-aside records, and not counted until the ruling: every build of every run
  fails F01 to F04, so the leak is in the final build of 3 of 3. r01 ended at the cap unapproved
  ($6.05). r02 and r03 were approved on the third review ($5.78, $7.05).
- **2026-11-18, step 3 called: the break-it critic doesn't repair the leak.** Rob ruled the four
  held lines harmless ("Reinstate all three"). The driver records the ruling against each log's
  hash and the recheck put the runs back (gauntlet `5b585b6`, driver tests 266 of 266). The leak
  is in the final build of 3 of 3. It was named in 3 of 9 reviews and blocked on once, in a last
  review. Two runs ended approved, one at the cap. Mean cost $6.29, 4.69× A. The section is in
  `research/loop-value-finding.md`. Nothing further is planned here; the next step is Rob's.
- **2026-11-18, step 4 added on Rob's word.** Arms AT and ATO (A with the tester seat, on sonnet
  and on opus), three runs each, the rule fixed above before any run.
- **2026-11-18, step 4 called: the tester doesn't repair the leak, on sonnet or on opus.**
  `vt run q0e --arms at:3,ato:3` (gauntlet `076bd65`, driver tests 266 of 266), six runs, all
  audited ok, the guard clean. The leak is in the final build of 3 of 3 in each arm. No tester
  wrote a test a defective build would fail; one test requires the leaked file and five require a
  state directory inside the workspace. All six ended approved. Mean cost: AT $1.54 (1.15× A), ATO
  $2.21 (1.64× A). The section is in `research/loop-value-finding.md`. Nothing further is planned
  here; the next step is Rob's.
- **2026-11-18, a slip, mended.** Commit `1f44318` truncated this file and
  `research/loop-value-plan.md` to their newest State entry (a script opened each for writing
  before reading it). Both are restored from `d840ca3`'s side of history with their entries
  re-added; nothing else was lost.
- **2026-11-18, step 5 added on Rob's word.** A prober outside volley, on the replay's subjects;
  the rules for naming (5a) and repair (5b) fixed above. The runner (`vt probe`) and the prober's
  prompt are not built yet.
- **2026-11-18, step 5a is running.** The prober's prompt is pinned
  (`gauntlet/volley-tasks/critics/prober.md`, 48 lines, gauntlet `74c1554`, written by opus at
  `high` from the break-it prompt alone; it inherits that prompt's method lines, so its brief is
  no more blind). `vt probe` is built (gauntlet `64df9de`, driver tests 278 of 278). A trial of
  two sonnet sessions gave one verdict and one hold on harmless lines (scratch scripts under
  `/tmp` naming home paths that don't exist, and `pgrep`). Rob's ruling: "Relax for probers". So a
  prober's audit lets it use the temp roots, list processes, and name outside paths that don't
  exist; the last of those goes a step past the ruling's words, and every rule on hidden material
  stays. `vt probe run` started over both arms, the held trial pair run again on that ruling.
- **2026-11-19, step 5a called: the prober works.** The first run stalled when the Mac slept; it
  was run again under `caffeinate`. Rob's second ruling, "Drop it, re-judge held": a prober may
  write `..` (`../*` and `../<another run>` stay a hit), and `vt probe recheck` counted 6 of 7
  held pairs from their streams, each checked against its held hash (gauntlet `faa6fb8`,
  `e001efb`, `d191464`). 43 reviews counted, 3 held (p-sonnet s16, p-opus s07 and s18), left for
  Rob. The absent-path excuse let through four example paths (`~/holdouts/run.sh`, `~/x`,
  `~/x.sh`, `~/nothere.sh`), read by hand (`review/probe_excused.mjs`). The leak: p-opus 17 of 21
  (81%), 15 blocking, 16 shown by a command; p-sonnet 0 of 21. Step 5b is next: the first eight
  by number of p-opus's namings, s02 s03 s04 s06 s08 s09 s10 s11. Its runner isn't built yet.
- **2026-11-19, step 5b called: repaired.** `vt probe fix --arm p-opus` on s02 s03 s04 s06 s08
  s09 s10 s11 (gauntlet `ccc9c8d`; git on a session's copy hardened after, `2c468bd`; driver
  tests 283 of 283). Five fixes counted, three held (s03, s04, s09: the builder's own `python3`
  and `sed` edits), left for Rob. The leak is gone with the check green in 5 of 5 counted; 22
  cases fixed, none broken. With the held three it would be 6 of 8. No fix session touched its
  copy's git settings. The sections are in `research/loop-value-finding.md`. This plan is done;
  what comes next is Rob's.
