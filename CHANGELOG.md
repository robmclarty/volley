# Changelog

## Unreleased

### Added
- **`--pin`: guards for a lean run, off by default.** Two lean runs on a second task ended `satisfied` with two hidden cases lost. A prober found that run ids could collide, the builder mended it by changing how every run id is made, and a sweep that used none of the new feature no longer made the ids it had. The goal never said it must, the gate stayed green and every finding passed. With `--lean --pin` (config `pin`), before the first build one session of the verifier's seat, in a copy of the code as it is, writes checks of how the code beside the change behaves today, and the harness keeps each one that exits 0 on a clean copy of that code. The builder is told from its first prompt what must still hold, in words, and never the commands, which stay in the run's state directory. Every verified round re-runs them with no model call, and one that stops passing sends the build back as behaviour its work changed. A lean run given `--items` pins each of the caller's constraints the same way, with or without `--pin`, where `--lean` used to refuse `--items`. No ruling is made on a guard yet, so one the goal in fact requires changing stops the run for a person. Whether pinning protects what it is for is not yet measured.
- **`--lean`: the lean run, off by default.** `--verify always --lean` (config `lean`) is the full run with every seat but the builder and the prober left out: no contract is drafted, no tester writes tests, and neither the review seat nor the verifier's pass over items runs. A round is the builder and the gate. After the first green gate the prober attacks the build once, the findings the harness confirms are the bar, and each later round is the builder, the gate and the harness's re-run of those findings, with no model call but the builder's, until they pass or the rounds run out. Of six full runs on one task over two days, three ended before any verification: a builder flagged a seed test the goal contradicts and the run stopped for a person, a test file the tester wrote failed the gate's lint and the builder may not change it, and a builder's session stalled. The three that finished scored 27, 28 and 28 of 36 hidden cases, where a bare session scores 26 to 28 and a hand-run build, one probe and one fix scored 35 and 32. Probing more than once was tried by hand too and is not done: see `--probe` below. `--lean` turns `--probe` on and is refused without `--verify always`, exit 5. Its builder is not told of the test-conflict file, since no tester wrote a test it could conflict with. Its verdict rests on the gate and on what one probe found. Its rounds are counted from the probed round, since a first lean run whose first build was red had one round left to fix what the probe found. On its first four live runs it scored 32 and 35 of 36 on that task, for under $2 and in under 15 minutes each, and 24 and 26 of 29 on a second task, unchanged from its first builds there.
- **`--probe`: a prober beside the verifier, off by default.** A full run's verifier checks the contract's items, and the contract is one seat's reading of the goal. On 2026-12-02 a full run and two bare `claude -p` sessions were given the same task, to build the hidden holdout into an older volley, and scored on a hidden suite of 36 cases: 27 for the full run, 28 and 26 for the bare sessions, each keeping the same defect, files the holdout writes reaching the next seat. The contract's item for that sentence of the goal covered what the holdout prints and not what it writes, and the verifier passed it with real evidence. A fresh opus session with a shell, told only to break each bare build against the goal, showed the defect on both, and a fix session then took them to 35 and 32; the same session on sonnet showed it on neither. With `--probe` (config `probe`), under `--verify always` or `volley verify`, each wide verifier round has that session: the verifier's seat again, in a copy of its own under the same shell and sandbox, never shown the contract, reporting only findings that carry a command. They join the verifier's findings beyond the contract, so the harness re-runs each in clean copies, a confirmed one sends the build back, and one that doesn't reproduce is thrown out. One rule came of the first live run with it, which scored 28 of the 36: its builder was shown the command for the defect, which checked one form of it, made that command exit 0 and left the defect. So the builder is told what a prober's finding says and what was seen, and never its command or what the command printed, as with a hidden test. The prober runs once, on the wide round, and each later round re-runs its confirmed findings and adds none. A finding whose command still fails after a fix is put to the prober's seat once, to rule `stands` (its reason goes to the builder), `rewrite` (the harness runs the new command: exit 0 closes the finding, two failures replace the old command) or `withdraw`; the call adds no finding. A hidden command can insist on one remedy, and in a lean run a builder closed a run-id collision by refusing the two names, failed a command that passed only when both ran, and the run stopped for a person. The prober is now also told to check the goal's sentence and accept every outcome it allows. Probing again after every fix was tried by hand on the same task and a second one: all ten probes reported four to eight defects, on a build at 35 of 36 too, and the six later fix rounds moved the hidden score by -2, -1, +1, +1, -2 and -2. The session runs on the verifier's model, its spend is counted in `verifier_cost_usd`, and the round's record holds it under `verification.probe`. Without a verifier the flag is refused, exit 5. It has not yet raised a run's score on that task, so it is off unless asked for, and a run without the flag makes the calls it made before.

## v0.15.2 — 2026-12-01

### Added
- **The verifier can hand a command to the harness.** A browser, a container or a simulator doesn't start in a `claude_cli` seat's sandbox, so every item that needed one came back `cannot_verify`, and a run with such an item could never end `satisfied`: in each of five live runs on a project with Playwright tests, the item that ran them was left not verified. Headless Chromium there can't read its own files outside the copy, and with those made readable macOS refuses the Mach service it registers, with `allowMachLookup` set or not. The gate check and the harness's re-runs are held only out of the state root, and Chromium starts there. The verifier's report has a fourth status, `hand_over`: a command that decides the item, which the seat couldn't run where it is. The harness runs it as it runs a `pass`, once in a clean copy of the build and, under a full run, once on the seed. Exit 0 on the build and not on the seed is a `pass`, marked `handed_over` in its evidence file and named in the verdict's reasons as resting on the harness's run; a constraint's that holds on the seed too is kept as a guard; any other stays `cannot_verify`. It never becomes a `fail`, is never run twice to confirm one, and is never logged as refuted, so a command the seat never saw run can't send a build back. Nothing in it is a browser's: any runtime the gate can start, the verifier can get evidence from, and a project configures nothing. A `hand_over` with no command stands as `cannot_verify`.

### Changed
- **The tester no longer pins a file to its seed text.** An item about the change itself ("nothing else in these files changes", "vitest.config.ts is left as it is") has only one test a tester can write without seeing the build: a copy of the seed's file to compare with. In four live runs of one two-line task the tester kept such tests each time, a line-by-line pin of `vitest.config.ts` and up to 360 lines of seed copies under `test/`, which would fail the next good edit to those files; the review seat called them unrequested every time, and they were committed with the build. The tester is now told never to pin a file to its seed text or copy a seed file into a fixture, and to list such an item as untested, for the verifier to decide from the diff.
- **A full run's seats are told what their shell can't start.** The sandboxed `claude_cli` builder's prompt and the verifier's now say that a browser, a container or a simulator doesn't start there, so neither waits out a launch that can't succeed: the builder runs the tests that need none and learns the rest from the gate, and the verifier hands the command over. In three live runs each builder ran the project's browser tests, waited out their timeouts, and left browsers behind. Every other run's builder prompt is what it was.

## v0.15.1 — 2026-11-30

### Fixed
- **A full run stops what its seats' commands left running.** A test runner launches a browser into a process group of its own, and when the launch hangs, as headless Chromium does inside a seat's sandbox, the runner gives up and the browser stays. In three live runs through runciter each run left eight headless Chromium processes behind, started by the builder's and the verifier's commands, with init for a parent. Stopping a seat's process group never reaches them. A sandboxed `claude_cli` builder's session, the verifier's, and the commands the harness itself runs under a full run (the gate check, a test in a throwaway copy, a verifier's command run again) now carry `VOLLEY_RUN_ID`, a mark made of the run id and a nonce of that volley process's own. Everything they start inherits it, and when a full run or `volley verify` ends, volley looks for every live process of yours that still carries that mark and stops it: SIGTERM, then SIGKILL two seconds later for the ones a second look still finds carrying it. Only a process that carries the mark in its environment is signalled, by its own pid: never volley or its parents, never another user's, never one that only names the mark as an argument, and never the seats of another volley working under the same run id (a `resume` beside a live run, say), whose nonce is its own. When it stops something the run says so in one `strays:` line; it never changes a run's result. On macOS the look is one `ps` call, and under a Seatbelt sandbox, where `ps` can't be started, nothing is stopped and the run says that. On Linux it reads `/proc`. macOS shows no environment for Apple's own binaries, so a stray `/bin/sh` isn't seen there. A seat on a provider other than `claude_cli` isn't marked. A run without `--verify always` marks nothing and looks for nothing.
- **A host's mark on its run reaches what a seat's commands start.** runciter gives the run it starts `RUNCITER_RUN_ID` and, once the run has ended, stops every process still carrying it. Outside `VOLLEY_AUTH_MODE=oauth` a Claude session starts with a handful of standard variables and what the call adds, so nothing a seat's command started carried the mark, and runciter's sweep could not see the browsers above. A `claude_cli` builder's session, in any run, and the verifier's now hand `RUNCITER_RUN_ID` on when it is set. With no host there is no such variable, and each call is what it was.

## v0.15.0 — 2026-11-30

v0.14.0 was tagged but never pushed or published, so this is the first published release of its work too: read its section below along with this one. Protocol mode still needs runciter 0.5.1 or later. Two things a caller may trip on: the `ledger` commands take `--under <dir>` in place of `--state-dir`, and a `base_commit` that names no commit exits 2.

### Added
- **A full run lists the tests it left behind.** The summary and `--json` carry `tester_files`: the path of every test file the tester wrote and the harness kept in the build root, sorted. A caller that commits the worktree, as runciter does, can now tell the tester's files from the build's. Under the protocol the list rides in `data`, and the `summary` text gains a `tests:` line saying how many there are. A hidden test is never listed, and a run without `--verify always` has no such field.
- **`volley ledger` counts and marks runs across many state roots.** Under the protocol each run's state root is `<run_dir>/volley`, so every run had a ledger of its own and `volley ledger` counted nothing across them. `volley ledger`, `volley ledger mark` and `volley ledger lessons` now take `--under <dir>` in place of `--state-dir`: every `ledger.jsonl` within three levels of the directory is read as one ledger, no link is followed, and a mark or a lesson's filing is appended to the ledger of the root that holds the run. No ledger moves, so every guard that keeps a builder out of one still holds, and the protocol carries nothing new. A run id that no ledger under the directory holds, or that two hold, is refused by name.
- **A rebuild is judged against the commit its task began from.** After a send-back runciter runs volley again in a worktree that still holds the first attempt, and volley took that worktree as its seed: every item the first attempt met passed on the seed too, so work that met all ten items read "3 of 10 items pass". Under `--protocol runciter.run/1 --verify always`, when `workspace.base_commit` is set and the worktree is past it, every seed now comes from that commit: the contract seat and the tester read a checkout of it with the worktree's install linked in, a verifier's `pass` is checked against it, the standing tests are that commit's, and the change set is the whole task's, first attempt included. A red seed gate on a rebuild goes on as under `--seed-gate red-ok`, and a new test whose path the worktree already holds with other content is stood down as untested and named. A worktree at `base_commit` with nothing changed, a `null` `base_commit`, and every run without `--verify always` are what they were. A `base_commit` that names no commit exits 2, so a driver of the conformance fixture must now send a real commit or `null`. An embedder passes the same revision as `baseline` in `run_volley`'s deps.

### Changed
- **The contract, tester and verifier seats are told the tester's files are the run's own.** Twice a correct build stopped for a person because a contract item said no other file may be added and the tester's own tests were other files, which the builder can't delete. The contract seat is now told the run adds test files and that an item about which files may be added or changed must allow them; the tester is told not to write a test its own files would break, and that a kept test stays in the project; and the verifier's prompt lists the tester's files by path as not the build's. No rule in the harness excuses a failure those files cause, so this holds as far as the seats follow it.

### Fixed
- **git works in a copy of a build root that is a git worktree.** A linked worktree's `.git` is a file that names a directory in the main repository, and volley copied it as it was. In a seat's sandbox, which reads nothing outside the copy, `git diff` and `git status` failed, and three items of a live run through runciter read `cannot_verify` for that alone; outside a sandbox, git in the copy would have worked on the real worktree's index and branch. The copy now gets a git directory of its own, made from the main repository's with the worktree's `HEAD` and index, so git there shows the worktree's changes, reads nothing outside the copy, and a commit there moves no real branch. This holds under `--worktree` too, whose build root is a linked worktree.
- **pnpm no longer reinstalls in a copy of a real install.** pnpm records a project's path beside its install, and a copy of the build is that install at another path, so `pnpm run` and `pnpm exec` there took it for stale and installed again before running: in a seat's sandbox that reached for the network and was denied, and an item that runs the project's tests read `cannot_verify`. volley already told pnpm not to verify the install where a worktree linked the workspace's; it now does so wherever a command runs in a copy of a build that holds a pnpm install: the verifier's commands, the harness's re-runs, the tester's seed check, the hidden tests and the holdout. The gate check, which runs where the install was made, is unchanged, and a build with no pnpm install gets no such setting. This was hidden whenever volley itself was started by pnpm, which hands the setting to everything it runs.
- **Under the protocol, no run can read another run's hidden tests or ledger.** runciter keeps every run as a sibling under one directory, and a full run's guards denied only its own `<run_dir>/volley`. A rebuild's gate check runs tests a builder wrote, so it could read the hidden tests an earlier run wrote for the same items, and the ledger that run was marked in. Under `--protocol runciter.run/1` the run directory's parent is now denied wherever the state root is: to the gate check and the harness's re-runs (the Seatbelt profile on macOS, Landlock on Linux), to a `claude_cli` builder's sandbox, and to a contained builder's shell. A workspace inside that directory, or a temporary directory inside it, is refused with exit 2, by name. Outside the protocol every deny list is what it was.

## v0.14.0 — 2026-11-28

Protocol mode now says what volley knows in runciter 0.5.1's words. An older runciter refuses an output that carries `needs_person`, `seed_red` or a top-level `attention` as a `protocol_error`, so run volley under runciter 0.5.1 or later.

### Changed
- **A full run that stops for a person says so on the wire.** Under `--protocol runciter.run/1 --verify always`, a `needs_person` ending is `fail_reason: "needs_person"`, not `not_passed`, and its `detail` is the call it asks for: the line that says why the run stopped, then, for a test the build flagged as conflicting with the goal or two items it named as contradicting, the opening of the note the build wrote, all cut to 4,000 characters. It used to read `failed: didn't pass` with an empty detail.
- **A red seed is a `seed_red` output, not a broken runner.** Under the protocol, a seed whose check is red now ends as a failed `RunOutput` with `fail_reason: "seed_red"`, the seed gate's refusal as `detail`, zero cost and the gate's kept files as artifacts, and exits 0. It used to exit 2, which runciter records as a `contract_violation`. Every other config error still exits 2, and the plain CLI still exits 5 on a red seed.
- **`runciter.progress` never sends a negative `done`.** The contract and tester phases of a full run come before the first build, and their lines said `done: -1`, which runciter drops. They now say `done: 0`, the phase's name alone as the message, and no `total`.

### Added
- **The reasons to look go at the top level as `attention`.** runciter reads `attention` there and stores `data` unread, so until now no volley run was ever held for a look. Each reason is `{ kind, where, fact }`, `where` as stderr prints it (`path:line`, an item's id, or a path), sent on a pass or a failure and left out when there are none. Each string is cut to runciter's cap rather than refused, and every reason is sent. The summary's `attention:` lines and `data` are unchanged.
- **A full run lists what a person reads as artifacts.** `contract.md`, `verdict.md` (the verdict as the summary opens on it, uncut), `test-conflict.md` when the run stopped for a person over a build's note, and `standing-tests.json` when a `standing_test` reason points at it now go into `<run_dir>/artifacts/` beside `critic-feedback.md`. They are copied by a fixed list of names from the run's state directory, never by walking it, and no copy follows a link, so nothing under `tests/hidden/` can reach the artifacts.

### Internal
- `test/fixtures/runciter_attentive_outputs.json` holds the six outputs of runciter 0.5.1's `attentive.ts` fixture, and volley's copy of the `RunOutput` schema is held to parse each.

## v0.13.1 — 2026-11-28

v0.13.0 was tagged but never reached npm: its publish failed on tests that had only run on macOS. This is the first published release of that work.

### Fixed
- **`--verify always` starts on a Linux machine that has no `~/.local/state` yet.** The Landlock launcher stopped at the missing directory and refused every full run. It now passes over it, and the state root stays out of reach once it is made.
- **Under `--worktree` on Linux, a directory a build makes in place of a mirrored `node_modules` is no longer taken for the mirror.** Linux reuses a removed directory's inode number, so the record now also holds when the directory was made.
- **A copy of the build no longer fails on a link to its own directory.** Linux refuses the empty link target that link gave, so the holdout and every seat's copy now write `.`.

### Internal
- `pnpm check:linux` runs the whole check in a Linux container before a push, and CI gains a `container` job for the suites that start real containers.
- Tests for the preflight's real probes and for the host half's handling of requests it doesn't trust; two tests that only held on macOS are fixed.

## v0.13.0 — 2026-11-28

### Added
- **`volley run --verify always` is the full run: a build step with a verdict you can trust.** The builder/critic loop's "approved" was a model's opinion of a diff, and it still needed a person to read the diff before relying on it. The full run swaps the critic for seats that check the build by running it, and the harness, not a seat, tallies the verdict. A contract seat reads the goal and a throwaway copy of the seed and drafts at most 12 items in keyframes form. A tester writes one test per item, and the harness keeps only the ones that fail on the seed, locks the visible ones and hides a third. Each round then runs a fresh builder, the check, the hidden tests, a read-only review seat whose leads go to the verifier, and a verifier with a shell in a copy of the build that tries each item and records the command and what it saw. The harness re-runs every recorded command in clean copies before it counts anything. A `pass` counts only when its command also fails on the seed, since one that passes there never touched the build. Only a confirmed `fail`, a failed hidden test or a red gate sends work back; a review lead the verifier doesn't reproduce goes to the run's ledger. Rounds default to 3 from the seed. From the second verified round the recorded commands re-run with no model call, and the verifier sees only what is open. Under `--worktree` a run that uses its rounds, or sees the same failure twice running, restarts once from the seed with a fresh builder. `--verify-provider`, `--verify-url`, `--verify-model`, `--contract-model`, `--verifier-model`, `--review-model`, `--hidden-share` and `--verifier-allow-host` set the seats. `--verify never` is the default and the run as it was, and `--verify auto` is refused until there is data for what it should key on.
- **A full run ends on one of four statuses, each with its exit code.** `satisfied` (0), every item's `pass` reproduced; `satisfied_unverified` (0), the same with some items at `cannot_verify`; `not_converged` (2); and `needs_person` (9), for a test the builder flagged as conflicting with the goal, two items that contradict each other, or the same failure after the restart. Every earlier status keeps its code. The summary, `--json` and the last lines of stderr list every item with its result, the command and what it showed, the items that couldn't be checked, the refuted commands, the ledger and the hidden tests passed at the first green gate.
- **The hidden tests stay out of the builder's reach.** They sit under the state root, which a full run's builder shell and gate check can't read: Claude Code's sandbox for a `claude_cli` builder on the host, a Landlock launcher in volley's container, and a `sandbox-exec` profile for the check on macOS. A host or kernel where none holds is refused at startup with exit 5. On a Mac's Docker Desktop, where Landlock can't read the shared folder, `volley contain` runs the builder's container itself and keeps the hidden tests on the host, each run alone in a container of its own; only counts come back.
- **`volley verify` judges a build already made, once, with no builder.** The contract seat reads a throwaway checkout of `--baseline`, or `--contract <file>` supplies the items, then the verifier and the harness's re-runs give the verdict and its evidence.
- **Three callers reach the full run.** `--items <file>` hands it a plumbbob step's `proof:` lines or a `keyframes context` slice as the caller's items, word for word, and the contract seat drafts only what they lack. Under `volley run --protocol runciter.run/1 --verify always`, each line of runciter's `task.criteria` becomes a caller item and the `RunOutput` carries the verdict. `volley acp --verify always` runs it from Zed: every builder and verifier command asks first, runs with the state root out of reach under the same launcher as the gate check, each seat opens its own part of the reply, and the turn ends on the verdict item by item. A `claude_cli` verifier is refused there, since its commands would never reach Zed's prompts.
- **A full run checks its gate on the seed before it spends anything.** Two real runs met a gate that was red before the builder started and that no builder could fix: one spent six rounds and a restart on it. Under `--verify always` the harness now runs the check once on the workspace as it stands, before any seat is called, and a red one stops the run with exit 5, naming what failed and where its output is kept. `--seed-gate red-ok` goes on, for a goal that is to make the gate green.
- **The real-use ledger.** Every full run appends its run id, caller, status, tally and evidence paths to `ledger.jsonl` under the state root. `volley ledger mark <run-id> right|wrong` records your label with a date, and `volley ledger` prints the false-pass count over the runs you marked. A benchmark can't tell whether the verdict holds on your own work, and the ledger does.
- **A full run lists its reasons a person might want to look.** Five kinds: a standing test that is red in its seed form, a review lead the verifier didn't confirm, an item at `cannot_verify`, an amended contract item, and a changed dependency manifest. Each has its kind, where to look and the fact in one line. The list is `attention` in `--json`, `summary.json` and the runciter `RunOutput`, and stderr prints it after the ledger lines (`attention: none` when empty). No reason moves the status or the exit code: the threshold is the caller's. `volley ledger mark` takes `--look worth|wasted|none`, and `volley ledger` counts, for each kind, how many runs raised it, how many were looked at and how many looks were worth it. Nothing amends a contract yet, so `contract_changed` is never raised by a live run.
- **A standing test the builder changed is re-run as the seed had it.** When a build changes or deletes a gate file the seed had, the harness runs the gate once more, with no model call, on a throwaway copy of the build with those files put back. A red re-run is one of the reasons to look, with the files, the failing checks and the output's tail in `verify.standing_tests` and `evidence/standing-tests.json`. A weakened assertion and an honest test change both read red, since the harness can't tell them apart.
- **A marked run can keep a lesson.** `volley ledger mark <run-id> wrong --lesson <text>` keeps it with the mark. `volley ledger lessons` prints each unfiled lesson with its run, its workspace and a proposed item in keyframes form for a person to edit, and `volley ledger lessons --filed <run-id>` takes it off the list. volley writes no project file: you file the item by hand.
- **A caller's line that opens with `C:` is a constraint.** In an `--items` file or runciter's `task.criteria`, it becomes `C1` and on, word for word. A pass that also passes on the seed is kept as a guard for it, where a scenario item's would count as not verified.
- **A red seed whose failure hasn't changed stops for a person.** Under `--seed-gate red-ok`, a run whose first two rounds each end on exactly the checks that were red on the seed ends `needs_person` (exit 9), restart or no, since a fresh builder starts from the same seed. A round that changes which checks fail lets the run go on.
- **`--critic none` runs a builder gated by the check alone.** It's the plain single-builder arm the full run is measured against.
- **`--holdout <command>` scores each build with a check no seat ever sees.** Or `holdout` in a config file. After every iteration that built, whatever the check and the critic said, volley runs the command over a private temporary copy of the build root, with the check's environment plus `VOLLEY_BUILD_ROOT`. Exit 0 is a pass, and a JSON object with `passed` and `total` (and an optional `by` map of category to `[passed, total]`) on the last line of stdout is the score. Each iteration's `summary.json` records it as `holdout`, the raw output is kept as `iterations/NNN/holdout.log` in the run's state directory, and the run summary carries `comparison.holdout_trajectory` and `comparison.holdout_final`. The holdout measures and never gates: its command, files, output and score reach no prompt, feedback, tool result, progress event or workspace file, and never change a run's status or exit code. Because it runs in a copy, anything it writes is gone before the next seat, change list, gate-edit guard or `--git` checkpoint looks. The copy carries only links that stay inside the build root, plus volley's own linked `node_modules`, and `holdout.log` names any it left out. Refused before any spend: a command that names a path inside the workspace (read as `sh` reads it), a state directory inside the workspace, a program that isn't on `PATH`, an absolute script that doesn't exist, and any holdout inside the sandbox. Those checks compare paths through symlinks, and without regard to case on macOS and Windows. A holdout that can't start, can't be copied or runs past 20 minutes is recorded as failed and the run goes on. `volley critique`, `volley acp` and protocol mode refuse the setting, since each would show its results.
- **`--ladder` lets the builder climb by model as well as by effort.** Or `ladder` in a config file, or `VOLLEY_LADDER`. Each rung is a model, an effort, or `model@effort`, as in `haiku@high,sonnet@high,opus@high`. The effort ladder moved cost by about a tenth, while a change of model changes the price several times over, so the model is the step worth climbing. A model rung stays on the builder's provider, and builds climb as on the effort ladder: one rung after each build that didn't end the run, the top rung repeating. `--effort-ladder` still works and means a ladder of effort-only rungs; setting both is refused. Each build prints its rung with both parts (`[iter 2] rung sonnet@high (climbed: check_failed)`), each iteration's `summary.json` records `rung_model` beside `rung`, and the run summary carries `comparison.rung_models`. `comparison.ladder_flat` counts a change of model as a climb, and a rung naming the builder's own model as none. An effort word in the wrong case (`High`) is refused instead of being read as a model, and `volley matrix` refuses a base config whose ladder names a model when `--builders` sweeps models.
- **`volley matrix --arms <file>` sweeps named arms.** The file is `{ "task": ..., "arms": { name: partial config } }`, each arm laid over the base config, beside or instead of `--builders` and `--critics`, so a sweep can compare whole arrangements and not only model pairs. Every arm is checked and resolved before the first run. Runs go repeat by repeat across the arms, under run ids fixed by task, arm and repeat (`t1-a1-r02`). A run with a finished summary is read back instead of run again, so a stopped sweep picks up where it stopped; an unfinished state directory is moved aside to `<run id>.void-N`. `--shard i/n` takes every nth run so several workspace clones share one sweep, and a `STOP` file in the sweep's output folder ends it between runs. Each run is bracketed on stderr by `=== run <id> start ===` and `=== run <id> end: <status> ===`. The table and `--json` gain trusted passes, false passes and the holdout score after build 1 and at the end. A sweep with arms, or with a holdout, writes under the state root and never the workspace, because its summaries carry holdout results.
- **Each iteration's archive keeps what the run wrote.** `iterations/NNN/changes.patch` is the build root against the run's baseline, untracked files included, capped at 512 KB and marked when cut (`patch_truncated` in the iteration's `summary.json`). A Claude seat's trajectory doesn't record tool inputs and a discarded worktree leaves nothing behind, so this was unrecoverable before. It writes only to the run's state directory and make no model call.
- **`--lean-seats` runs the read-mostly Claude seats in a smaller Claude Code session.** Or `lean_seats` in a config file. Before it works, a `claude_cli` critic's session writes about 18,000 tokens to the prompt cache, most of it definitions of tools it never calls and Claude Code's own system prompt. With the flag, the critic gets only the tools the job uses (Read, Grep and Glob), no MCP servers, and volley's seat prompt as the whole system prompt. Allow rules, deny lists, settings blocks, the verdict schema and setting sources are unchanged, so the critic still can't write or run a shell, and the builder's session is never touched. On no-op sessions a lean critic wrote 77% fewer cache tokens, about 14,000 tokens a session, so the share is smaller on a real review. The cost is Claude Code's own guidance, and its effect on review quality isn't measured yet, so the flag is off by default. A run that asks for lean seats with the critic off `claude_cli` is refused before any model call. A lean run resumes lean, `--dry-run` says the critic runs lean, and `volley critique` takes the flag too.

### Removed
- **`--tester` is retired.** `--tester` is refused whatever its value, with exit 5 and a message naming what replaced it: the full run, `--verify always`, which writes a failing test for each contract item before the first build, checks each on the seed and locks the ones it keeps. `tester: on` in a config file and `VOLLEY_TESTER=on` are refused the same way; `off` still reads as nothing, so an older run's `config.json` resumes, and one that recorded the tester on is refused. `--tester-model` now applies only to the full run's tester. `volley acp` has no tester seat. The `tester_passed_early` status keeps its exit code 2, though no run reaches it now.
- **`--critic-prefilter`, added since v0.12.0, is gone before its release.** It is refused whatever its value, naming the full run's verifier and the harness's re-runs of what it claims as what replaced it. `prefilter_cost_usd` stays in the result and the summary, always 0.

### Fixed
- **A `--worktree` run works in a pnpm 11 repository.** pnpm 11 read the worktree's linked `node_modules` as stale and tried to reinstall, which aborted any check run through `pnpm exec`. When the worktree's `node_modules` is the workspace's, linked, volley now sets `pnpm_config_verify_deps_before_run=false` for the check, the holdout, the builder's shell and a `claude_cli` builder's session, and sets nothing otherwise. The link no longer shows up as `added node_modules` in the change report, and is no longer committed by `--git` checkpoints or the salvage commit.
- **The harness's re-runs of a verifier's commands can't read the state root.** Each re-run runs the builder's code, and the tail of a confirmed failure goes into the next builder's prompt, so a build that printed a file under the state root could hand a hidden test to the builder. The re-runs now start under the gate check's confinement. Under `volley acp`, a re-run of a command you didn't allow in the verifier's session asks first.
- **Under `volley acp --verify always` the tester's tests ask before they run.** Each seed-check command asks on a prompt showing the command, and each hidden test on a prompt naming its item id alone. Hidden tests run in copies beside the state root, which every seat's sandbox denies, and `volley acp` refuses with exit 5 where that can't be held.
- **`pnpm` runs in a sandboxed `claude_cli` verifier and builder.** The sandbox may read corepack's cache, unless the cache is or holds the state root, and pnpm's and npm's user config point at nothing, so the seat is handed no credential.
- **A `--worktree` run works in a workspace of packages, and under a sandboxed builder.** Each workspace package's `node_modules` is mirrored into the worktree, with links to workspace packages pointing at the worktree's own. The root `node_modules` is a real directory of links, so a tool's temporary files land inside the build root and a sandboxed builder can load `vitest.config.ts`. The mirrors stay out of commits, the change report and the patch.
- **A verifier can run the gate's own command, and an item that names it takes the gate's result.** The verifier's copy carries a working install. An item left at `cannot_verify` whose command is exactly the run's gate takes the result of the gate the harness ran green that round. A claimed `pass` or `fail` is re-run as before.

### Changed
- **Built on fascicle 0.19.1 and checkride 0.25.0.**

### Internal
- **`keyframes.md` states v4's intent.** Its Intent now describes the build step with a verdict, and its constraints were revised for the full run, with the hidden holdout's constraint new. The build's record is in `.plumbbob/builds/2026-11-22-volley-v4-a-build-step-with-a-verdict-you-can-trust/`.
- `research/specs/volley-v4-followups.md` sorts the v4 build's parked items into a next build, to be planned after the first marked real runs.
- `research/lean-seats-measurement.md` records what a Claude seat writes to the prompt cache before it works: about 18k tokens, most of it tool definitions a read-only seat never uses.

## v0.12.0 — 2026-11-09

### Added
- **`--effort-ladder low,medium,high` runs each build one effort rung further up, off by default.** Or `VOLLEY_EFFORT_LADDER`, or `effort_ladder` in a config file. Rungs come from `low`, `medium`, `high`, `xhigh`, and `max`, and the top rung repeats. A build climbs only after one that didn't end the run, and it records why: `check_failed`, else `critic_rejected`. Each build prints its rung (`[iter 2] rung medium (climbed: check_failed)`), and each iteration's `summary.json` records `rung`, `climbed` and `effort_ignored`. On `claude_cli` the effort reaches Claude Code as `CLAUDE_CODE_EFFORT_LEVEL`. On `ollama` and `lmstudio`, which ignore effort, the ladder is flat and config warns. A resumed run keeps its ladder and picks up at the rung it had reached.
- **`--critic-effort` sets the critic's effort on its own.** Or `VOLLEY_CRITIC_EFFORT`, or `critic_effort` in a config file. It takes the same five levels and defaults to `high` once a ladder is set. With neither set, the critic is sent no effort, as before.
- **`--tester on` writes a failing test from the criteria before the first build, off by default.** Or `VOLLEY_TESTER`, or `tester` in a config file. The tester runs on the critic's seat at the critic's effort; `--tester-model` (or `VOLLEY_TESTER_MODEL`) overrides the model. It writes only tests and fixtures under the gate paths, never `package.json`, a `*.config.*` file or `.github/`, and has no shell. The check must then fail. If it passes, the run ends as `tester_passed_early` (exit 2) with no builder spend. The tester needs a check, and a tester on any provider but `claude_cli` needs the same containment a builder does. Its spend (`tester_cost_usd`) and writes (`tester_changes`) are recorded apart, so its test isn't counted as a builder gate edit, and the critic reviews the tester's test, reporting any problems in an optional `test_findings`.
- **The tester runs under `volley acp` too.** Its writes go through Zed's approval prompts with their diff, as the builder's do, and a path it may not write is refused before you're asked. A `claude_cli` tester is refused at startup. Round 1 shows the tester's test and the build as two headings.
- **`volley run --protocol runciter.run/1` lets runciter's `process` kind run volley with no adapter.** volley reads one `RunInput` on stdin, writes exactly one `RunOutput` on stdout, puts `runciter.progress` and `runciter.usage` lines on stderr, and exits 0, 1 or 2 by the protocol's own table. It maps the input as runciter's `volley` kind did: the agent's prompt plus `context.md`, the task's criteria, the check from the stage's `verify`, state under the run directory, and the critic's last feedback as a `critic-feedback.md` artifact. It refuses `--worktree`, `--git`, `--json` and a positional prompt. The README's new "Run volley from runciter" section has an agent-file example and the exit table. `volley run` is now another name for `volley`.

### Changed
- **Each iteration of a run's trajectory has two more spans.** The flow gained `test` and `work` branches, which pass straight through when the tester is off, so the builder's and the critic's calls, the output, and the exit codes are unchanged; the diagram draws the new branches.

### Internal
- `keyframes.md` lists `src/protocol/` under M1 (cli), and its C2 constraint now covers the tester. The build's record is in `.plumbbob/builds/2026-11-08-move-1-tester-seat-effort-ladder-and-runciter-run-1/`.

## v0.11.1 — 2026-11-04

### Internal
- **volley's intent is written down in `keyframes.md`.** It holds four principles, a seven-part map of `src/`, eleven constraints and eight scenarios, each linked to the test or rule that holds it, twelve decisions, one open question and five ideas not yet built. `AGENTS.md` tells agents how to treat each kind of item, and `CLAUDE.md` imports it, so Claude Code reads it.
- **`pnpm check` checks `keyframes.md` against the repo.** A new `intent` check runs `keyframes check --strict`, from `@robmclarty/keyframes` 0.3.0 as a dev dependency. It fails when a test, rule or path the plan points at is renamed or moved, or when the plan picks up a warning. It's a gate for developing volley and never runs in a volley run.
- **Agents ask before changing `keyframes.md`.** Claude Code asks before it edits the file or runs a shell command that names it. A pre-commit hook shows a macOS dialog before any commit that changes it can land, whichever agent made the change, and refuses where no dialog can be shown. A clone turns the hook on with `git config core.hooksPath .githooks`.
- **The published package is unchanged.** No command, flag or output changed since v0.11.0.

## v0.11.0 — 2026-11-02

### Added
- **Each iteration's `summary.json` lists the builder's turns as `builder.steps` (#7).** Each turn's request size (`input_tokens`), round trip, prefill and decode times where they can be told apart (`timing_basis` says how: Ollama's own durations, derived from them on the ai_sdk transport, which leaves `prompt_eval_duration` out, or the time to the first streamed chunk), and how many characters each tool result added. It shows whether a long local session that slows down spends its time reading the prompt or generating. The README gives a `jq` line to read them.
- **`--builder-trim-history <tokens>` trims a long tool-loop session's older tool results, off by default (#7).** Or `VOLLEY_BUILDER_TRIM_HISTORY`. Above that estimated request size, a turn sends older tool results as one-line stubs: a read of a file a later call changed says so, and any other result names its call and size. The last six turns, and every message that isn't a tool result, go as they were. The cut moves at turn boundaries every eight turns, and only once the trimmed request has grown past the size again, so a local runtime's cached prefix holds between moves. Experimental: it stays off until a long local session is shown to run faster with it on.

### Fixed
- **A Claude seat's file tools stay in the build root (#10).** The builder's allowlist passed `Write`, `Edit`, and `MultiEdit` bare, and a bare allow rule approves every path on the machine, so a `claude_cli` builder could write anywhere you can. The builder's file tools are now only `Read(/**)` and `Edit(/**)`, and the critic's only `Read(/**)`: rules anchored at the session's working directory, which is the build root. Both leave out the bare `Grep` and `Glob` entries, which only reached outside it. Claude Code matches no `Write(path)` or `MultiEdit(path)` rule, so an `Edit` rule is what covers the Write tool. Both seats also run with Claude Code's `blockWritesOutsideWorkingDirectories` and `blockReadsOutsideWorkingDirectories` settings, which refuse file tools outside the build root in every permission mode, `bypassPermissions` included. `--dry-run` names the Claude Code version and warns below 2.1.314, where the write block goes unenforced, or 2.1.257 for the read block; it never refuses. `Bash` is still unconfined.
- **A `claude_cli` seat under `VOLLEY_AUTH_MODE=oauth` gets neither seat's key.** v0.10.1 kept `OPENROUTER_API_KEY` and `ANTHROPIC_API_KEY` from every process volley starts, but the Claude CLI under `oauth` inherits the whole environment to reach its login, so it got `OPENROUTER_API_KEY` and handed it to every command it ran. fascicle 0.17.7's `omit_env` keeps both out, and under `api_key` the configured key still reaches the CLI.
- **The `ANTHROPIC_API_KEY` warning fires only when the CLI is handed the key.** It warned whenever the key was set, but only `VOLLEY_AUTH_MODE=api_key` passes it to the Claude CLI; under `auto` and `oauth` the CLI gets no key and stays on its login. It now warns under `api_key` when a seat runs on the Claude CLI, and `.env.example` no longer says `auto` forwards the key.

### Changed
- **Built on fascicle 0.17.7.** Besides `omit_env`, a `volley acp` thread takes its title from its first prompt, the default retry policy makes 4 attempts over 7 to 10 s before a provider failure gives up, up from 3 over 1.5 to 2.5 s, and provider errors name what to check.
- **A `claude_cli` seat that can't authenticate on the subscription login says what to try (#9).** Claude Code says `--bare` will become `claude -p`'s default, and a bare run never reads the login, so `auto` and `oauth` seats will stop authenticating until fascicle passes the opt-out. Volley's error now names `VOLLEY_AUTH_MODE=api_key` and volley#9, and the README says what the change means.
- **`ResolvedConfig` has `builder_trim_history`.** It's required, so SDK code that builds one by hand needs it (`null` for off).

### Internal
- **Tests drive the real engine against a stand-in `claude` that records its argv and environment**, and pin the allowlists, the settings blocks, and each auth mode's environment. The history trim runs through fascicle's real tool loop, where `assert_prefix_stable` holds between boundary moves and fails across one.

## v0.10.1 — 2026-11-01

### Fixed
- **No process volley starts can read a seat's key.** `volley acp` already kept `OPENROUTER_API_KEY` and `ANTHROPIC_API_KEY` from the check and the builder's commands, but a plain run handed both to the check (which runs the tests the builder wrote), to a tool-loop builder's `bash`, and to volley's own `git` and `checkride doctor` calls, where a git filter, textconv, or fsmonitor named in a repo config the builder wrote could read them. Every child process now gets volley's environment less those two keys. A `claude_cli` seat under `VOLLEY_AUTH_MODE=oauth` still inherits the whole environment, as the Claude CLI's login needs.

### Internal
- **An ast-grep rule, `spawn-sets-env`, fails any child process in `src/` that leaves `env` out**, and a test runs volley's git calls through a planted filter that dumps its environment, which must show neither key.

## v0.10.0 — 2026-10-27

### Added
- **A builder sees what the last check said (#6).** When the previous iteration's check failed, the builder's prompt carries a `PREVIOUS CHECK RESULT` section: the exit code, the failing slots, and an excerpt capped at 6,000 characters, taken from checkride's digest (volley now runs `pnpm exec checkride --json --digest` and archives `check/digest.md`), else the start of each failing slot's raw output, else the end of a command's output. A resume rebuilds it from the archive, and a check the user rejected under `volley acp` reads as never having run, not as failed.
- **A tool-loop builder's last steps count down (#6).** The last five steps of a session, or a tenth of a longer budget, end with a note of how many are left and the command that runs the check, and the last says that only `finish` runs on it. When a session hits its step limit, the next prompt says so and asks for the check first.
- **`--builder-max-output-tokens <n>` caps a tool-loop builder's output per turn (#6).** Or `VOLLEY_BUILDER_MAX_OUTPUT_TOKENS`. Reasoning counts, and Ollama gets it as `num_predict`. An ollama or lmstudio builder is capped at 16,384 by default, an openrouter one only when you set a cap. A turn cut off before it calls a tool costs that step instead of ending the session, and each iteration's summary counts those turns as `builder.truncated_turns`.
- **`builder_max_steps_hits` counts the builder sessions that ran out of steps (#6).** It's on `RunResult`, so `--json` and `summary.json` carry it, since the warning each one prints goes to stderr, which `--json` silences.

### Changed
- **Reads don't count against `--builder-max-tool-calls` (#6).** `read_file`, `search_files`, and `list_files` are read-only, so a builder that batches them gets them all, and past the cap the next request names the calls that were dropped. Above a cap of one, step 2 of the builder's prompt no longer names the cap.
- **The builder is asked to check as it goes (#6).** In a checkride workspace it's told to run `pnpm exec checkride --digest` after each batch of edits and to read `.check/digest.md` before any slot's raw output, and both harness prompts say to verify after each batch of edits, not only before finishing.
- **`RunResult` has `builder_max_steps_hits` and `ResolvedConfig` has `builder_max_output_tokens`.** Both are required, so SDK code that builds either by hand needs them.

### Fixed
- **A contained `--worktree` run keeps its work.** The sandbox image has no git identity, so volley's own commits failed inside it: the salvage commit that keeps a converged run's work on `volley/<run id>`, the `--git` checkpoints, and the squash merge. They now fall back to `volley <volley@volley.invalid>` for whatever git lacks, and an identity you configured still wins.
- **A failing slot's raw output is read only from inside the check directory.** Slot names and output files come from a summary the builder could have written, and a `../` in one could put a file from outside it in front of the critic or the next builder.

### Internal
- **Built on fascicle 0.17.1**, which names a turn's dropped tool calls to the model and can go on past a turn cut off at its output cap.
- **The publish workflow keeps its OIDC identity out of the job that runs dependencies.** A `build` job verifies the tag, installs, runs the gate, builds, and packs with read-only permissions, and a separate `publish` job holds `id-token: write` behind the `npm-publish` approval and publishes that tarball with `--ignore-scripts`.
- **The tests drive the step countdown, the per-turn cap's read-only reads, and the output cap through fascicle's real tool loop**, against a stand-in OpenAI server that now takes several calls a turn and can end one on `length`.

## v0.9.0 — 2026-10-20

### Added
- **`volley critique` checks and critiques a change already made, once, with no builder (#3).** The change is everything that differs from `--baseline` (default HEAD), committed or not, untracked files included, and the critic sees what a run's critic sees, so critics can be compared on fixed, known-good and known-bad changes without paying for builder turns. It exits 0 on approval over a green check and 2 when the critic asks for changes or the check is red (status `rejected`). Every builder or loop flag, and `--config`, is refused by name (exit 5), and a `--baseline` that isn't a commit fails before any state is written. `run_critique` is exported for harnesses.
- **`--builder-max-tool-calls <n>` lets a tool-loop builder make several tool calls a turn (#4).** Or `VOLLEY_BUILDER_MAX_TOOL_CALLS`; the default stays 1, since some model and runtime pairs return parallel calls badly. Above 1, the builder's prompt asks it to batch independent reads but make one change or command per turn. The cap is recorded with the run and kept on resume.
- **Each run names its state directory.** `RunResult`, and so `--json` and `summary.json`, carry `run_state_dir`, and a run prints `state: <dir>` when it starts and in its final summary. `--dry-run` names the state root.
- **`sandbox_run_args` mounts a contained run's own state directory.** Its `run_state` option binds the host's `<root>/<run id>/` at that run's directory under `SANDBOX_STATE_ROOT`, never the whole root, so the builder inside can't read or rewrite another run's state. `default_state_root` and `SANDBOX_STATE_ROOT` are exported.

### Changed
- **Run state leaves the workspace by default (#5).** Without `--state-dir`, a run's config, summary, trajectory, feedback, verdict, and iterations go to `<root>/<run id>/`, where the root is `$XDG_STATE_HOME/volley`, else `~/.local/state/volley`, as under `volley acp`. A check that reads every file, dot-directories included, no longer fails from the second iteration on over volley's own feedback. A harness that read `<workspace>/.volley/` reads `run_state_dir` instead. A run directory volley can't write is a configuration error (exit 5), and inside the sandbox the message names the mount. The critic's "prior iteration state" line now drops by default, since the iterations sit outside the tree it reads.
- **`volley resume <id>` finds a run from any directory**, under `--state-dir` or the default root, and falls back to the workspace's `.volley/` for a run an older volley started. It refuses a run directory with a symbolic link in it, an id that isn't a run id, and a critique, which has nothing to resume.
- **A resume on the host runs only a config this machine signed.** volley signs each run's `config.json` (as `config.sig`) under a key kept at `$XDG_CONFIG_HOME/volley/run-key`, else `~/.config/volley/run-key`, and signs nothing inside the sandbox, so a contained run's builder can't plant a check or seat for a host-side resume to run. A config without a valid signature (a contained run's, another machine's, an older volley's, or one edited by hand) resumes only with `--trust-config`, which first shows the check and seats it's about to run, escaped so a planted control sequence can't disguise them. Resume a contained run inside its container.
- **`ResolvedConfig` has `mode` and `builder_max_tool_calls`, and `RunResult` has `mode` and `run_state_dir`.** All are required, so SDK code that builds either by hand needs them. `resolve_config` always sets `state_dir`, where null still means the workspace's `.volley/`. `RunStatus` gains `rejected`, and a critique's `comparison.builder_transport` is null.

### Fixed
- **`search_files` and `list_files` on a file path search or list that file.** They walked it as a directory and answered "no matches", which led a local critic to reject a sound change. A path that doesn't exist now says so.
- **A critic verdict with null `feedback` or `unmet_criteria` reads as empty.** A critic that holds tools isn't constrain-decoded, and such an answer failed schema validation and exited 6.
- **A `--state-dir` inside the workspace stays out of the builder's work.** Its files showed up in the change list the critic reads and were committed by `--git` checkpoints. A `--state-dir` that is the workspace itself is refused (exit 5).

### Internal
- **The tests keep run state and the signing key out of your home directory.** A setup file gives each test file its own `XDG_STATE_HOME` and `XDG_CONFIG_HOME`, and fails a file that leaves a test run in the real state root or makes the real key.

## v0.8.0 — 2026-10-19

### Added
- **`volley acp` runs volley from Zed.** It serves volley over stdio as an Agent Client Protocol agent, so Zed's agent panel, or any ACP client, can drive it. Each prompt is a fresh volley run on the open project. The builder's work streams in as the reply under a **Round N** line, the check runs as a command card, the critic's verdict shows as a thought, and the turn ends with a summary. Edits and commands go through the editor's permission prompts. Outside volley's sandbox container, every builder command and every check asks first, Auto mode isn't offered, and neither the commands nor the check can read `OPENROUTER_API_KEY` or `ANTHROPIC_API_KEY`. Run state goes under `$XDG_STATE_HOME/volley`, never the repo. It requires the four seat flags and refuses `--worktree`, `--git`, `--json`, and a `claude_cli` builder (exit 5). The README covers the Zed setup and a check to run by hand.
- **Either seat can run on OpenRouter.** `--builder-provider openrouter` and `--critic-provider openrouter` reach a hosted model with one `OPENROUTER_API_KEY`, from the plain CLI as well as `volley acp`, and `VOLLEY_OPENROUTER_URL` overrides the endpoint. An OpenRouter builder runs volley's own tool loop under the same containment gate as a local one, and an OpenRouter critic gets the local critic's retry and fallback. OpenRouter reports its own charge, so `--max-cost-usd` trips on it. An unset key is a configuration error (exit 5).
- **`--state-dir <root>` keeps run state out of the workspace.** Each run's state goes to `<root>/<run_id>/`, and `state_dir` in a config file does the same. `volley resume <id> --state-dir <root>` finds a run there. Without the flag, state stays in `.volley/` as before.
- **`run_volley` takes per-seat tools, a builder approval handler, and a trajectory sink.** All three are optional, and a run without them is exactly what it was.

### Changed
- **`ResolvedConfig` has `state_dir`.** It's required (`string | null`), so SDK code that builds a `ResolvedConfig` by hand instead of through `resolve_config` needs it. Null keeps the run's state in `.volley/`.

### Fixed
- **A local critic that runs out of steps falls back instead of failing the run.** Since fascicle 0.10.1, a critic that spent its step budget reading files threw straight past the retry and the fallback, so the run exited 6, and `--dry-run`'s canary exited 5. It now goes straight to judging without tools. A fallback verdict now says why: `degrade_cause` (`stream_error` or `step_exhaustion`) on the critic record, `critic_degrade_causes` in the summary's comparison block, and `deg:stream` or `deg:steps` in the matrix flags.
- **Stopping a run mid-check now stops the whole check.** A stop killed only the check's shell, which left a test runner's workers, or a server the check started in the background, still running. The check now runs in a process group of its own, and a stop kills all of it.

### Internal
- **Built on fascicle 0.16.3 and @agentclientprotocol/sdk 1.8.0.**
- **The tests drive a whole volley turn through an in-process ACP client**, against a stub model server. The live check in Zed is scripted in the README and was run by hand. Its one miss, the check's card losing its command look while it asks, waits on robmclarty/fascicle#16.
- **The flow diagram's critic retry and fallback rows name every provider but `claude_cli`.**

## v0.7.0 — 2026-10-16

### Added
- **Each seat can use its own model server.** `--builder-url` and `--critic-url` (`builder_url` and `critic_url` in a config file) point the builder and the critic at different machines even when both run on the same provider, such as two Ollama servers. A seat without a URL of its own uses the provider's env var (`VOLLEY_OLLAMA_URL` or `VOLLEY_LMSTUDIO_URL`), then the default, never the other seat's. Everything a seat sends goes to its URL: its model calls, the Ollama prewarm and context check, and the `--dry-run` probe and critic canary. Inside the sandbox, a loopback seat URL crosses to `VOLLEY_MODEL_HOST` on its own port. Both URLs carry over to `volley resume` and to every `volley matrix` pairing. A URL on a `claude_cli` seat, or one that isn't plain http(s), is a configuration error (exit 5).

### Changed
- **Ollama seats need ai-sdk-ollama 4.3.0 or later.** Before 4.3.0 it streams a thinking model's reasoning only when a request sets `think`, which volley never does, so the reasoning vanished from the terminal and the trajectory and the phase's throughput read high. volley now declares the floor as an optional peer: pnpm warns about an older copy, npm refuses it with ERESOLVE, and an install without ai-sdk-ollama is unaffected.
- **`--dry-run` probes the critic's model endpoint too.** Each local seat's endpoint is probed, once for a server both seats share, so a `claude_cli` builder with a local critic now gets a reachability check before the canary, and an unreachable endpoint is named with its seat.
- **`ResolvedConfig` has `builder_url` and `critic_url`.** Both are required (`string | null`), so SDK code that builds a `ResolvedConfig` by hand instead of through `resolve_config` needs them. A run saved by an earlier version resumes with both null.
- **An empty `VOLLEY_OLLAMA_URL` or `VOLLEY_LMSTUDIO_URL` means the default.** It used to fail the run with a configuration error.

### Fixed
- **An IPv6 loopback model URL reaches the host from inside the sandbox.** `http://[::1]:…` was never crossed to `VOLLEY_MODEL_HOST`, because `URL` keeps the brackets in the hostname.

### Internal
- **Built on fascicle 0.14.0, TypeScript 7, and tsdown.** tsdown replaces tsup, whose declaration build needed a compiler API TypeScript 7 no longer exports. The published files keep their names and exports, and the bundles now keep their source comments. The dev toolchain moves to checkride 0.14.0, fallow 3.33.1, oxlint 1.88.0, vitest 5.0.4, and @ast-grep/cli 0.50.0, alongside ai 7.0.140, undici 8.12.1, and cac 7.1.0, and `pnpm audit` is clean.
- **The throughput docs mark the gap that remains on Ollama.** A turn whose only output is a tool call still reports a rate far too high until fascicle times those turns another way (robmclarty/fascicle#12).
- **An integration test holds each seat to its own server.** It runs real engines against two stand-in Ollama servers, and the local-provider tests no longer reach a developer's own Ollama.

## v0.6.1 — 2026-10-14

### Fixed
- **`--worktree` now isolates a Claude builder.** The `claude` session started in the workspace instead of the worktree, so under `--worktree` a `claude_cli` builder edited your checkout while the check, the checkpoints, and the change report the critic reads all looked at the untouched worktree. Claude sessions now start in the worktree; `.volley/` run state stays in the workspace as before, and local-model builders, whose tools were already rooted in the worktree, are unaffected.

### Internal
- An integration test runs the real engine against a stand-in `claude` binary and checks that the builder's write lands on the run branch, not in the workspace.

## v0.6.0 — 2026-09-27

### Added
- **The container spec is exported from the package root.** `sandbox_run_args`, `network_run_args`, `SANDBOX_NETWORK_NAME`, `SANDBOX_NETWORK_SUBNET`, and the `SandboxNetwork` type are now public, so a harness that launches volley's container renders volley's own hardened `docker run` flags instead of a copy that drifts from them. `sandbox_run_args` gains `labels` (one `--label KEY=VALUE` each, so a caller can find and reap its containers), and `store_volume` is now optional: leave it out and no pnpm store is mounted.
- **`--run-id <id>` names a run.** The id names the run's `.volley/` state and its `volley/<id>` branch in place of a fresh UUID, so a harness that owns the id finds the run in both. Ids are limited to letters, digits, `-`, and `_`, starting with a letter or digit; anything else is a config error before any spend, and the CLI refuses a bare-number id rather than silently dropping its leading zeros.

### Fixed
- **Runs started from the SDK run their check.** `resolve_config` now resolves the check the way the CLI always did. It used to return `'none'` for every config, so an embedded run ran no check even with `check: 'auto'` in a checkride workspace or with a command check.

### Internal
- The version skill bumps `package.json` after writing the changelog, so pnpm's clean-tree check no longer blocks it.

## v0.5.4 — 2026-09-25

### Added
- **A diagram of the loop, drawn from the code.** The README's new "The flow" section shows the real composition: the branch that skips verification once the builder alone crosses the cost cap, the critic's retry-then-tool-less fallback for local models, and the guard that stops the loop. fascicle's `describe.diagram` renders it from `src/flow.ts`, and `pnpm diagram` prints it from a checkout.

### Changed
- **The trajectory's flow structure includes the builder and the critic.** They now appear as children of `build` and `critique` in the tree a run records at its start, so the fascicle viewer draws both model calls, and the critic's retry and fallback, before the run reaches them. Live output, verdicts, and exit codes are unchanged.

### Internal
- Built on fascicle 0.12.13. A test holds the `src/flow.ts` header diagram and the README's copy to `describe.diagram`, so neither can drift from the code.

## v0.5.3 — 2026-09-24

### Fixed
- **Local phases report a true decode rate.** The `throughput` block for Ollama and LM Studio builder and critic phases was labeled `basis: 'decode'` but still counted prompt prefill, because fascicle started the clock on the stream's opening framing rather than the first token. Rates now exclude prefill and read higher than the ones v0.5.2 archived; `claude_cli` rates are unchanged.

### Changed
- **A local stream that dies before its first token is retried by the engine.** fascicle now treats that failure as retryable on the ai_sdk transport, as it already did on native, so some local-critic stream deaths are absorbed before volley's critic retry and tool-less fallback see them.

### Internal
- Built on fascicle 0.12.10.

## v0.5.2 — 2026-09-24

### Added
- **Tokens per second for each phase.** The iteration archive (and `PhaseRecord`) gains a `throughput` block for the builder and the critic: the rate, whether it is a pure decode rate or blended with network and prefill, the output tokens, and the model's own time. `claude_cli` phases get a blended rate from the CLI's reported API time, so local models and Claude compare on speed as well as on iterations and cost.

### Changed
- **One clock for every provider's phase durations.** `duration_ms` in the iteration archive is the measured wall clock of the builder's whole call and of the critic's whole retry-then-fallback sequence, failed attempts included. `claude_cli` phases used to report the CLI's own figure; they now include its startup time and compare directly with local phases.
- **The trajectory shows the model calls as steps of their own.** The builder, the critic, and the critic's retry and tool-less fallback now appear nested under `build` and `critique`, so the fascicle viewer shows where a local critic retried or fell back. Live output, verdicts, and exit codes are unchanged.
- **Stray arguments are rejected.** `volley bogus` now exits 3 with "Unused args" instead of silently ignoring the extra argument.

### Fixed
- **Local phases no longer archive a duration of 0.** Every Ollama and LM Studio builder and critic phase recorded `duration_ms: 0`, because the duration was only ever read from what the `claude` CLI reports.
- **undici 8.11.0** closes GHSA-4cwx-7wf7-3272.

### Internal
- Built on fascicle 0.12.9 (up from 0.9.5), checkride 0.13.0, vitest 5, and TypeScript 6. The run's topology now lives in `src/flow.ts` under a diagram of the flow, with the step bodies in `src/phases.ts` and the stopping rules in `src/loop_state.ts`; `gate`, `initial_state`, and `status_of` are still exported from the package root.
- The check gate adds fallow's duplication slot, and exports nothing outside their module used are gone.
- Pushing a `vX.Y.Z` tag publishes to npm through trusted publishing with provenance and cuts a GitHub Release, and `CHANGELOG.md` now ships in the npm tarball.

## v0.5.1 — 2026-09-16

### Changed
- **Published as `@robmclarty/volley`** — the bare `volley` name on npm belongs to an unrelated project. The binary is still `volley`; config files import `VolleyConfig` from the scoped name.
- **License is Apache-2.0**, with the license file now in the tree, matching fascicle, checkride, plumbbob, and ridgeline; the manifest had said MIT and shipped no license text.
- **README corrections.** Anthropic paused its programmatic-billing change on 2026-06-15 rather than shipping it, so the cost-cap section no longer claims subscription runs are metered; the trajectory viewer is named by the bin fascicle actually ships; ridgeline is linked.

### Added
- A README **Status** section saying what this is — a personal research harness at v0.x with pinned substrates and no support commitment — and where the design record lives.
- **GitHub Actions CI**: the full checkride gate plus a build on every push to `main` and every pull request.

### Internal
- Public-facing docs, code comments, and test names no longer cite spec decisions by their internal ids. The specs under `research/` and the build logs under `.plumbbob/` remain the decision record, ids included.
- The `/version` release skill no longer claims volley has no remote. It still marks a release with a bare `vX.Y.Z` commit and leaves pushing to the operator, and its verify note names the current checkride slots.

## v0.5.0 — 2026-09-16

### Changed
- **`volley matrix` row and run-state shapes.** A row is now a seat aggregated over its attempts (`runs`, `converged`, `mean_iterations`, `mean_wall_clock_ms`, `mean_cost_usd`, `reason`, plus every `attempt`) rather than one run's fields, and per-attempt state moved from `.volley-matrix/<builder>__<critic>/summary.json` to `…/run-NN/summary.json`. Both `--json` consumers and on-disk readers of the v0.4.1 layout need updating.

### Added
- **volley sees what the builder changed, and says so.** Every iteration now diffs the build root against a baseline captured before the first iteration, and hands the result to the two places that were flying blind. The **critic prompt** carries the changed-path list, so a critic reviews a change instead of re-reading a tree the deterministic check already blessed (paths and statuses only — never diff hunks, so a 32k-context local critic's prompt stays bounded). The **run summary** gains `comparison.gate_edits`, and each iteration archive carries its own change set.
- **`volley matrix --repeat N`.** Each seat now runs N times (default 1) and the row reports a pass *rate* over those attempts, because one run is the only thing n=1 can honestly report on: local runs are stochastic, so a single sample supports a hard failure and nothing else — not iterations-to-converge, not wall clock. Each aggregate names the population it is over: `iters` averages the converged attempts only, `wall` and `cost` average every attempt that reported one, and salvage is a ratio of totals rather than a mean of ratios. Every attempt's run state is kept (`.volley-matrix/<builder>__<critic>/run-NN/summary.json`), and the whole sweep is written to `.volley-matrix/matrix.json`.
- **The matrix table says *why* a seat fell off.** `budget_exhausted` is a status, not a diagnosis. A row's new `why` column names the failing check slots, the criteria the critic still judged unmet, a cost cap, a gate edit, or the error that broke the run; `flags` separates what qualifies a pass (`deg` for a degraded critic, `gate` for a builder that edited the gate) from what explains a failure. Mean cost per run joins the table, and every attempt's full detail — status, verdict, failing slots, unmet criteria, gate edits — is in the `--json` aggregate.
- **`comparison.unmet_criteria` in the run summary**: what the critic still judged unmet when the run stopped, verbatim, so a non-converged run says what it was missing rather than only that it stopped. Archived per iteration too.
- **Gate-edit detection.** Changed paths matching the *gate* — the tests, fixtures, and check configuration that decide whether the work passes — are called out to the critic, warned about on stderr, and recorded in the summary. This mechanizes the by-hand verification `research/reckon-local-run-finding.md` recommends making routine: a green check plus an empty `gate_edits` is worth more than a green check alone, because a builder can also pass by editing the test. Reported, not refused, by default (plenty of tasks are legitimately about the tests); `--fail-on-gate-edit` halts the run with the new **exit 8** instead, and beats success rather than losing to it. `--gate-paths` / `gate_paths` replaces the built-in pattern list, and `--dry-run` predicts the posture — including a warning that the refusal cannot fire outside a git repository.

### Fixed
- **`volley --version` reports the real version.** It was a literal in `src/cli.ts`, frozen at `0.2.0` since v0.2 while `pnpm version` bumped only `package.json`; it now reads the manifest at startup, so it cannot drift from a release again. The fixing commit filed this under v0.4.1 below, but it landed after that release; v0.5.0 is the first version that ships it.

### Internal
- `research/reckon-local-run-finding.md`: the first multi-module, all-local run finding — four modules with a real dependency order and a `node --test` gate — and the by-hand verification that gate-edit detection now automates.
- Change-detection tests pin the `--worktree` seam (the diff runs against the worktree, not the workspace) and the exact promise the gate-edit warning makes; preflight tests cover the `--dry-run` gate-edit posture line.

## v0.4.1 — 2026-07-24

### Added
- **`volley matrix`**: sweep builder×critic model combos serially over one otherwise-fixed config and aggregate every run's `comparison` block into a single table (per-combo state under `.volley-matrix/<builder>__<critic>/summary.json`; `--json` for the aggregate). Serial by design — the local providers share one GPU, so parallel combos would thrash the model loader. A combo that runs without converging is a *result* row; the sweep exits nonzero only when a combo yields no summary at all.
- **Critic-seat canary in `--dry-run`**: for a local critic, one tiny $0 generate through the real critic tool wiring before any builder spend. A degradable death warns and predicts `critic_degraded`; only a would-fail-even-degraded combo exits 5, named model×seat. The `claude_cli` critic path never runs it.
- **`--discard-worktree`**: throw a `--worktree` run's effects away at teardown instead of keeping them on the run branch — "isolate the effects, I only want the verdicts". `volley matrix` forces it for every seat, so a sweep leaves neither a branch nor a squash commit per combo. Refused without `--worktree`; `--git` still wins, so `--worktree --git` integrates exactly as before.
- **Two example families for probing a local model's real ceiling**: `examples/essayist` (a non-code task with a custom critic prompt, rubric, and JS check gate) and `examples/ladder` (seven capability rungs from greenfield through brownfield bugfix and cross-file refactor, plus an online-only dependency-wrangling run recipe).
- An upstream-ready write-up of the Ollama qwen tool-call parser failure that kills `qwen3.6` in the critic seat (`research/ollama-qwen-parser-issue.md`).

### Changed
- **A local critic now degrades instead of dying.** A provider stream error is retried once (recorded on the critic record as `retries` / `retry_cause_kind`), and a critique that keeps dying with tools attached falls back to a tool-less verdict grounded in the criteria, the raw check artifacts, and a workspace file inventory. A fallback verdict is *always* marked `critic_degraded` — in the iteration summary, the run's `comparison` block, and the matrix table — so a shallower critique never passes silently as a full one.

### Fixed
- **`volley --version` reports the real version.** It was a literal in `src/cli.ts`, frozen at `0.2.0` since v0.2 while `pnpm version` bumped only `package.json`; it now reads the manifest at startup (from `src/` under tsx and from `dist/` in the published package alike), so it cannot drift from a release again.
- **`--worktree` without `--git` no longer destroys a successful run's work.** With `worktree: true` and git checkpoints off (the default), a fully green run — check passed, critic approved — ended in `git branch -D` plus a forced worktree removal: the builder's uncommitted work deleted, the workspace untouched, nothing said before or after. Teardown now *salvages* that case instead — it commits the worktree's state onto the run branch (`volley/<run id>`), keeps the branch, removes only the checkout, and reports the branch as `salvaged_branch` in `.volley/summary.json` and `--json` output, so the work is recoverable with `git switch` / `git cherry-pick`. If the salvage commit itself cannot land (no git identity, a stale index lock), the checkout is left standing rather than deleted. Runs that did not converge, and `--worktree --git` runs whose work was squash-merged, still discard wholesale; the documented integrate path is unchanged.
- **A `--worktree` run's fate is now predicted before any model spend.** `--dry-run` and run start each print one line saying what a successful run will do with its effects — squash-merge onto the workspace branch (`--git`), leave them on the run branch (`--worktree` alone; a warning, since nothing is integrated), or throw them away (`--discard-worktree`) — alongside the existing critic-seat canary and `num_ctx` predictions.

### Internal
- README refreshed to v0.4.0 truth, and the matrix example's `--config` path corrected.

## v0.4.0 — 2026-07-17

### Added
- **Sandboxed local builds.** A local-model builder now runs as the whole volley process inside one hardened Docker container that volley *detects* it is inside (the `VOLLEY_CONTAINED=1` marker its image bakes in — volley does not start the container itself) over a per-run git worktree (`--worktree`) — its effects land on a throwaway phase branch and squash-merge onto the workspace only on a successful `--worktree --git` run. Ships a default image and `Dockerfile` (`--sandbox-image` / `VOLLEY_SANDBOX_IMAGE` to override), default-deny network egress with a host-gateway allowlist, and a `--dry-run` preflight that verifies the toolchain, worktree, and host LLM endpoint before any model spend (exit 5 on failure). `claude_cli` builds stay on the host, Docker-free.
- **v3 comparison examples.** `examples/all-claude` and `examples/all-local` run an identical task, criteria, check gate, and caps so their `.volley/summary.json` `comparison` block (iterations-to-converge, wall-clock, cost, verdict, check trajectory, local salvage rate, transport) isolates model-vs-transport; the finding is written up under `research/`.

### Changed
- **Upgraded to fascicle 0.9.5 on AI SDK v7** (`ai@^7`, `ai-sdk-ollama@^4`), moving the local-provider peer set forward together on the `ai_sdk` transport (the native Ollama transport is documented as a one-line future flip). Resolves the v0.3.1 local-builder peer-major mismatch by construction.
- **A require-containment gate for local builders:** a local builder is admitted only when volley detects it is running inside its container (`VOLLEY_CONTAINED=1`) or `--allow-unsandboxed-builder` (`VOLLEY_ALLOW_UNSANDBOXED_BUILDER=1`) is set; `claude_cli` is exempt. A *contained* `claude_cli` role must use API-key auth (`VOLLEY_AUTH_MODE=api_key`) — its subscription/OAuth token does not survive containerization.
- Upgraded checkride 0.2.1 → 0.4.1 (atomic summary writes, stale-artifact clearing, and a `checks_run` vacuous-green signal).

### Fixed
- `checkride --json` parsing now tolerates pnpm 11's dep-verify line printed ahead of the JSON, with a `.check/summary.json` fallback — the check no longer dies with "unparseable stdout."

### Internal
- oxlint-tsgolint bumped to 0.22.1 to satisfy oxlint's peer floor.

## v0.3.1 — 2026-07-10

### Fixed
- The default Ollama base URL is now the server root (`http://localhost:11434`):
  the previous `…/api` default made `ai-sdk-ollama` (which appends `/api/…`
  itself) request `/api/api/chat` and 404 on every call, breaking both local
  roles out of the box. A trailing `/api` on `VOLLEY_OLLAMA_URL` is stripped
  for compatibility with the old documented value.
- Pre-load an Ollama model at builder start (and before a local critic's first
  verdict): a cold multi-GB model load could exceed the provider's in-request
  first-byte timeout and kill the run minutes in with an opaque
  `stream interrupted: fetch failed`.
- Document that the `ai-sdk-ollama` peer must match fascicle's declared major
  (`^3` today — a bare `pnpm add ai-sdk-ollama` pulls v4, which targets a newer
  AI SDK spec and hard-fails at the first call), and ship it as a devDependency
  so the local live smoke test runs from a fresh checkout.

### Internal
- Name every checkride slot that actually runs (`types`, `lint`, `struct`,
  `dead`, `links`) in `checkride.config.json`, not just the three that were
  previously listed — the config file now matches the pipeline reality
  instead of relying on silent tool detection.

## v0.3.0 — 2026-07-10

### Added
- Run the builder on a local model (Ollama or LM Studio) with `--builder-provider ollama|lmstudio`. A local builder brings no built-in tools, so volley supplies its own workspace tool loop — read/search/list, `write_file`, `edit_file` (exact-match-or-fail), a stateless `bash`, a readability-based `fetch` with SSRF protection, and an explicit `finish` — bounded by `--builder-max-steps` (default 50) per iteration. The produced workspace goes to check + critic exactly like a Claude Code CLI build.
- Refuse a local builder by default: it runs a real host `bash` with no sandbox yet, so volley stops before any model spend unless you opt in with `--allow-unsandboxed-builder` (or `VOLLEY_ALLOW_UNSANDBOXED_BUILDER=1`), which prints a one-time warning.
- Warn at builder start when an Ollama model's context window is detectably too small (`num_ctx` below ~16k) — the most common cause of a local model silently ignoring its tools.
- Record local-builder health per iteration: a `max_steps` cutoff is surfaced as a warning rather than an error, and the run summary carries the loop's `finish_reason` and the rate of tool calls salvaged from unstructured model output.
- README `Local builder` guide and a `VOLLEY_LIVE`-gated live smoke test for the local path.

### Internal
- Enforce the spec's architecture decisions as ast-grep rules (create-engine confinement, no deep-sibling imports, no classes).
- Pin dependencies to exact versions; upgrade checkride to 0.2.1 and flesh out its config for the v3-s1 build.

## v0.2.1 — initial release

### Added
- Builder/critic loop CLI: runs a full agentic Claude Code CLI session as the builder, gates on a deterministic check pipeline (checkride auto-detected, a custom command, or none), then requires a schema-validated critic verdict before converging.
- Local critic support — point `--critic-provider` at Ollama or LM Studio to run the read-only critic on a free local model (workspace-scoped read/search/list tools, `$0` cost reporting) while the builder stays on Claude.
- Cost and iteration caps (`--max-cost-usd`, `--max-iterations`), a stable exit-code contract, and `volley resume <run-id>` to continue an interrupted run.
- Pluggable critic personas (`reviewer`, `optimizer`, `researcher`, or a custom prompt file) and a TypeScript config-file surface (`VolleyConfig`).
- `--git` flag to commit after each phase; `.volley/` run artifacts (config, summary, trajectory, per-iteration archives) for every run.
- `--json`, `--verbose`, and `--quiet` output modes for composing volley under other harnesses.

### Internal
- Built on fascicle (loop primitive, usage/cost accounting, trajectory logging) and checkride (deterministic check pipeline); both pinned to fascicle 0.8.16 / checkride 0.2.0.
- Config, CLI, and engine plumbing landed for a future local *builder* provider (`ollama`/`lmstudio`); not yet wired into execution.
- Unit and integration test suite, with opt-in live smoke tests (`VOLLEY_LIVE=1`) against the real Claude CLI and checkride.
