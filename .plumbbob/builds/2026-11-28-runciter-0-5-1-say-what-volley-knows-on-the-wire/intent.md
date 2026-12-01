# runciter 0.5.1: say what volley knows on the wire

**Phase** (your own bookkeeping while framing): frame
**Size:** medium
**Scope:** protocol

*Source: `research/specs/volley-spec-runciter-0.5.1.md` (2026-11-28, written from runciter's
side against volley 0.13.1, `05e40b6`, and runciter 0.5.1, `ffe5e4b`). Research: `research.md`
beside this file. The spec's full text is in the Source appendix at the end. The spec's line
numbers are 0.13.1's.*

## Frame

- **Problem:** runciter runs volley as `volley run --protocol runciter.run/1 --verify always`,
  and the first full runs through it showed places where volley knew something runciter
  couldn't hear. A run that stops for a person reads `failed: didn't pass` with an empty
  detail. A red seed reads as a broken runner (exit 2, `contract_violation`). The reasons to
  look ride only inside `data`, which runciter stores unread, so no volley run is ever held
  for a look. A full run lists no artifact, so the contract, the verdict and a conflict note
  stay where the drawer can't reach. The first minutes of a full run send a progress line
  runciter drops (`done: -1`). In the loop: the tester's own files broke a constraint twice on
  one task and stopped a correct build for a person; the tester's kept tests are committed by
  the caller with nothing saying they are the tester's; a rebuild after a send-back is judged
  against a seed that already holds the first attempt, so met items read `cannot_verify`; and
  each protocol run has its own ledger, so `volley ledger` counts nothing across them.
- **Smallest thing that solves it:** volley's copy of the `RunOutput` schema takes what
  runciter 0.5.1 added (`needs_person`, `seed_red`, `attention`), and protocol mode sends
  them: a `needs_person` with the question in `detail`, a red seed as a failed `RunOutput`
  with exit 0, the attention reasons at the top level, the contract, verdict and conflict note
  as artifacts, and progress that starts at 0. Then four changes in the loop: the contract,
  tester and verifier seats are told the tester's files are the run's own; the run's record
  lists the kept tests and `keyframes.md` says what one is; a run given a base revision takes
  its seed from it; and `volley ledger` reads many state roots.
- **Done looks like:** each of the spec's nine "done when" lines holds on the mock engine and
  the stand-in claude, with no model call: steps 1 to 6 for items 1 to 5, step 8 for item 6,
  steps 9 and 10 for item 7, steps 11 and 12 for item 8, step 13 for item 9. volley's schema
  copy parses all six outputs of runciter's `attentive.ts` fixture. `pnpm check` is green, and
  the README and CHANGELOG say what is true, with the note that the new words need runciter
  0.5.1 or later.
- **Explicitly NOT doing:**
  - The Seatbelt gap (`sandbox-exec` refuses a setuid binary, runciter's daemon calls `ps`):
    runciter's to fix. Nothing here changes how the gate is confined.
  - A threshold in volley. The caller still decides what stops a stage.
  - A version check against runciter. An older runciter refuses the new words as a
    `protocol_error`; the CHANGELOG says so.
  - A live replay of shinbun task `27sL82db97yc2iySAwJI5`. It costs about $2.65 and runs
    through runciter, so it is Rob's, after a release. Step 8 is proved on prompts and the mock
    engine.
  - A contained run's ledger line (P24 in `research/specs/volley-v4-followups.md`). It stays
    parked.
  - The acp turn summary's attention reasons (P41 there), and dropping `contract_changed`
    (P40 there).
  - A release. Rob cuts one with `/version` when a range's work is worth shipping.

## Architecture sketch

```
runciter ──RunInput (stdin)──▶ volley run --protocol runciter.run/1 --verify always
                                 │  workspace.base_commit ──▶ the run's seed        (steps 11, 12)
                                 │
                                 ├─ seed gate ── red ──▶ RunOutput failed/seed_red, exit 0   (step 5)
                                 ├─ contract ─┐  progress done: 0, message "contract"        (step 6)
                                 ├─ tester  ──┤  each told the tester's files are the run's  (step 8)
                                 ├─ builder   │
                                 ├─ verifier ─┘
                                 ▼
                         RunSummary (summary.json, also `data`)
                           + tester_files: the kept tests' paths               (step 9)
                                 │
              result_to_output   ▼
   RunOutput (stdout, strict) ── fail_reason: needs_person | seed_red | …     (steps 1, 2, 5)
                              ── detail: the call a person is asked to make   (step 2)
                              ── attention: [{ kind, where, fact }]           (step 3)
                              ── artifacts: contract.md, verdict.md,
                                 test-conflict.md, standing-tests.json,
                                 seed-gate files, critic-feedback.md          (steps 4, 5)
                                 copied by name into <run_dir>/artifacts/, never from tests/hidden

volley ledger [mark] --under <dir>   reads every <dir>/*/volley/ledger.jsonl    (step 13)
```

## Decisions

*All ten are proposals from the spec and the research, for Rob to keep, change or cut.*

- **D1 (one-build-four-ranges)**: All nine items are one build, cut into four ranges: the wire
  (items 1 to 5), the tester's files (6 and 7), the `keyframes.md` rule, and the rebuild and
  the ledger (8 and 9), *because* the first range needs no decision the questions below don't
  settle and can ship alone, and the rest each change the loop.
- **D2 (detail-states-the-call)**: A `needs_person` output's `detail` is the ending's one-line
  reason, then for a test conflict the opening of the archived `VOLLEY_TEST_CONFLICT.md`, read
  without following a link, all cut to 4000 characters, *because* the line names what stopped
  the run and the note holds the builder's own question. (From research: the note's text is on
  disk, not in state.)
- **D3 (cut-not-refuse)**: `where` and `fact` are cut to 500 characters and `kind` to 64, an
  entry that would be empty is given its kind as text, and volley sends every reason it
  raised, *because* runciter refuses the whole output for one string over a cap and keeps the
  first 20 entries itself.
- **D4 (artifacts-by-name)**: Artifacts are copied from a fixed list of names under the run's
  state directory, in a module of their own, `src/protocol/artifacts.ts`: `contract.md`, a
  `verdict.md` the harness writes from the verdict text uncut, the conflict note as
  `test-conflict.md`, `evidence/standing-tests.json` when a `standing_test` reason points at
  it, the seed gate's kept files on a red seed, and the critic's feedback as today, *because*
  a list of names can't reach a hidden test, and a copier that walks a directory can.
- **D5 (seed-red-is-an-output)**: The seed gate's refusal is a config error that says it is a
  red seed. The plain CLI still exits 5 on it; protocol mode writes `status: "failed"`,
  `fail_reason: "seed_red"`, the refusal's text as `detail`, zero cost, the seed gate's files
  as artifacts, and exits 0. Its `summary` is one line saying the check was red before any
  build, and it carries no `data` and no `attention`, since no run summary exists that early.
  Every other config error still exits 2, *because* the contract
  was fine and the repo was red. This amends, for this one error, the move-1 build's rule that
  a config error exits 2 under the protocol.
- **D6 (summary-and-data-stay)**: The summary's `attention:` lines and `data` stay as they
  are, *because* a later stage reads the summary and an older reader reads `data`.
- **D7 (progress-from-zero)**: A `runciter.progress` line's `done` is never below 0. Before the
  first build the message is the phase's name alone ("contract", "tester") and the line
  carries no `total`, *because* runciter drops a negative `done` and a total of rounds says
  nothing about a phase that comes before them.
- **D8 (kept-tests-on-the-record)**: The run summary lists the tester's kept tests by path, as
  `tester_files`, and the protocol's summary text says how many the run left, *because* a
  caller that commits the worktree can't otherwise tell the tester's files from the build's.
  Only visible tests are listed.
- **D9 (base-is-the-seed)**: A full run given a baseline revision takes every seed from a
  checkout of it: the contract seat's, the tester's seed check, the verifier's, the standing
  tests' and the change set. Without one it does what it does today. Protocol mode passes
  `workspace.base_commit` when runciter sets it, *because* a seed that already holds the first
  attempt can show no item as newly met. (The spec says `task.base_commit`; the field is on
  `workspace`.)
- **D10 (docs-with-the-work)**: The README and CHANGELOG change in the range whose behavior
  they describe, *because* a range may ship alone and the README says what is true today.

*Settled 2026-11-28, each from its question's lean, which Rob took whole:*

- **D11 (where-as-typed)**: `where` is `path:line` for a file and line, the item's id for an
  item, and the path for a file, exactly as stderr prints them, *because* a person types it
  into an editor. Settles Q1 (where-form).
- **D12 (attention-on-any-output)**: `attention` is sent whenever the list isn't empty, on a
  pass or a failure, *because* runciter keeps it on the run and holds nothing on a failure.
  Settles Q2 (attention-on-failure). Q3 (artifact-set) is settled by D4 (artifacts-by-name).
- **D13 (seats-told-of-tester-files)**: The tester's files stop breaking a contract item
  through three prompts and no harness rule: the contract seat is told an item about added or
  changed files must allow the run's tests, the tester not to write a test its own files
  break, and the verifier which files are the tester's, *because* a rule that excuses a
  failure the tester's files cause would excuse `pnpm test` failing on a real fault. Settles
  Q4 (tester-files-and-the-contract).
- **D14 (kept-tests-are-work)**: A kept test is part of the work: the tester writes it beside
  the project's own tests in the project's own form, it stays when the run ends, and the
  summary lists it, *because* removing it would remove the tests the build was made to pass.
  Step 10 writes this into `keyframes.md`. Settles Q5 (kept-tests-rule).
- **D15 (rebuild-gate-goes-on)**: With a baseline given and the worktree different from it, a
  red seed gate goes on as under `--seed-gate red-ok` and says so, and the check still runs
  in the worktree, *because* a rebuild has to be able to fix a red first attempt and a bare
  checkout has no installed dependencies. Settles Q6 (rebuild-seed-gate).
- **D16 (taken-path-stands-down)**: With a baseline given, a tester test whose path the
  worktree already holds with other content is stood down as untested and named on stderr,
  and the run goes on, *because* the first attempt's kept tests are still there and the
  verifier still judges the item. Without a baseline it throws as today. Settles Q7
  (rebuild-test-collisions).
- **D17 (ledger-read-under)**: Each ledger stays under its own state root, and
  `volley ledger` and `volley ledger mark` take `--under <dir>`, which reads every
  `<dir>/*/volley/ledger.jsonl`, *because* every guard that keeps a builder out of the ledger
  is keyed on the one state root, and the protocol then carries nothing new. Settles Q8
  (ledger-home).

*Settled 2026-11-28 from the refine pass, each from its question's lean, which Rob took whole:*

- **D18 (all-runs-out-of-reach)**: Under the protocol every guard that keeps a seat and the
  check out of the state root also keeps them out of the run directory's parent, and a
  workspace inside that parent is refused with exit 2, *because* runciter keeps runs as
  siblings and a rebuild's check could otherwise read the last run's hidden tests and marked
  ledger. Step 14, built before step 12. Settles Q9 (earlier-runs-in-reach).
- **D19 (base-only-when-differs)**: The seeds move to the base only when the worktree differs
  from it, `HEAD` being another commit or a tracked file being changed, *because* runciter
  sets `workspace.base_commit` on every worktree run and a first run must take today's path
  exactly. Narrows D9 (base-is-the-seed). Settles Q10 (base-applies-when).
- **D20 (install-linked-in)**: Every base checkout a seat or a test runs in gets the build
  root's install linked in, as the verifier's seed does, *because* a test that fails for want
  of an install would be accepted as red-first. Other untracked files are absent there, and
  the README says so. Settles Q11 (seed-checkout-install).
- **D21 (change-set-is-the-tasks)**: On a rebuild the change set is the task's, first attempt
  included, so its gate edits and changed manifests are reported again, *because* the verdict
  is on the whole task. Settles Q12 (rebuild-change-set).
- **D22 (replay-opens-a-build)**: Nothing in this build waits on the shinbun replay, and one
  that still ends `needs_person` over the tester's files opens a new build from that run's
  evidence, *because* only a live run shows whether three seats follow a prompt. Settles Q13
  (replay-still-stops).
- **D23 (under-three-levels)**: `--under <dir>` reads every `ledger.jsonl` within three
  levels of the directory and follows no link, *because* `<dir>/*/volley/ledger.jsonl` alone
  would write runciter's layout into a volley flag. Amends D17 (ledger-read-under). Settles
  Q14 (under-pattern).

*Folded in 2026-11-30 from range 1's stop, each a blocker Rob confirmed, from a live run through runciter at v0.14.0 (shinbun task `27sL82db97yc2iySAwJI5`, run `r1wasz891h4pfxmg3b9sc`):*

- **D24 (copy-has-its-own-git)**: A copy of a build root that is a git worktree has git state inside the copy, so `git diff` and `git status` work there and reach nothing outside it, *because* the copy's `.git` file pointed at the worktree's gitdir outside the copy, git failed in the verifier's shell, and three items read `cannot_verify` for that alone. Step 15, built before step 12.
- **D25 (copied-install-not-reverified)**: pnpm is told not to verify the install wherever a seat or a re-run works in a copy that carries a pnpm install, linked or real, and not only under `--worktree`, *because* pnpm records the project's root beside an install, a runciter worktree holds a real one, and its copy at another path read as stale, so `pnpm vitest` reached for the network and was denied. The cause is read from the code and not yet reproduced, so step 16 reproduces it first. Built before step 12.

*Folded in 2026-11-30 from range 4's stop, a blocker Rob confirmed, from an automated security review of step 15:*

- **D26 (copy-git-dir-checked)**: A copy takes git state only from a git directory the harness has checked: by real path it is `<common>/worktrees/<name>`, and neither it nor the common directory is inside a kept-out or denied root (the state root, a sealed root, the workspace's kept-out list). Otherwise `.git` is left out of the copy and listed as left out, *because* the build root's `.git` file and the `commondir` it leads to are the builder's to write, the harness copies with its own reach, and a crafted pair could put another run's hidden tests into a copy that builder-written code runs in (keyframes C12 (hidden-holdout)). Narrows D24 (copy-has-its-own-git). Step 17.

*Folded in 2026-11-30 from the harvest after step 17, a blocker Rob confirmed, found while building step 17:*

- **D27 (copies-keep-out-denied-roots)**: Every copy of the build is made keeping out of the run's denied roots (`denied_roots(config)`: the state root and each sealed root) as well as what its caller kept out before, *because* step 17's check on a copy's git directory reads only the `keep_out` its caller passes, the protocol's sealed roots reach the Seatbelt and Landlock deny lists and never a copy, and `src/hidden_host.ts` passes none and `src/flow.ts` the state directory alone, so there D26 (copy-git-dir-checked) holds by three of its four checks. Completes D26. Step 18.

## Constraints

- **C1 (strict-wire)**: Every `RunOutput` volley writes passes volley's own strict copy of the
  schema, which takes exactly what runciter 0.5.1 takes and has no dependency on runciter.
- **C2 (nothing-hidden-leaves)**: Nothing under the state root's `tests/hidden/`, a
  `.hidden-runs` directory or the host half is ever copied to `<run_dir>/artifacts/` or listed
  in `tester_files` (keyframes C12 (hidden-holdout)).
- **C3 (plain-cli-unchanged)**: Outside the protocol nothing changes: a red seed exits 5,
  `needs_person` exits 9, and a run with no baseline given behaves as 0.13.1 does (keyframes
  C6 (stable-exit-codes) and C4 (baseline-arm-stays)).
- **C4 (no-threshold)**: A reason to look never changes a run's status, its `fail_reason` or
  its exit code (keyframes D13 (caller-sets-the-threshold)).
- **C5 (one-output)**: In protocol mode stdout carries exactly one `RunOutput` and nothing
  else (keyframes C5 (machine-stdout)).
- **C6 (keyframes-by-approval)**: `keyframes.md` changes only in step 10, and only as wording
  Rob approves at that step's pause.
- **C7 (no-new-deps)**: No new dependency, and the house style holds (keyframes C10
  (house-style), C11 (exact-pins)).

## Steps

1. [x] feat(protocol): take runciter 0.5.1's fail reasons and attention
   - seam: `src/protocol/runciter_run.ts`, `test/unit/protocol.test.ts`, `test/fixtures/runciter_attentive_outputs.json`
   - proof: `pnpm vitest run test/unit/protocol.test.ts` passes; volley's schema copy parses the six outputs of runciter's `attentive.ts` fixture, takes `needs_person` and `seed_red`, and refuses an attention entry with a fourth key, an empty string or a string past its cap
   - model: sonnet (a schema transcribed field for field)
2. [x] feat(protocol): say needs_person, with the question in detail
   - seam: `src/protocol/runciter_run.ts`, `src/protocol/serve.ts`, `test/unit/protocol.test.ts`, `test/integration/protocol_cli.test.ts`
   - proof: `pnpm vitest run test/unit/protocol.test.ts test/integration/protocol_cli.test.ts` passes; a protocol run that ends on a test conflict writes `status: "failed"`, `fail_reason: "needs_person"`, a `detail` that opens on the ending's line and holds the note's opening, and exits 0; each of the four `needs_person` reasons gives a non-empty `detail` of at most 4000 characters
   - model: opus (four endings, one of them read from disk)
3. [x] feat(protocol): send the attention reasons at the top level
   - seam: `src/protocol/runciter_run.ts`, `src/attention.ts`, `test/unit/protocol.test.ts`, `test/integration/protocol_cli.test.ts`
   - proof: `pnpm vitest run test/unit/protocol.test.ts test/integration/protocol_cli.test.ts` passes; a full run that raises two reasons writes two entries with no key but `kind`, `where` and `fact`, one that raises none writes no `attention` key, and each of the five kinds is held to the caps with a 600-character text
   - model: sonnet (a pure mapping with caps)
4. [x] feat(protocol): list the contract, verdict and conflict note as artifacts
   - seam: `src/protocol/artifacts.ts`, `src/protocol/serve.ts`, `src/protocol/runciter_run.ts`, `test/unit/protocol_artifacts.test.ts`, `test/integration/protocol_cli.test.ts`
   - like: `src/protocol/serve.ts`
   - proof: `pnpm vitest run test/unit/protocol_artifacts.test.ts test/integration/protocol_cli.test.ts` passes; a `needs_person` run's output lists the conflict note and the contract on a failed output, each file is in `<run_dir>/artifacts/`, a link at a source path is not followed, and with files planted under `tests/hidden/` no copied file comes from there
   - model: opus (the copy must not be able to reach a hidden test)
5. [x] feat(protocol): end a red seed as a seed_red RunOutput
   - seam: `src/types.ts`, `src/phases.ts`, `src/protocol/serve.ts`, `src/protocol/runciter_run.ts`, `src/protocol/artifacts.ts`, `test/integration/protocol_cli.test.ts`, `test/integration/seed_gate.test.ts`
   - proof: `pnpm vitest run test/integration/protocol_cli.test.ts test/integration/seed_gate.test.ts` passes; a protocol run on a workspace whose check is red writes `fail_reason: "seed_red"` with the refusal as `detail`, zero cost and the seed gate's files as artifacts, exits 0 and calls no seat; a bad flag still exits 2; the plain CLI still exits 5; `--seed-gate red-ok` goes on as before
   - model: opus (an error path that must stay exit 5 outside the protocol)
6. [x] fix(render): never send a negative done in runciter.progress
   - seam: `src/render/renderer.ts`, `test/unit/renderer.test.ts`, `test/integration/protocol_cli.test.ts`
   - proof: `pnpm vitest run test/unit/renderer.test.ts test/integration/protocol_cli.test.ts` passes; every `runciter.progress` line of a full run has a whole `done` of 0 or more, and the contract and tester phases each send one whose message is the phase's name, with no `total`
   - model: sonnet (one function and its lines)
7. [x] docs(protocol): the README and CHANGELOG for the 0.5.1 words
   - seam: `README.md`, `CHANGELOG.md`
   - proof: `pnpm check` passes; the README's protocol section lists the ten fail reasons, what `detail` holds, the top-level `attention`, the artifacts and the exit table's red seed, and the CHANGELOG says the new words need runciter 0.5.1 or later
   - model: sonnet (prose from what steps 1 to 6 landed)
8. [x] fix(seats): tell the seats the tester's files are the run's own
   - seam: `src/contract/presets/contract.md`, `src/tester/presets/red_first.md`, `src/verifier/prompt.ts`, `test/unit/contract_prompt.test.ts`, `test/unit/tester_prompt.test.ts`, `test/unit/verifier_prompt.test.ts`
   - like: `src/builder.ts`
   - proof: `pnpm vitest run test/unit/contract_prompt.test.ts test/unit/tester_prompt.test.ts test/unit/verifier_prompt.test.ts` passes; the contract seat is told the run adds test files and that an item about which files may be added or changed must allow them, the tester is told not to write a test its own files would break, and the verifier's prompt lists the tester's files by path as not the build's
   - model: fable (wording three seats will act on)
9. [x] feat(summary): list the tester's kept tests on the run's record
   - seam: `src/types.ts`, `src/summary.ts`, `src/protocol/runciter_run.ts`, `src/tester/presets/red_first.md`, `test/unit/summary.test.ts`, `test/integration/full_run.test.ts`, `README.md`, `CHANGELOG.md`
   - proof: `pnpm vitest run test/unit/summary.test.ts test/integration/full_run.test.ts test/unit/protocol.test.ts` passes; a full run's summary lists each kept test's path in `tester_files` and no hidden one, the protocol's summary text says how many tests the run left, and a run with no tester lists none
   - model: opus (must not list a hidden test)
10. [x] docs(keyframes): say what a kept test is
    - seam: `keyframes.md`, `README.md`
    - proof: `npx @robmclarty/keyframes check` passes; `keyframes.md` holds one Decision, in the wording approved at this step's pause, that says whether a kept test is part of the work and where it is written
    - model: opus (wording a constraint file keeps)
11. [x] feat(run): take a baseline revision as a full run's seed
    - seam: `src/orchestrator.ts`, `src/phases.ts`, `src/types.ts`, `test/integration/rebuild_baseline.test.ts`
    - like: `test/integration/verify.test.ts`
    - proof: `pnpm vitest run test/integration/rebuild_baseline.test.ts test/integration/full_run.test.ts test/integration/pass_on_seed.test.ts` passes; with a baseline given, in a worktree that already holds a committed first attempt, the contract seat and the tester's seed check read a checkout of the baseline with the build root's install linked in, the items the attempt meets come back passed, not `cannot_verify`, and the change set holds the first attempt; with none given, or one the worktree doesn't differ from, every seed is what it was
    - model: fable (the seed is read in five places, and one missed leaves a wrong verdict)
12. [x] feat(protocol): judge a rebuild against workspace.base_commit
    - seam: `src/protocol/runciter_run.ts`, `src/protocol/serve.ts`, `src/phases.ts`, `test/unit/protocol.test.ts`, `test/integration/protocol_cli.test.ts`, `README.md`, `CHANGELOG.md`
    - proof: `pnpm vitest run test/unit/protocol.test.ts test/integration/protocol_cli.test.ts test/integration/seed_gate.test.ts` passes; a protocol run whose `workspace.base_commit` is behind a worktree holding a passing first attempt reports those items as passed, a null `base_commit` changes nothing, and a `base_commit` that isn't a commit exits 2 naming it
    - model: opus (the seed gate on a rebuild, as D15 (rebuild-gate-goes-on) settles it)
13. [x] feat(ledger): count and mark runs across many state roots
    - seam: `src/use_ledger.ts`, `src/cli.ts`, `test/integration/use_ledger.test.ts`, `README.md`, `CHANGELOG.md`
    - proof: `pnpm vitest run test/integration/use_ledger.test.ts` passes; five protocol runs, each with its own `<run_dir>/volley`, marked through `volley ledger mark`, show in one `volley ledger --under` count, a mark lands in the ledger of the root that holds the run, a ledger four levels down is not read, and a link is not followed
    - model: opus (a mark must find the right root)
14. [x] fix(protocol): keep every seat and the check out of all runs
    - seam: `src/protocol/runciter_run.ts`, `src/config.ts`, `src/types.ts`, `src/seatbelt.ts`, `src/landlock.ts`, `src/engine.ts`, `src/sandbox.ts`, `test/integration/protocol_cli.test.ts`, `test/unit/config.test.ts`, `README.md`, `CHANGELOG.md`
    - like: `test/integration/hidden_tests.test.ts`
    - proof: `pnpm vitest run test/integration/protocol_cli.test.ts test/unit/config.test.ts test/unit/seatbelt.test.ts` passes; under the protocol the gate check and a seat's shell can't read a file planted in a sibling run's `volley/tests/hidden/`, a workspace inside the run directory's parent exits 2 naming it, and outside the protocol each deny list is what it was
    - model: fable (five guards keyed on one path, and one missed is a leak)
15. [x] fix(copy): give a worktree's copy git state of its own
    - seam: `src/build_copy.ts`, `test/unit/build_copy.test.ts`, `test/integration/verifier_seat.test.ts`
    - like: `test/unit/build_copy.test.ts`
    - proof: `pnpm vitest run test/unit/build_copy.test.ts test/integration/verifier_seat.test.ts` passes; in a copy of a build root that is a linked git worktree with an uncommitted change, `git status` and `git diff` exit 0 and show that change, the copy's git state lies inside the copy, a commit made in the copy leaves the worktree's branch and index as they were, and a copy of a plain repository is what it was
    - model: fable (git state that must not reach back into the caller's worktree)
16. [x] fix(verifier): keep pnpm from reinstalling in a copy of a real install
    - seam: `src/worktree.ts`, `src/phases.ts`, `src/verifier/run.ts`, `src/verifier/reproduce.ts`, `test/unit/worktree.test.ts`, `test/integration/verifier_seat.test.ts`
    - proof: `pnpm vitest run test/unit/worktree.test.ts test/integration/verifier_seat.test.ts` passes; a test first shows the cause, a copy of a workspace with a real pnpm install whose commands run without the setting, and then that the verifier's commands, the harness's re-runs and the seed checkout each carry pnpm's verify-deps setting off when the copy holds a pnpm install without `--worktree`; a workspace with no pnpm install gets no such variable
    - model: opus (one condition read in several places, with the cause reproduced first)
17. [x] fix(copy): take a copy's git state only from a checked git directory
    - seam: `src/build_copy.ts`, `test/unit/build_copy.test.ts`
    - like: `test/unit/build_copy.test.ts`
    - proof: `pnpm vitest run test/unit/build_copy.test.ts test/integration/verifier_seat.test.ts` passes; a build root whose `.git` names a directory inside the build root with a `commondir` that points at a kept-out root, at a directory that is no repository's git directory, or anywhere but `<common>/worktrees/<name>`, gets a copy with no `.git`, the `.git` listed as left out, and no file of the pointed-at directory in the copy; a real linked worktree's copy, and a bare repository's, are what step 15 made them
    - model: fable (a path check a builder will try to get around)
18. [ ] fix(copy): keep every copy out of the run's denied roots
    - seam: `src/phases.ts`, `src/flow.ts`, `src/hidden_host.ts`, `src/build_copy.ts`, `test/unit/build_copy.test.ts`, `test/integration/protocol_cli.test.ts`, `test/integration/verifier_seat.test.ts`
    - like: `test/integration/hidden_tests.test.ts`
    - proof: `pnpm vitest run test/unit/build_copy.test.ts test/integration/protocol_cli.test.ts test/integration/verifier_seat.test.ts` passes; every `with_build_copy` call under a run is handed the run's denied roots in `keep_out`, a build root that is a real linked worktree whose common directory lies in a sealed root gets copies with no `.git` and the `.git` listed as left out, at each seat that works in a copy, and a run with no sealed root and its state outside the repository gets the copies it got before
    - model: fable (one list that must reach every caller, and one missed is a leak)

## Build order

18

## Build ranges

Drive the build a range at a time with `/plumbbob:run`; each stops where a call is Rob's.

1. `/plumbbob:build 1-7`, **stop:** review the wire against runciter's fixtures before the loop changes; this range can ship alone, and whether to cut a release here is yours
   - model: opus
   - note: steps 1 to 6 need no model call to test; a `RunOutput` that fails volley's own schema is a bug in the step, never a reason to loosen the schema
2. `/plumbbob:build 8-9`, **stop:** review the three prompts' wording and the `tester_files` list; the live replay of the shinbun task is yours to run through runciter
   - model: fable
3. `/plumbbob:build 10`, **stop:** at step 10's pause, approve the `keyframes.md` wording before it lands
   - model: opus
4. `/plumbbob:build 11,14-16,12-13`, **stop:** review the rebuild's seeds and the ledger's reader before a release
   - model: fable
   - note: step 11 must leave a run with no baseline byte for byte what it was
5. `/plumbbob:build 17`, **stop:** at step 17's pause, review the check on the copy's git directory before a release
   - model: fable
6. `/plumbbob:build 18`, **stop:** at step 18's pause, review that the denied roots reach every copy before a release
   - model: fable

## Open questions

- **Q1 (where-form)**: What is `where` for a file and line?, *resolved:* 2026-11-28, the lean, D11 (where-as-typed)
  - *plain:* A person types `where` into an editor or reads it in runciter's drawer. volley's stderr already prints `path:line` for a lead, the item's id for an item, and the path for a file.
  - *lean:* `path:line`, as an editor takes it, the item's id, or the path, exactly as stderr prints them today. A `standing_test` reason's path names a file in the state directory, so step 4 copies that file to the artifacts.
- **Q2 (attention-on-failure)**: Does a failed output carry `attention` too?, *resolved:* 2026-11-28, the lean, D12 (attention-on-any-output)
  - *plain:* A run that ends `not_converged` or `needs_person` may have raised reasons before it stopped. runciter keeps them on the run and holds nothing on a failure.
  - *lean:* Send it whenever the list isn't empty, on a pass or a failure.
- **Q3 (artifact-set)**: Which files does a full run list as artifacts?, *resolved:* 2026-11-28, the lean, D4 (artifacts-by-name)
  - *plain:* runciter serves a run's artifacts to the board, and a later run's context can read a passed run's. Anything listed is as good as shown to the next builder.
  - *lean:* The contract, the verdict as text, the conflict note, the standing tests' evidence when a reason points at it, and the seed gate's files on a red seed. Never the evidence directory whole, and never a hidden test.
- **Q4 (tester-files-and-the-contract)**: How do the tester's files stop breaking a contract item?, *resolved:* 2026-11-28, the lean, D13 (seats-told-of-tester-files)
  - *plain:* Twice a correct build stopped for a person because a constraint said no other file may be added and the tester's own tests were other files. A harness rule that excuses a failure the tester's files cause is unsound: `pnpm test` fails on red-first tests by design, so the rule would excuse real failures.
  - *lean:* Fix it in three prompts: the contract seat is told an item about added or changed files must allow the run's tests, the tester is told not to write a test its own files break, and the verifier is told which files are the tester's. This holds as far as the seats follow it, and the shinbun replay is what shows it.
- **Q5 (kept-tests-rule)**: Is a kept test part of the work?, *resolved:* 2026-11-28, the lean, D14 (kept-tests-are-work)
  - *plain:* runciter commits whatever a passing run leaves, so four kept tests went in with the first shinbun fix, two of them shell scripts in a `__tests__/` folder. Removing them at the end would also remove the tests the build was made to pass.
  - *lean:* Yes, part of the work: the tester is told to write them beside the project's own tests in the project's own form, they stay, and the summary lists them as `tester_files`. Step 10 writes that as one Decision in `keyframes.md`.
- **Q6 (rebuild-seed-gate)**: What does the seed gate do on a rebuild?, *resolved:* 2026-11-28, the lean, D15 (rebuild-gate-goes-on)
  - *plain:* The seed gate runs the check in the worktree before any seat. After a send-back the worktree holds a first attempt that may be red, and a red seed ends the run as `seed_red` with nothing built, so a rebuild could never fix a red attempt.
  - *lean:* When a baseline is given and the worktree differs from it, a red seed gate goes on as it does under `--seed-gate red-ok`, and says so. The check still runs in the worktree, since a bare checkout of the base has no installed dependencies.
- **Q7 (rebuild-test-collisions)**: What if a new test's path is already in the worktree?, *resolved:* 2026-11-28, the lean, D16 (taken-path-stands-down)
  - *plain:* On a rebuild the tester writes against the base, and the first attempt's kept tests are still in the worktree. Today a test whose path is taken by other content throws and ends the run as an error.
  - *lean:* With a baseline given, that test is stood down as untested and named on stderr, and the run goes on. The verifier still judges the item.
- **Q8 (ledger-home)**: Where does a ledger that spans runs live?, *resolved:* 2026-11-28, the lean, D17 (ledger-read-under)
  - *plain:* The spec leans to a second state root passed by runciter. Every guard that keeps a builder out of the ledger is keyed on the one state root, so a ledger at a second path needs adding to five deny lists, and one miss lets a builder read how past runs were marked.
  - *lean:* Leave each ledger where it is and give `volley ledger` and `volley ledger mark` a `--under <dir>` that reads every `<dir>/*/volley/ledger.jsonl`. Nothing moves, runciter passes no new path, and the protocol carries nothing new.
- **Q9 (earlier-runs-in-reach)**: Can a rebuild's check read the last run's hidden tests?, *resolved:* 2026-11-28, the lean, D18 (all-runs-out-of-reach)
  - *plain:* Yes, today: the gate's Seatbelt profile denies only this run's `<run_dir>/volley`, and runciter keeps every run as a sibling under one `runs` directory. The check runs tests the builder wrote, so on a rebuild they can read the first run's `tests/hidden/`, written for the same items, which keyframes C12 (hidden-holdout) forbids. Whether the Claude builder's own shell can read there was not checked. D17 (ledger-read-under) leaves the marked ledgers in the same reach.
  - *lean:* Add a step 14, built before step 12: under the protocol every guard that keeps a seat and the check out of the state root also keeps them out of the run directory's parent, and a workspace inside that parent is refused with exit 2. It assumes runs are siblings, as runciter 0.5.1 lays them out.
- **Q10 (base-applies-when)**: Does a first run through runciter change path too?, *resolved:* 2026-11-28, the lean, D19 (base-only-when-differs)
  - *plain:* runciter sets `workspace.base_commit` on every worktree run, not only a rebuild. D9 (base-is-the-seed) as written would move the contract seat and the tester's seed check from a copy of the live tree to a bare checkout on every protocol run.
  - *lean:* The seeds move to the base only when the worktree differs from it: `HEAD` is another commit, or a tracked file is changed. A first run takes today's path exactly.
- **Q11 (seed-checkout-install)**: How does a test run in a checkout with no install?, *resolved:* 2026-11-28, the lean, D20 (install-linked-in)
  - *plain:* A checkout of the base holds tracked files only, with no `node_modules`. The tester's seed check accepts a test that fails on the seed, so with no install every test fails there for the wrong reason and is accepted as red-first.
  - *lean:* Every base checkout a seat or a test runs in gets the build root's install linked in, as the verifier's seed already does (`link_seed_modules`). Other untracked files, such as a `.env`, are absent there, and the README says so.
- **Q12 (rebuild-change-set)**: Is the first attempt part of what a rebuild changed?, *resolved:* 2026-11-28, the lean, D21 (change-set-is-the-tasks)
  - *plain:* Measured from the base, the change set holds the first attempt's commit. Its gate edits are reported again, a manifest it changed raises `dependency_manifest` again, and its kept tests are plain build files the second builder may edit.
  - *lean:* Yes: the verdict is on the whole task, so the change set is the task's, first attempt included. Step 11's test asserts it and the README says it.
- **Q13 (replay-still-stops)**: What if the shinbun replay still stops for a person?, *resolved:* 2026-11-28, the lean, D22 (replay-opens-a-build)
  - *plain:* Step 8 changes three prompts, and only a live run shows whether the seats follow them. The plan has no step that waits on that run.
  - *lean:* Accept it. A replay that still ends `needs_person` over the tester's files opens a new build from that run's evidence; nothing here waits on it.
- **Q14 (under-pattern)**: Should `--under` match only `<dir>/*/volley/ledger.jsonl`?, *resolved:* 2026-11-28, the lean, D23 (under-three-levels)
  - *plain:* That pattern is runciter's layout today, written into a volley flag. It misses a run given its own `--state-dir` and breaks if runciter moves its run directories.
  - *lean:* `--under` reads every `ledger.jsonl` within three levels of the directory, and follows no link.

## Verdicts

## Source

*`research/specs/volley-spec-runciter-0.5.1.md`, whole, its headings two levels down.*

### volley: what runciter 0.5.1 can now take

*Written 2026-11-28 from runciter's side, against volley 0.13.1 (`05e40b6`) and runciter 0.5.1 (`ffe5e4b`), after the first full runs through runciter on shinbun. Not planned and not started. Line numbers are 0.13.1's.*

#### Why

runciter runs volley as `volley run --protocol runciter.run/1 --verify always`. The first full runs showed places where volley knew something and runciter couldn't hear it. runciter 0.5.1 added the words for them to `runciter.run/1`. All of it is additive: a runner that doesn't send them still passes, which is what volley 0.13.1 does today.

Until volley sends them, a run that stops for a person reads `failed: didn't pass` in runciter with an empty detail, a red seed reads as a broken runner, and no volley run is ever held for a look.

This spec is the volley half: nine items, the first five on the wire, the rest in the loop. runciter's half is its `docs/specs/runciter-volley-0.13-requirements.md`.

#### What runciter 0.5.1 accepts

These are runciter's shapes, from its `src/protocol/run-output.ts` and `src/protocol/vocab.ts`. Its `RunOutput` schema is strict: an unknown key, an empty string, or a value past its cap refuses the whole output, and the run fails `protocol_error`.

| | Shape | Limits |
| --- | --- | --- |
| `fail_reason` | adds `needs_person` and `seed_red` to the eight volley knows | required when `status` is `failed` |
| `attention` | optional, a list of `{ kind, where, fact }`, each a non-empty string, no other key | `kind` at most 64 characters, `where` and `fact` at most 500; runciter keeps the first 20 entries and notes the rest in `run.log` |
| `artifacts` | optional on a `failed` output as on a `passed` one: `{ name, path, media_type?, title? }` | the file must be inside `<run_dir>/artifacts/`; one outside is dropped with a note |
| `runciter.progress` | `done` is a whole number, 0 or more | a line that isn't is dropped |

What runciter does with them:

- **`needs_person`:** the run fails and the task is `failed`, as with any reason. The inbox says "needs a person" where it says "failed", and the run's detail, attention and artifacts are in the drawer. A person edits the task and retries, or sends it back with a reason.
- **`seed_red`:** the card says the check was red before the build.
- **`attention`:** a run that passes and lists any leaves its task waiting at a stage whose gate is `auto`, where it would have moved on. This is the threshold D64 leaves to the caller: runciter stops for any reason listed, of any kind.

#### The items

##### 1. Send `needs_person`

`fail_reason_of` (`src/protocol/runciter_run.ts`, line 339) maps `needs_person` to `not_passed`, with the comment that runciter has no word for it. It has one now.

- Add `needs_person` to `RUNNER_FAIL_REASONS` (line 44) and map the status to it.
- Put the builder's question in `detail`, at most 4000 characters: the first lines of `VOLLEY_TEST_CONFLICT.md`, or the contradicting items by id, or the repeated failure. Today `detail` is empty and the summary is one line, "volley: needs_person after 2 iterations, verdict none", so a person has to go into the state directory to learn what is being asked.

**Done when:** a protocol run that ends `needs_person` writes a `RunOutput` with `status: "failed"`, `fail_reason: "needs_person"` and a `detail` that states the decision, and exits 0.

##### 2. Send `seed_red`, as a `RunOutput`

A red seed gate is thrown as a config error (`src/seed_gate.ts`, `seed_gate_refusal`). `failed_on` in `src/protocol/serve.ts` (line 121) turns any config error into exit 2 with no `RunOutput`, which runciter records as `contract_violation`: the runner broke the contract. The contract was fine; the repo was red.

- Under the protocol, a red seed ends the run with a `RunOutput`: `status: "failed"`, `fail_reason: "seed_red"`, the refusal's text as `detail`, zero cost, exit 0.
- List the seed gate's kept output as an artifact (item 4), so the drawer can show what was red.
- Other config errors stay exit 2. `--seed-gate red-ok` is unchanged.

**Done when:** a protocol run on a workspace whose check is red, without `red-ok`, writes that `RunOutput` and calls no seat; a bad flag still exits 2.

##### 3. Send `attention` at the top level

`result_to_output` (line 418) carries the reasons only inside `data` and in the summary's text. runciter reads neither: `data` is the runner's own and is stored unread.

- Add `attention` to the output when the list isn't empty, mapped from `AttentionReason` (`src/attention.ts`) to runciter's entry:
  - `kind` is the kind, as it is.
  - `where` is the evidence as a person would type it: `file:line`, the item's id, or the path.
  - `fact` is `text`.
- Cut `where` and `fact` to 500 characters. A string over the cap, or an empty one, costs the whole run.
- Send it on a failed output too, when the run got far enough to have any.
- Leave the summary's `attention:` lines and `data` as they are.

**Done when:** a full run under the protocol that raises two reasons writes two `attention` entries with no key but those three, and one that raises none writes no `attention` key. A test holds each of the five kinds to the caps.

##### 4. List what a person needs as artifacts

`kept_feedback` in `src/protocol/serve.ts` (line 199) copies the critic's last feedback to `<run_dir>/artifacts/` and lists it. A full run has no critic, so it lists nothing. The contract, the verdict and a conflict note stay under `<run_dir>/volley/<run_id>/`, which the drawer can't reach.

- On a full run, copy and list, when they exist: `contract.md`; the verdict as a person reads it; and on `needs_person`, the conflict note.
- On a red seed, the seed gate's output.
- Copy as `kept_feedback` does, without following a link. Never copy a hidden test or anything else C12 (hidden-holdout) keeps from the builder: runciter serves these files to the board, and a later run's context can read a passed run's artifacts.
- List them on a failed output as on a passed one.

**Done when:** a `needs_person` run's output lists the conflict note and the contract, each file is in `<run_dir>/artifacts/`, and a test asserts no path under the hidden tests' directory is ever copied.

##### 5. Progress before the first build

`progress` in `src/render/renderer.ts` (line 95) sends `done: n - 1`. In the contract and tester phases `n` is 0, so the line carries `-1`, runciter drops it as malformed, and the card shows nothing for the first minutes of a full run.

- Never send a negative `done`. Send 0 with the phase in `message` ("contract", "tester"), and leave out `total` if it would mislead.

**Done when:** every `runciter.progress` line of a full run has `done` at 0 or more, and the contract and tester phases each send at least one.

##### 6. The contract and the tester contradict each other

Twice on shinbun task `27sL82db97yc2iySAwJI5`, on 0.12 and again on 0.13.1 (run `rplphiqc14el21jt44hze`, $2.65, 11 minutes). The task named two files to change. The contract seat added a constraint that no other file be added, with the check `test ! -e test/timeouts`. The tester then wrote its tests into `test/timeouts/`. The builder did the work, couldn't delete the tester's files, and stopped for a person. The work was right both times.

- A contract item about which files the build may add or change has to leave out the tester's own files, or the tester's files have to live where such an item can't see them.
- Until that holds, a run that ends this way should say so in `detail` (item 1), since the answer a person gives is always the same.

**Done when:** that task, replayed, doesn't end `needs_person` for the tester's own files.

##### 7. What a kept test is

The tester's kept tests stay in the workspace when the run ends. runciter commits whatever a passing run leaves in the worktree, so four of them went in with the first shinbun fix, two of them shell scripts in a `__tests__/` folder on an earlier run.

- Decide whether a kept test is part of the work. If it is, say so in the summary and write it where the project keeps tests. If it isn't, remove it before the run ends, or keep it under the state root.
- Either way the `RunOutput` should let the caller tell: runciter can't know which new files are the tester's.

**Done when:** the rule is written down in `keyframes.md`, and a passing protocol run leaves in the workspace only what the rule says it should.

##### 8. A rebuild is judged against the task's base

After a send-back, runciter runs volley again in the same worktree, which holds the first attempt. Volley takes the worktree as its seed, so every item the first attempt already met passes on the seed and comes back `cannot_verify`: "3 of 10 items pass" for work that met all ten.

- runciter sends `task.base_commit` in the `RunInput` (the schema reads it at line 110, and nothing uses it). When it is set, take the seed's form of each item from that commit, as `volley verify --baseline` does.

**Done when:** a protocol run in a worktree that already holds a passing first attempt reports those items as passed, not `cannot_verify`.

##### 9. A ledger that spans runs

Under the protocol the state root is `<run_dir>/volley`, so `ledger.jsonl` (`src/use_ledger.ts`) is one file for each run and `volley ledger` counts nothing across them. This is P25 and P24 in `volley-v4-followups.md`, seen for real.

- Keep the ledger somewhere that outlives a run and that a builder still can't read, or give `volley ledger` a way to read many state roots. runciter passes only the run's directory and will pass a second path if the protocol should carry one; say which.

**Done when:** five protocol runs marked through `volley ledger mark` show in one `volley ledger` count.

#### What this isn't

- **The Seatbelt gap.** `--verify always` runs the gate under `sandbox-exec`, which refuses a setuid binary, and runciter's daemon calls `ps`. That is runciter's to fix (its decision 149). Nothing here changes D56.
- **A threshold in volley.** The caller still decides what stops a stage (D64, keyframes D13).
- **A version check.** runciter no longer knows volley's version. An older runciter refuses the new `fail_reason` values and the `attention` key as a `protocol_error`, so this needs runciter 0.5.1 or later. Say so in the changelog.

#### Order

Items 1 to 5 are one small build: they are in `src/protocol/` and the renderer, need no model call to test, and each has a fixture on runciter's side to run against (`test/support/bin/attentive.ts` there shows the outputs runciter accepts). Item 6 is the one that costs money on every affected run. Items 7 to 9 each need a decision first.

#### Questions for Rob

1. **`where` for a file and line.** Lean: `path:line`, as an editor takes it.
2. **Attention on a failed run.** Lean: send it; runciter keeps it on the run and holds nothing on it.
3. **Which files are artifacts.** Lean: the contract, the verdict and the conflict note; never the evidence directory whole.
4. **The tester's files (items 6 and 7).** Lean: kept tests are part of the work and are written beside the project's own tests, and a contract item about added files names them as allowed.
5. **The ledger's home (item 9).** Lean: a state root for the workspace, outside the run's directory, passed by the caller.
