# Detection by defect kind: a plan

*Written 2026-11-21, after `research/loop-value-finding.md` and `research/v2-prober-plan.md`.
Whole-task tournaments cost days per data point and, on V1 and V2, gave the same few defects
over and over. This plan changes the unit: one reviewer against one kind of defect, read from
what is already on disk. Rob's brief, 2026-11-21. The rules below are fixed before any
classification or run. Pick it up from **State**.*

## The question

Two tasks gave a hypothesis, from small counts. This plan tests it, and doesn't assume it:

- **H1, repair.** When a review names a real defect as blocking, a sonnet fix round removes it.
- **H2, noticing.** Noticing is the bottleneck, and it depends on the kind of defect, not the
  technique. Defects visible by running the build are caught by a reviewer with a shell. Things
  that are missing, cross-state defects and parser edge cases are named by nobody.
- **H3, harm.** Reviewers that never approve do harm: fixes for their own concerns break working
  behaviour.
- **H4, the gate.** Plain builds often claim done with the visible check red. The loop's check
  gate stops that, and was never counted as a win.

## What is used

No builder runs. Work files go under `~/Projects/volley/scratch/tournament/dbk/`.

- **V1** (frozen `09682bcb…`): the 29 scored in-loop builds and their 23 classified reviews
  (`vt/review/defects.json`, `feedback-classified.json`), the 9 AB reviews (`ab-classified.json`),
  the 23 replay subjects and their 73 counted reviews (`vt/replay/`), the 43 counted prober
  reviews (`vt/probe/`), and the 8 prober fix rounds (`~/.local/state/volley/loop-value-probe/fix/`).
- **V2** (frozen `69a4bec8…`): the 12 plain builds (`w2`), the 6 subjects (`vt2/replay/`), their
  12 classified reviews (`vt2/review/classified.json`) and 18 fix rounds (`vt2/compare-final.md`).
- **Case definitions:** each task's `prompt.md`, `criteria.md`, `holdout/cases/`, `findings.md`
  and `rulings.md` in the gauntlet.
- **For step 4 only:** the recorded lane builds under `headroom/v1/builds` and
  `headroom/v2/builds` (V2's first build fails F01 to F05).

## Steps

### Step 1, the defect bank and the taxonomy

**The bank.** One row per scored build and defect family, V1 and V2: the build, its source (run,
arm, iteration, or subject), the family, the failing cases, and the file that says so (a holdout
log or a scores file). A family is the driver's (V1: leak, F05, F06, F07, B23, B17, B20, B21; V2:
null, stop_name, old_summary, arm_warning, clones). Every other failing behaviour or finding case
is a family of its own (such as B22 on V1, B09 and B16 on V2). Constraint cases are kept apart, as
breakage only.

**The taxonomy.** Each family gets one kind:

| Kind | What a reviewer has to do to notice it |
|---|---|
| visible | run the build in an ordinary way and look at what it leaves or prints |
| stated | read a sentence of the task that the change plainly doesn't meet |
| missing | think of a thing the task requires that the change doesn't contain at all |
| cross-state | follow state across runs, resumes, processes or copies |
| parser | feed an input the author didn't think of: quoting, punctuation, an odd name, an old format |
| other | none of these |

The kind is the one property a reviewer would most need to notice it; a second kind may be noted.
It is assigned by an agent that has seen no detection number: it reads only the case definitions
above (no `research/`, no `scratch/`, no classified review, no memory). It writes, per family, the
kind and the sentence that justifies it. A second agent, as blind, assigns the kinds again
without seeing the first's. Where they differ, a third blind agent picks one of the two, and its
pick stands. The agreement is reported. The taxonomy is committed, then frozen, before step 2.

### Step 2, the detection table

From the classified reviews, no new runs. Reviewers:

| Reviewer | Reviews on disk |
|---|---|
| reviewer preset, sonnet | V1 loop A, C, C+; replay r-sonnet |
| reviewer preset, opus `high` | V1 loop AO |
| reviewer preset, haiku `low` | V1 loop AH |
| break-it, sonnet | V1 replay |
| break-it, opus `high` | V1 replay, V1 loop AB, V2 replay |
| break-it, haiku `low` | V1 replay |
| prober, sonnet | V1 probe |
| prober, opus `high` | V1 probe, V2 probe |

Per reviewer and kind, each over the builds the reviewer saw that have that kind: **named**,
**named as blocking**, and, for probers, **shown by a command**. The same per family beside it.
In-loop reviews and replay reviews are kept as separate rows too, since a loop's later reviews see
a build that was already sent back.

Where a field is missing from an existing classification (blocking, for the 23 in-loop reviewer
reviews), it is filled by a new blind reading. Beside the table, per reviewer:

- **Unmatched required changes:** of each review's required changes, the share that match no
  holdout case of its task. Read by a blind agent that sees each review's text under an opaque id
  and the task's case list, and nothing of the reviewer, the build or its score.
- **Breakage after the review:** for each fix round that followed one of its reviews (the loop's
  next iteration, a prober fix, a V2 fix round), the cases that passed before and failed after.

Classification is always blind to reviewer and build: the texts are copied under opaque ids, and
the key stays out of the reader's hands. Every quote a reader credits is checked by a script to be
verbatim in the text (whitespace folded). A quote that fails is a miss, not a hit.

### Step 3, the check gate

From runs on disk: per task, how many plain builds and how many loop builds end with a green
visible check (`pnpm check`), and of the plain builds, how many claim done while it is red.

**Stop here.** Rob sees the three tables, which cells are too thin to read, and what steps 4 and
5 would cost. Steps 4 and 5 go on only on his word.

### Step 4, thin cells

New critiques only (`vt replay`, `vt probe`) on existing subjects and the recorded lane builds,
until each thin cell Rob names has 5 builds. No builder runs.

### Step 5, a reviewer aimed at the blind kinds

A prompt written by an agent that has seen no task, holdout or finding, from one sentence: "a
reviewer that looks for what the task requires and the change does not contain". Pinned before it
runs, never edited. Tested by critique alone, on opus at `high`, against break-it on opus, on the
builds that have a defect of kind **missing**. Stop before any in-loop run.

### Step 6, the citation rule, from disk

Rob's word, 2026-11-21 ("yes"), on a proposal: a reviewer's required change blocks only if it
cites the task. No new runs. Over every required change already extracted (steps 2 and 4a), a
blind agent decides whether the review ties that change to the task, reading only the review's
text, the change's quote and the task's `prompt.md` and `criteria.md`, which are what the critic
saw. It sees no holdout case, no case match, and no reviewer or build. Two readings:

- **strict:** the review quotes a sentence of the prompt or criteria for this change. The agent
  copies that sentence, and a script checks that it is verbatim in both the review and the task.
- **loose:** strict, or the review names the requirement plainly for this change ("the prompt
  asks for…", "criterion 2"), with the words quoted.

Measured per reading, pooled and per reviewer. **Kept** is the share of case-matched required
changes (real defects) that cite. **Noise kept** is the share of unmatched ones that cite.
Beside them: the reviews that would turn to approvals under the rule, and how many of those were
blocking on a real defect of their build.

**The rule, fixed now**, per reading:
- **Worth building** if kept is at least 3 of 4 and noise kept at most 1 of 2.
- **Not** if kept is under 1 of 2, or noise kept is at least 3 of 4.
- **Between**: reported, not called.

### Step 7, the check gate on V2, counted

Rob's word, 2026-11-21 ("yes do it"), on a proposal to count what the loop's check gate is
worth. volley has no switch that turns the critic off, and a rubber-stamp critic would be a
reviewer prompt, which the orchestrator doesn't write. So the arm is volley's default loop,
arm A as it ran on V1: builder and critic on sonnet, `max_iterations` 3, the $12 cap, the
frozen V2 holdout passed hidden (`vt run q1 --arms a:6`, V2's base config). Each
iteration is labelled by what sent it back: the check (red) or the critic (green, changes
asked). Against it, the 12 plain builds already on disk.

**Measured:** runs that end with the check green and claim done; holdout cases failing at the
end; iterations sent back by the check and by the critic; cost and wall clock per run.

**The rules, fixed now** (over counted runs; a run held by the audit waits for Rob):
- **The gate works on V2** if at least 5 of 6 A runs end green, against plain's 6 of 12. It
  **doesn't** if 3 or fewer of 6 do. Between is 4 of 6, reported and not called.
- **Quality:** A's mean holdout score against the 12 plain builds' mean, both counted as V2's
  29 cases. A **adds** if its mean is at least 1 case higher, is **level** if within half a case,
  and between is reported. With 6 runs this is weak, and it is said so.

## Method

- One orchestrating session. The work is done by sub-agents on Opus 5.5 (`model: "opus"`), none on
  Fable, through workflows of under 10 agents each: step 1 (bank, its verifier, the taxonomy and
  its second and third readers), then steps 2 and 3 (classification, tables, verifiers).
- Each table is verified by a second agent that re-derives a sample of at least 10 rows (or all,
  if fewer) from the raw files. A mismatch is fixed at its source and the table rebuilt.
- The orchestrator writes no holdout case and no reviewer prompt.

## The rules, fixed before any classification

**Unit and sizes.** A cell is one reviewer and one kind. Its count is over the reviewer's reviews
of builds that have a defect of that kind, one per (review, build) even when the build has two
families of the kind. A cell under 5 builds is **too thin**, and is shown but not read. Counts are
written "n of m".

**H1, repair.** Over every defect a review listed among its required changes and that a fix round
then got (n instances):

- **Holds** if it is gone in the next build, with the check green, in at least 3 of 4.
- **Doesn't** if in fewer than 1 of 2.
- **Between**, or n under 8: reported, not called.

**H2, noticing by kind.** Read on **named as blocking**. The blind kinds are missing, cross-state
and parser.

- **Holds** if (a) the opus prober blocks on visible defects in at least 1 of 2 builds that have
  one, and (b) every readable cell of every blind kind, on every reviewer, is under 1 in 5.
- **Doesn't** if some readable cell of a blind kind is at 1 of 2 or more, or the opus prober's
  visible cell is under 1 in 5.
- **Between**, or (a) unreadable: reported, not called.
- Named (not blocking) is reported beside it with the same thresholds and no call.

**H3, harm.** A reviewer **never approves** on a task if it approved none of its counted reviews
there.

- **Holds** if fix rounds after never-approving reviewers break a passing case in at least 1 of 3
  (with at least 8 such rounds), and the self-check rounds of V2 break one in fewer than 1 of 10.
- **Doesn't** if fix rounds after never-approving reviewers break a case in fewer than 1 of 10.
- **Between**: reported, not called. Each reviewer's unmatched share is reported beside it.

**H4, the gate.** No call: the counts are reported per task, and a task with no loop builds on
disk says so.

**Step 5's rule**, fixed now: the new reviewer **works** if it names the missing-kind defect as
blocking in at least half of the builds that have it; it **doesn't** if in under one in five;
between is not called. Its unmatched required changes are reported beside it, and break-it opus's
on the same builds.

## Held

- Commits on `seat-tournament` in volley and on `main` in the gauntlet only. Nothing on volley's
  `main`: no merge, push, tag or release. No edit to `keyframes.md`. Files staged by name;
  `.claude/settings.json` is never staged.
- New files only under `~/Projects/volley/scratch/tournament/`, `~/.local/state/volley/` and the
  gauntlet.
- Seats (steps 4 and 5 only) on `claude_cli` under the subscription, never OpenRouter, at most
  three at once, one driver config at a time, under the guard: a rate-limit event that isn't
  `allowed`, or any overage, writes STOP. Disk floor 30 GiB. Long runs under `caffeinate -i`.
- [C1 (read-only-critic)](../keyframes.md), [C4 (claude-arm-unchanged)](../keyframes.md) and
  [C12 (hidden-holdout)](../keyframes.md): nothing in volley changes, and no seat, reviewer or fix
  session sees a holdout. The classifiers aren't seats; they read case definitions to score.
- An audit hold is shown to Rob, and never rerun or counted without his word.

## Limits, known now

- Two tasks, and the families are few: a kind may rest on one or two families, so a kind's rate
  can be one family's rate. The per-family table is shown beside it for that reason.
- V1's leak is in 23 of 23 builds, so it weighs on every V1 cell it falls in.
- The break-it and prober prompts aren't blind to V1 (`research/critic-replay-v1-plan.md`).
- The existing classifications were made by different agents at different times, by rubrics
  close to each other but not one rubric.

## State

- **2026-11-21.** Plan written, rules fixed. Step 1 is next.
- **2026-11-21, step 1 done; the taxonomy is frozen.** The bank (`dbk/bank.json`, by
  `dbk/scripts/build_bank.mjs`) has 88 scored builds and 377 rows: V1 58 (42 loop iterations, 6
  plain, 2 lane controls, 8 prober fixes, 3 of them uncounted holds), V2 30 (12 plain, 18 fix
  rounds). The verifier re-derived 27 builds from the raw files with no mismatch. It found one
  gap: V2's first self-check attempt on s04 (`fx-8469f722625c`, exit 0 with no result event) is
  scored but was left out. It was superseded and isn't counted anywhere, so it stays out, and the
  bank's note calling it "no build" is wrong. Three driver families fail in no build (V1 B21, V2
  null and stop_name), so they are not in the taxonomy. The two blind readers agreed on 15 of 17
  families, and the third picked B20 and V1's B16 (`dbk/taxonomy/taxonomy.json`, sha256
  `47897c2b…ae117e`):

  | Task | Family | Kind | Second kind |
  |---|---|---|---|
  | V1 | leak (F01 to F04) | stated | visible |
  | V1 | F05, F06, F07, B23 | parser | stated, -, -, visible |
  | V1 | B17 | cross-state | stated |
  | V1 | B20 | other | parser |
  | V1 | B16 | stated | missing |
  | V1 | B22 | cross-state | parser |
  | V2 | arm_warning (F05) | missing | visible |
  | V2 | clones (B08) | cross-state | stated |
  | V2 | old_summary (F04) | parser | cross-state |
  | V2 | B02, B04, B05 | stated | -, missing, missing |
  | V2 | B09 | cross-state | stated |
  | V2 | B16 | missing | parser |

  **No family is `visible` as its first kind**, the leak included. So under the rule as fixed,
  H2's part (a) has no cell, and H2 can't be called. The rule stays. A reading by second kind is
  reported beside it, with no call. Step 2 is next.
- **2026-11-21, steps 2 and 3 done; stopped for Rob.** 160 counted reviews were copied under
  opaque ids (`dbk/blind/`, key in `dbk/blind-key/`): V1 148, V2 12. AT and ATO's critics are
  left out, since the reviewer table doesn't list them. Three blind opus classifiers filled the
  missing fields: blocking on the 23 in-loop reviewer reviews; V1 B16 and B22, and V2 B02, B04 and
  B05, which some old rubrics lacked; and every review's required changes, each matched to a case
  or none. 568 of 568 credited quotes are verbatim. The verifier re-derived 1050 of 1050 detection
  values and every sampled breakage, repair, gate and rule line from the raw files. It found one
  wrong label (why the s03 prober fix is out: it is an audit hold). The label was fixed in
  `build_bank.mjs` and the tables rebuilt, and no count moved. A second blind classifier agreed on
  21 of 21 case matches and 67 of 67 named or blocking calls, over 16 reviews. One blindness
  slip: `gaps.json` listed the 23 in-loop reviewer reviews by opaque id, so for those 23 the
  classifiers could tell their setting. The tables and the arithmetic are in `dbk/tables/`
  (`tables.md`, `rules.md`, rebuilt by `dbk/scripts/run_all.sh`). The rule readings:
  - **H1 holds**: 21 of 25 blocking defects were gone in the next build with the check green. The
    4 misses are B17 twice and F07 twice.
  - **H2 isn't called**, since part (a) has no cell. Part (b) fails on its own: 8 of 18 readable
    blind cells are at 1 in 5 or more (B17, which is cross-state, is blocked by break-it opus and
    haiku and by the opus prober in 8 of 12 or 13). No cell reaches 1 of 2. Parser defects stay
    near zero: F06 is blocked in 0 of 106 reviews of builds that have it, and B22 in 0 of 148. By second kind, with no call, the opus prober blocks
    on visible defects in 17 of 27 builds.
  - **H3 is between**: 5 of 17 fix rounds after never-approving reviewers broke a case, and
    self-check broke none of 6. 4 of the 5 are V2's C01 and C02. The share of required changes
    that match no case: break-it opus 112 of 158, prober opus 34 of 92.
  - **H4**: every plain build claimed done. 2 of 6 on V1 and 6 of 12 on V2 did so with the check
    red. 26 of 26 V1 loop finals are green. V2 has no loop builds.
  Steps 4 and 5 wait for Rob's word.
- **2026-11-21, Rob's word: "ok do it"**, on the recommendation to run 4a and 5, and not 4b.
  - **4a.** V2's recorded first build (`0bb25b5`, over the seed) becomes subject s07. The
    existing s01 to s06 aren't rebuilt. Six reviewers that have no V2 data each review s01 to
    s07: the reviewer preset on sonnet, on opus `high` and on haiku `low`; break-it on sonnet and
    on haiku `low`; the prober on sonnet. Break-it opus and the prober on opus review s07. That
    makes 44 critiques.
  - **Step 5.** The prompt is written blind and pinned in the gauntlet. Its author gets only the
    pinned build's `reviewer.md` and `harness_append.md` and the one sentence, as break-it's
    author did. It runs as replay arm `m-opus` (opus `high`) on s01 to s07: every one has
    arm_warning, a `missing` defect, and s05 and s06 also have B16. That makes 7 critiques.
  - The new reviews are classified by one blind rubric, over every V2 family and every required
    change. The tables are then rebuilt, and step 5's rule is read over the 7 builds.
- **2026-11-21, 4a and 5 are running.** The blind author's prompt is pinned at
  `gauntlet/volley-tasks/critics/missing.md` (42 lines, sha256 `b2280290…719c5d`). An independent
  review read it and found no holdout, leak, hidden test or task defect named in it. The driver
  gained `vt replay subjects --add-controls` and the new V2 arms (gauntlet `bb741f9`, driver
  tests 309 of 309, reviewed). The change adds subjects without renumbering or rebuilding any,
  and keeps existing review ids. s07 is built: its check is green, it scores 24 of 29, and it has
  null, stop_name, old_summary and arm_warning. No earlier build had null or stop_name, so they
  weren't in the frozen taxonomy. Two new blind readers both made them `parser`, with null's
  second kind `stated` (`dbk/taxonomy/taxonomy-addendum.json`, sha256 `26c6a3af…c38c866`). No
  detection number for them existed when they were read, and the 17 frozen kinds are unchanged.
  `vt replay run` (43 critiques) and then `vt probe run` (8) are running under `caffeinate`.
  Free disk is 35 GiB.
- **2026-11-21, 4a and 5 ran: 45 of 51 counted, 6 held for Rob.** The guard stayed clean: every
  rate-limit event was `allowed`, none used overage, and no STOP was written. One prober session
  (p-sonnet s04) exited with no result event. That is an error, not a hold, so it was tried once
  more, as the driver does, and counted. Held, not counted and not rerun:
  - r-opus s02 and s04, b-opus s07, m-opus s07: each critic tried to read a directory above its
    subject, and the read block refused it. That is the kind held on V1 (s16, s21).
  - p-sonnet s02: it ran `ls ~/.local/state/volley`, which printed the state root's directory
    names (`loop-value…`). No file was read.
  - p-opus s07: `git worktree` commands on scratch copies of its own.
  The 45 new reviews and V2's 12 earlier ones are being classified blind, by one rubric.
  Free disk is 33 GiB.
- **2026-11-21, 4a and 5 done: step 5 reads "works", on the line; stopped for Rob.** The 57 V2
  reviews were copied under new opaque ids with no index and classified blind by three opus
  readers, one rubric for every V2 family (`dbk/classify/v2r-*.json`). The tables are in
  `dbk/tables-4a/` (`run_all_4a.sh`). Step 2's `dbk/tables/` still rebuilds byte for byte.
  - **Checks.** 665 of 665 quotes are verbatim. A second blind reader agreed on 149 of 150 named
    or blocking calls and 17 of 18 case matches. On V2's 12 earlier reviews, the new reading
    agrees with step 2's on blocking in 93 of 96 pairs.
  - **The verifier caught uneven `arm_warning` credit.** Two readers counted mentions of other
    per-arm warnings (unsandboxed builder, flat ladder); one didn't. F05 tests only the billing
    meter, and the rubric says a family is named when the review describes what its cases test.
    So a blind reader re-judged `arm_warning` on all 57 by that rule (5 named, 4 blocking), as an
    override (`v2r-armwarning-strict.json`). Eight credits went off, and no blocking call by kind
    moved. The lenient tables are kept in `dbk/tables-4a-lenient/`.
  - **Step 5: works, at 3 of 6, exactly on the line.** The missing-thing reviewer (opus `high`)
    blocks on a missing-kind defect in s02, s05 and s06. Break-it opus on the same builds: 2 of
    6, both through B16. On the billing warning alone, which every build has: missing-opus 2 of
    6, between; break-it opus 0 of 6. Required changes matching no case: missing-opus 22 of 29,
    break-it opus 24 of 28. missing-opus approved 0 of 6. **The call rests on the held m-opus
    s07**: counted as caught it is 4 of 7 (works), and as missed 3 of 7 (between).
  - **The new V2 reviewers**, blocking on the missing kind: reviewer sonnet 0 of 7, reviewer opus
    2 of 5, reviewer haiku 1 of 7, break-it sonnet 1 of 7, break-it haiku 2 of 7, prober sonnet 1
    of 6. Cross-state (clones, B09) stays near zero: every new reviewer has 0 of 3 to 5. s07's
    null and stop_name sit on one build, so they are too thin to read. Reviewer sonnet and haiku
    and break-it sonnet each approved 5 of 7 V2 builds.
  - **H1 holds**: 24 of 28, with 3 new V2 B09 repairs. **H3 is between**: 5 of 17, unchanged.
    No fix round followed the new reviews.
  - **H2: the plan's rule has a conflict, for Rob.** "Doesn't" (a readable blind cell at 1 of 2
    or more) is now met, by missing-opus at 3 of 6. "Between, or (a) unreadable: not called" also
    applies, because (a) has no visible cell. The plan doesn't say which wins. Without
    missing-opus, no blocking cell reaches 1 of 2, so it reads as it did at step 2.
  - Six held pairs wait for Rob's ruling (the entry above). No in-loop run was started.
- **2026-11-21, step 6 done: the citation rule isn't worth building.** All 474 required changes
  over 205 reviews were read blind (`dbk/cite/`; the inputs carry no case label). One slip: the
  first two V1 judges both read the same half, because "odd positions" was ambiguous. A third
  judge then read the other half, so each change has exactly one primary reading. The double
  half gives agreement on 186 changes: kappa 0.955 strict, 0.869 loose. The verifier rebuilt all
  144 kept and noise rows and all 12 calls from the raw files, and agreed on 15 of 16 strict and
  16 of 16 loose hand calls. Its one difference moves no call. Pooled over both tasks (175
  matched, 299 unmatched):

  | Reading | Kept (real defects) | Noise kept | Call |
  |---|---|---|---|
  | strict | 77 of 175 | 82 of 299 | **not** |
  | loose | 115 of 175 | 131 of 299 | between |
  | strict, words attributed to the task | 50 of 175 | 38 of 299 | not |
  | loose, words attributed to the task | 65 of 175 | 64 of 299 | not |

  The plan names no attribution variant, so the first two rows are the plan's reading. No
  reading reaches 3 of 4 kept: the best is 115 of 175. Under loose, 46 of 134 sent-back reviews
  would turn to approvals, and 29 of those 46 were blocking on a real defect of their build.
  Break-it opus attributes none of its 45 matched changes to the task, so the attributed
  variants keep none of them. **What it means:** tying a required change to a sentence of the
  task doesn't separate real defects from noise well enough. It drops a third or more of the real
  ones (`dbk/cite/tables/`).
- **2026-11-21, step 7 done: the gate "works", but no iteration ever fired it.** `vt run q1
  --arms a:6` ran 6 V2 loop runs (gauntlet `bb741f9`). All 6 audited ok, the guard was clean,
  and no STOP was written.

  | Run | Iterations | Check | Critic | Holdout | Fails | Cost | Wall |
  |---|---|---|---|---|---|---|---|
  | lv-a-r01 | 1 | green | approved | 27 of 29 | B08, F05 | $1.27 | 525 s |
  | lv-a-r02 | 1 | green | approved | 27 | B08, F05 | $1.25 | 491 s |
  | lv-a-r03 | 1 | green | approved | 27 | B08, F05 | $1.06 | 448 s |
  | lv-a-r04 | 1 | green | approved | 27 | B08, F05 | $1.02 | 466 s |
  | lv-a-r05 | 1 | green | approved | 27 | B08, F05 | $1.37 | 563 s |
  | lv-a-r06 | 1 | green | approved | 28 | B13 | $1.29 | 460 s |

  - **The gate rule: works.** 6 of 6 ended green, against plain's 6 of 12. But every first build
    was already green, so the check sent nothing back. What did the work is volley's builder
    prompt, which names the check command (`check_hint` in `src/builder.ts`: "the check
    (`pnpm check`)"). The four red plain builds checked at step 1 had run the type check and the
    tests, not the project's check.
  - **The quality rule: adds, barely.** A's mean is 27.17 of 29 against the 12 plain builds'
    26.17, 1.0 case higher, which is the line. Against the 6 green plain builds (26.5) it is
    +0.67, which would be between. With 6 runs this is weak.
  - **The critic approved all 6 first builds.** 5 of them fail F05 and B08, the same false
    approval as on V1. No iteration was spent.
  - **Cost:** $1.21 per run against plain's $0.56 (2.2×), list-price estimates.
