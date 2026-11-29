# volley: what runciter 0.5.1 can now take

*Written 2026-11-28 from runciter's side, against volley 0.13.1 (`05e40b6`) and runciter 0.5.1 (`ffe5e4b`), after the first full runs through runciter on shinbun. Not planned and not started. Line numbers are 0.13.1's.*

## Why

runciter runs volley as `volley run --protocol runciter.run/1 --verify always`. The first full runs showed places where volley knew something and runciter couldn't hear it. runciter 0.5.1 added the words for them to `runciter.run/1`. All of it is additive: a runner that doesn't send them still passes, which is what volley 0.13.1 does today.

Until volley sends them, a run that stops for a person reads `failed: didn't pass` in runciter with an empty detail, a red seed reads as a broken runner, and no volley run is ever held for a look.

This spec is the volley half: nine items, the first five on the wire, the rest in the loop. runciter's half is its `docs/specs/runciter-volley-0.13-requirements.md`.

## What runciter 0.5.1 accepts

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

## The items

### 1. Send `needs_person`

`fail_reason_of` (`src/protocol/runciter_run.ts`, line 339) maps `needs_person` to `not_passed`, with the comment that runciter has no word for it. It has one now.

- Add `needs_person` to `RUNNER_FAIL_REASONS` (line 44) and map the status to it.
- Put the builder's question in `detail`, at most 4000 characters: the first lines of `VOLLEY_TEST_CONFLICT.md`, or the contradicting items by id, or the repeated failure. Today `detail` is empty and the summary is one line, "volley: needs_person after 2 iterations, verdict none", so a person has to go into the state directory to learn what is being asked.

**Done when:** a protocol run that ends `needs_person` writes a `RunOutput` with `status: "failed"`, `fail_reason: "needs_person"` and a `detail` that states the decision, and exits 0.

### 2. Send `seed_red`, as a `RunOutput`

A red seed gate is thrown as a config error (`src/seed_gate.ts`, `seed_gate_refusal`). `failed_on` in `src/protocol/serve.ts` (line 121) turns any config error into exit 2 with no `RunOutput`, which runciter records as `contract_violation`: the runner broke the contract. The contract was fine; the repo was red.

- Under the protocol, a red seed ends the run with a `RunOutput`: `status: "failed"`, `fail_reason: "seed_red"`, the refusal's text as `detail`, zero cost, exit 0.
- List the seed gate's kept output as an artifact (item 4), so the drawer can show what was red.
- Other config errors stay exit 2. `--seed-gate red-ok` is unchanged.

**Done when:** a protocol run on a workspace whose check is red, without `red-ok`, writes that `RunOutput` and calls no seat; a bad flag still exits 2.

### 3. Send `attention` at the top level

`result_to_output` (line 418) carries the reasons only inside `data` and in the summary's text. runciter reads neither: `data` is the runner's own and is stored unread.

- Add `attention` to the output when the list isn't empty, mapped from `AttentionReason` (`src/attention.ts`) to runciter's entry:
  - `kind` is the kind, as it is.
  - `where` is the evidence as a person would type it: `file:line`, the item's id, or the path.
  - `fact` is `text`.
- Cut `where` and `fact` to 500 characters. A string over the cap, or an empty one, costs the whole run.
- Send it on a failed output too, when the run got far enough to have any.
- Leave the summary's `attention:` lines and `data` as they are.

**Done when:** a full run under the protocol that raises two reasons writes two `attention` entries with no key but those three, and one that raises none writes no `attention` key. A test holds each of the five kinds to the caps.

### 4. List what a person needs as artifacts

`kept_feedback` in `src/protocol/serve.ts` (line 199) copies the critic's last feedback to `<run_dir>/artifacts/` and lists it. A full run has no critic, so it lists nothing. The contract, the verdict and a conflict note stay under `<run_dir>/volley/<run_id>/`, which the drawer can't reach.

- On a full run, copy and list, when they exist: `contract.md`; the verdict as a person reads it; and on `needs_person`, the conflict note.
- On a red seed, the seed gate's output.
- Copy as `kept_feedback` does, without following a link. Never copy a hidden test or anything else C12 (hidden-holdout) keeps from the builder: runciter serves these files to the board, and a later run's context can read a passed run's artifacts.
- List them on a failed output as on a passed one.

**Done when:** a `needs_person` run's output lists the conflict note and the contract, each file is in `<run_dir>/artifacts/`, and a test asserts no path under the hidden tests' directory is ever copied.

### 5. Progress before the first build

`progress` in `src/render/renderer.ts` (line 95) sends `done: n - 1`. In the contract and tester phases `n` is 0, so the line carries `-1`, runciter drops it as malformed, and the card shows nothing for the first minutes of a full run.

- Never send a negative `done`. Send 0 with the phase in `message` ("contract", "tester"), and leave out `total` if it would mislead.

**Done when:** every `runciter.progress` line of a full run has `done` at 0 or more, and the contract and tester phases each send at least one.

### 6. The contract and the tester contradict each other

Twice on shinbun task `27sL82db97yc2iySAwJI5`, on 0.12 and again on 0.13.1 (run `rplphiqc14el21jt44hze`, $2.65, 11 minutes). The task named two files to change. The contract seat added a constraint that no other file be added, with the check `test ! -e test/timeouts`. The tester then wrote its tests into `test/timeouts/`. The builder did the work, couldn't delete the tester's files, and stopped for a person. The work was right both times.

- A contract item about which files the build may add or change has to leave out the tester's own files, or the tester's files have to live where such an item can't see them.
- Until that holds, a run that ends this way should say so in `detail` (item 1), since the answer a person gives is always the same.

**Done when:** that task, replayed, doesn't end `needs_person` for the tester's own files.

### 7. What a kept test is

The tester's kept tests stay in the workspace when the run ends. runciter commits whatever a passing run leaves in the worktree, so four of them went in with the first shinbun fix, two of them shell scripts in a `__tests__/` folder on an earlier run.

- Decide whether a kept test is part of the work. If it is, say so in the summary and write it where the project keeps tests. If it isn't, remove it before the run ends, or keep it under the state root.
- Either way the `RunOutput` should let the caller tell: runciter can't know which new files are the tester's.

**Done when:** the rule is written down in `keyframes.md`, and a passing protocol run leaves in the workspace only what the rule says it should.

### 8. A rebuild is judged against the task's base

After a send-back, runciter runs volley again in the same worktree, which holds the first attempt. Volley takes the worktree as its seed, so every item the first attempt already met passes on the seed and comes back `cannot_verify`: "3 of 10 items pass" for work that met all ten.

- runciter sends `task.base_commit` in the `RunInput` (the schema reads it at line 110, and nothing uses it). When it is set, take the seed's form of each item from that commit, as `volley verify --baseline` does.

**Done when:** a protocol run in a worktree that already holds a passing first attempt reports those items as passed, not `cannot_verify`.

### 9. A ledger that spans runs

Under the protocol the state root is `<run_dir>/volley`, so `ledger.jsonl` (`src/use_ledger.ts`) is one file for each run and `volley ledger` counts nothing across them. This is P25 and P24 in `volley-v4-followups.md`, seen for real.

- Keep the ledger somewhere that outlives a run and that a builder still can't read, or give `volley ledger` a way to read many state roots. runciter passes only the run's directory and will pass a second path if the protocol should carry one; say which.

**Done when:** five protocol runs marked through `volley ledger mark` show in one `volley ledger` count.

## What this isn't

- **The Seatbelt gap.** `--verify always` runs the gate under `sandbox-exec`, which refuses a setuid binary, and runciter's daemon calls `ps`. That is runciter's to fix (its decision 149). Nothing here changes D56.
- **A threshold in volley.** The caller still decides what stops a stage (D64, keyframes D13).
- **A version check.** runciter no longer knows volley's version. An older runciter refuses the new `fail_reason` values and the `attention` key as a `protocol_error`, so this needs runciter 0.5.1 or later. Say so in the changelog.

## Order

Items 1 to 5 are one small build: they are in `src/protocol/` and the renderer, need no model call to test, and each has a fixture on runciter's side to run against (`test/support/bin/attentive.ts` there shows the outputs runciter accepts). Item 6 is the one that costs money on every affected run. Items 7 to 9 each need a decision first.

## Questions for Rob

1. **`where` for a file and line.** Lean: `path:line`, as an editor takes it.
2. **Attention on a failed run.** Lean: send it; runciter keeps it on the run and holds nothing on it.
3. **Which files are artifacts.** Lean: the contract, the verdict and the conflict note; never the evidence directory whole.
4. **The tester's files (items 6 and 7).** Lean: kept tests are part of the work and are written beside the project's own tests, and a contract item about added files names them as allowed.
5. **The ledger's home (item 9).** Lean: a state root for the workspace, outside the run's directory, passed by the caller.
