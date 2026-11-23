# volley v4: a build step with a verdict you can trust

*Written 2026-11-22 on branch `reimagine`, as input for `/plumbbob:plan`. It replaces the
builder/critic design of `volley-spec-v3-reconciled.md`. Rob's word, 2026-11-22: every existing
constraint is on the table, the design works from evidence, there is no model preference ("only
volley outcome preference"), and OpenRouter is allowed again as a capped cheap-verifier seat.
Nothing here is built.*

*How to read the evidence. Eight research agents read sources on 2026-11-22. Their numbers came
through a fetch tool that summarises pages, so each figure below is summary-level: check it at
the source before quoting it anywhere else. The 2026 arXiv papers were not verified beyond what
the agents reported. Volley's own results are quoted from `research/`. Sources are listed at the
end by tag, as `[A1]`.*

## Problem

volley's premise was that a builder with a shell plus a separate reviewer is enough for a build
pipeline. Its experiments did not confirm that, for two reasons.

- **The design left out what makes verification work.** The critic reads file paths and check
  output and can run nothing. Its criteria are three lines of prose. Its verdict is one holistic
  opinion. A lenient critic approved every failing build on V1; an adversarial one never approved,
  and about 7 in 10 of its required changes matched no holdout case
  (`research/loop-value-finding.md`, `research/detection-by-kind-plan.md`).
- **The experiments could not have settled it.** Two tasks had headroom, both volley's own
  features. Each loop arm had 3 to 6 runs. Builders, critics, holdouts and references were all
  Claude. No human labelled anything. No arm gave a plain retry the same budget.

## What volley becomes

A black box for any build step. A goal with success criteria goes in, from a plumbbob step, a
runciter PRD or a plain prompt in Zed. Code comes out, with a verdict that says which criteria
were shown to hold, by what evidence, and which could not be checked.

The criteria may be broad. Many different solutions can satisfy the same goal, so the verdict
rests on what the build does when it is run, and never on how it is written.

## What the evidence says

Each requirement in this spec traces to one of these.

| # | Finding | Evidence |
|---|---|---|
| E1 | A verifier that runs the software beats one that reads it | Anthropic's evaluator drives the app with Playwright [I1]. OpenAI: repo access plus execution gives "a stronger reviewer, catching more critical issues and raising fewer false alarms" [I4]. Factory has a black-box user-testing validator [I8]. Cognition names "running the app, clicking through flows" as its gap [I7]. On DevAI, agreement with humans rose from 65.0% to 90.4% as the judge gained tools to gather evidence [A9]. volley: the prober, a reviewer with a shell, got V1's leak repaired in 5 of 5 counted fixes; the read-only critics never did. AgentRun, by its own account: a read-only shell took its cheap reviewer from wrong 70% of the time to 7% [I11]. |
| E2 | A reviewer's "no" is unreliable until it is executable | LLM reviewers rejected correct code 26% to 88% of the time, more when asked to explain and fix. Believing a rejection only when its proposed fix changed behaviour on tests cut that from 54.8% to 16.3% on HumanEval [A5]. Best precision on SWR-Bench was 16.9% [A10]. Greptile: 79% of review comments were nits, and an LLM's severity rating of its own output was "nearly random" [I10]. |
| E3 | Acceptance is fixed as checkable items before the build | Sprint contracts, 27 criteria for one sprint, each with a hard threshold [I1]. Factory's validation contract, written before features "so the plan can't bias it" [I8]. get-shit-done's `must_haves`, spec-kit's requirement ids, BMAD's Given/When/Then [O1]. DevAI's 365 requirements over 55 tasks [A9]. |
| E4 | Tests come from a separate context, are seen to fail, and are locked | An independent test writer raised test accuracy from 61.0% to 87.8% on HumanEval [A3]. Tests written after seeing code encode the code [A14]. A prompt rule got tests-first in 4 of 10 features; a hook got 9 of 10 [P4]. Agents edit tests or special-case them: GPT-5 cheated on 76% of one impossible variant; read-only tests stop edits but not special-casing; hidden tests stop nearly all of it [A7]. |
| E5 | Reviewers report, and a policy decides | Anthropic's Code Review "won't approve PRs" [I3]. Cursor removed its judge "to keep the system simple" [I5]. In superpowers, minor findings "never enter the loop" [O1]. "A reviewer that's asked to find problems will always find *something*" [I2]. |
| E6 | A second opinion on the same evidence adds little | Approval bias comes from sharing the author's conversation, and a fresh context removes it (AUROC 0.99 against 0.89) [A6]. Of 146 PRs reviewed by four AI tools, 93.4% of flagged locations were caught by exactly one [P3]. volley: the judge kept 86 and 81 of 94 real findings and dropped only 33 and 40 of 152 noise ones (`research/finder-judge-plan.md`). |
| E7 | The verifier pays only where the builder doesn't one-shot | Anthropic: the evaluator is "unnecessary overhead" inside the model's solo range and "continued to give real lift" at its edge; solo cost $9, the full harness $200 [I1]. HumanLayer: about 40% of tasks are one-shotted and skip the process [P7]. volley: every seat passed reckon 2 on its first build. |
| E8 | Repair works once the defect is real; long repair loops decay | volley: 24 of 28 blocked defects gone after one fix round. Most models lose 60% to 80% of debugging effectiveness within 2 to 3 attempts [A2]. Self-repair is marginal at equal budget [A1]. |
| E9 | The fair control is a retry at equal cost | Plain retry and escalation matched or beat Reflexion and LATS at a fraction of the cost [M4]. |

### Evidence against, kept in view

- **Contracts can bloat and drift.** A small bug fix became 4 user stories with 16 acceptance
  criteria in a spec-driven tool [P9]. Criteria can't be fully fixed before outputs are seen
  [A12]. volley's own acceptance sheet was "level or worse" as a judge input and fully covered 6
  of 19 defect families.
- **A tester can pin a defect in place.** On V1, "No tester wrote a test that a defective build
  would fail" (`research/detection-by-kind-plan.md`).
- **Execution isn't free.** It added noise on easy items, down 9 points in one study [A11]. An
  agent hunting counterexamples had a 44% invalid rate, mostly from ambiguous intent [A15].
- **The prober didn't carry over.** It helped on V1 and not on V2 (6 builds).
- **Hidden tests fail both ways.** Of 138 audited SWE-bench Verified tasks, 35.5% had tests too
  narrow and 18.8% too wide [M9].
- **No one has an oracle for maintainability.** About half of 296 test-passing AI PRs would not
  be merged by maintainers [M10]. Each loop iteration tends to add defensive code [P8].
- **StrongDM's hidden-scenario factory publishes no measurements** [I9].

## The run

One run has six parts. Only the builder is the seat volley has today.

### 1. Contract

A fresh session reads the goal and the seed workspace, and no implementation. It writes a short
list of items in keyframes form: scenarios (S) and constraints (C), each an outcome someone could
observe by running something. [E3]

- **Items the caller already has pass through.** A plumbbob step's `proof:` lines, a runciter
  PRD's acceptance criteria and a `keyframes.md` slice from `keyframes context` become items as
  they are. The session only fills gaps.
- **A cap on size.** At most 12 items by default, so a small goal doesn't grow a large contract.
- **Amendable, on the record.** An item can be changed during a run only through the routes in
  part 6, and each change is written to the run archive with its reason.

### 2. Tests, red first

A second fresh session, which sees the contract and the seed and no builder output, writes
executable tests for the items it can. [E4]

- **Seen to fail.** The harness runs each test on the seed. A test that already passes is
  rejected, since it tests nothing new. A test that can't run is rejected.
- **Locked.** Accepted tests are committed before the builder starts. A builder edit to one is
  undone by the harness and recorded, using today's gate-edit detection.
- **Some stay hidden.** A share of the tests, a third by default, is kept out of the builder's
  workspace. The harness runs them at verdict time. When one fails, the builder is told which
  contract item failed and never sees the test.
- **A way out for a bad test.** The builder can flag "this test conflicts with the goal" instead
  of working around it. That goes to part 6 as a contract question. [A7]

### 3. Build

The builder as it is today: a fresh session per round, a shell, the goal, the contract, the
visible tests, and after round 1 the confirmed failures from part 4. The gate is checkride plus
the visible tests.

### 4. Verify

A fresh session in a throwaway copy of the build, with a shell. It builds and runs the product
and tries each contract item. [E1]

- **One result per item:** `pass`, `fail` or `cannot_verify`.
- **Every result carries a command.** A `pass` or `fail` names the command it ran and what it
  saw.
- **The harness checks each `fail` itself.** It re-runs the command in a clean copy. A `fail`
  whose command doesn't reproduce is dropped and logged as refuted, and can't come back in a later
  round. [E2]
- **It may add findings beyond the contract,** on the same terms: a reproducing command, or
  nothing.
- **Nothing it writes survives.** The copy is thrown away. Only the harness writes to the run.
- **A known limit: a process can outlive its command.** A command's process group is killed when
  it exits or runs past its time, so a backgrounded server goes with it. A process that starts a
  session of its own (`setsid`) does not: probed on 2026-11-23, one outlived `run_in_copy`. In the
  sandbox it ends with the run's container. Outside it, on the all-Claude path, nothing stops it.
  The cost cap counts model spend only, never what such a process uses.

### 5. Review

A read-only pass over the diff, for what running can't see: an unrequested feature, an
out-of-scope file, a constraint broken in structure. [E5]

- **Its findings are leads.** Each goes to the verifier's next pass to be reproduced. A
  reproduced lead blocks. Any other lead goes to a ledger that is reported with the run and never
  sends work back. [E6]
- **Scope.** Only what the change introduced, each with a file and line.

### 6. Verdict

No seat gives an overall opinion. The harness tallies. [E5]

- **Satisfied:** the gate is green, every hidden test passes, no item is `fail`, and no confirmed
  finding is open.
- **Satisfied, with unverified items:** as above, with one or more items at `cannot_verify`. The
  run reports them and does not refuse the build. [P2 (report-not-refuse)]
- **Not converged:** the round cap was reached with a confirmed failure still open.
- **Needs a person:** the same item failed twice with the same reproduction, or a test was
  flagged as conflicting with the goal, or two items contradict. The run stops and says which.

Rounds after the first are narrow. The harness re-runs every recorded command with no model
call, as a regression check. The verifier looks only at the open failures and the fix. The
default cap is 3 rounds, then one restart with a fresh builder, then stop. [E8]

### When the verifier runs

`--verify always | auto | never`, default `always` until the experiment says what `auto` should
key on. Parts 1, 2 and the hidden tests always run, since they cost little. [E7]

## The constraints, looked at again

Not edits to `keyframes.md`: proposals for Rob, to apply when the plan is accepted.

| Item | Proposal | Why |
|---|---|---|
| Intent | Rewrite: "a build step that turns a goal into code and an evidence-backed verdict" | Today's text says a research harness for local models above all |
| P1, P2, P3 | Keep | Nothing found bears on them; P2 and P3 are used above |
| P4 (local-first-class) | Replace with "no seat is tied to a model: any seat runs on any provider volley supports" | Rob's word: no model preference |
| C1 (read-only-critic) | Replace with **C1 (only-the-builder-changes-the-build)**: the contract, tester, verifier and review seats work in throwaway copies or on harness-owned files | E1 |
| C2 (contained-builder) | Keep, and extend to the verifier: a seat that runs builder-written code off `claude_cli` runs only in the sandbox | Same reason as today |
| C3 (no-keys-in-children) | Keep | More seats now run builder-written code |
| C4 (claude-arm-unchanged) | Replace with **C4 (baseline-arm-stays)**: a plain single-builder run with no other seat stays available and unchanged while the experiment runs | The control arm needs it; the old wording forbids this rework |
| C5 to C11 | Keep | No evidence bears on them. C6 gains exit codes for the new statuses; the old ones keep their meaning |
| C12 (hidden-holdout) | Keep for the measuring holdout. Add **C13 (hidden-tests-gate)**: a run's own hidden tests gate the verdict, and the builder learns only which item failed | E4 |
| D2 (fresh sessions) | Keep | E6 |

## Proof

Two measures decide whether v4 is worth having, in this order.

1. **Trust.** When volley says "satisfied", how often is the build right by a grader volley never
   saw? This is the false-pass rate, and it is what "usable without review" means.
2. **Yield.** How many more tasks end right than with a retry at equal cost?

Cost per task is reported beside both, never alone.

### Rules for every stage

- **The grader is not Claude's.** Tasks come with tests written upstream or by people. [M1]
- **Three arms on the same tasks:** a single builder; a builder retried on gate output up to the
  same spend; the full run. [E9]
- **Paired analysis.** Per-task means, the difference between arms with a bootstrap 95% interval
  over tasks. An interval that spans zero is reported as "inconclusive". [M2]
- **No tuning on scored tasks.** Prompts are tuned on a development split and scored on the rest.
- **A budget and a stop rule per stage,** set before it starts.
- **Transcripts are read.** 30 per stage, sorted into failure kinds, before any number is quoted.
  [M3]

### Stage 0: does the verifier work at all? About a day, near zero cost

Build parts 1 and 4 only. Run them over builds already on disk: the 88 V1 and V2 builds, the 17
replay changes and reckon 2's 51 one-line mutants.

- **Measured:** how many known-bad builds get a confirmed `fail`, and how many known-good builds
  get none.
- **Rob labels 40 results** by hand, real or not. The stage H sheet of 20 is the first half.
- **Stop rule:** if confirmed failures aren't mostly real by Rob's labels, or known-bad builds
  mostly pass, stop and rethink before building parts 2, 5 and 6.

These builds are Claude-made and Claude-graded, so this stage shows only that the mechanism runs.

### Stage 1: pick the tasks. Two or three nights on the mac mini, no Claude spend

Arms one and two exist today, so this needs no new volley code. Try three sources, 5 tasks each,
with a local builder:

| Source | Why | Known risk |
|---|---|---|
| Terminal-Bench 2 through Harbor [M7] | Apache-2.0, local Docker, runs arbitrary agent CLIs, 89 tasks with human-written solutions and tests | Frontier models are near the ceiling, so it suits local builders only |
| SWE-rebench, latest window [M6] | 111 fresh tasks; top 64.5%, Claude Code 60.4%, Qwen3.6-27B 31.2%, so both ends sit in range | No run-your-own-agent instructions found; repo images are heavy |
| NL2Repo-Bench [M8] | Closest to build-from-a-goal: 104 libraries from a spec, graded by upstream tests; 40.2% best at publication | Licence not checked; local models may score near zero |

- **Measured:** minutes per task-run, setup failures, and the single-builder pass rate.
- **Pick rule:** the source where the single builder lands between 30% and 70%, with the lowest
  wall-clock. If none lands in range, change the builder model before changing the source.

### Stage 2: the comparison, unattended on the mac mini

- **Size:** 60 tasks, 3 arms, 3 runs each: 540 task-runs. By my estimate, not a sourced figure,
  this can show a paired gap of about 12 points or more; a smaller gap will read as inconclusive.
- **Seats:** a local builder on Ollama. The contract, tester, verifier and review seats on the
  cheapest model that passed stage 0, through OpenRouter under a hard dollar cap for the stage,
  or local where it passed.
- **Runner:** resumable, one task at a time, a fresh container per run, the same limits in every
  arm, and a stop when the cap is reached. It lives in the gauntlet, not in volley.
- **Adopt rule:** the full run beats the equal-cost retry on yield with an interval above zero,
  and its false-pass rate is below the retry's.
- **If inconclusive:** add 40 tasks once. If still inconclusive, report that.

### Stage 3: does it hold on a strong builder? Small, on the subscription

30 tasks from stage 2 that a Claude builder doesn't one-shot, the same three arms, 2 runs each:
180 sessions, spread over nights. This is a confirmation, too small to rank anything.

### Stage 4: real use, with no end date

Every real volley run from plumbbob, runciter or Zed writes its contract, verdict and evidence
to a ledger. Rob marks each "right" or "wrong" when he uses the result. This is the only
human-labelled set from real work, and it grows at no extra cost. [M3]

### What stops

- Decision rules on fewer than 50 task pairs.
- Holdouts written by Claude as the only grader.
- Case-by-case study of one task's holdout as a headline.
- Comparing single runs.

## How it fits the other tools

| Tool | Role |
|---|---|
| fascicle | Composes the run: the six parts as steps, the round loop, cost |
| checkride | The deterministic gate, and the runner for visible and hidden tests |
| keyframes | The contract's item format; `keyframes context` supplies a project's standing constraints as items |
| storyboard | Drafts a contract by interview, when a person wants a say before the build |
| plumbbob | Calls volley for a step; `proof:` lines become items; the verdict comes back as the step's proof |
| runciter | Calls volley through `runciter.run/1`; the PRD's criteria become items |
| gauntlet | Holds the experiment runner, the benchmark adapters and the banks of builds |

## Suggested build order

Each range ends at a stop for Rob.

1. **Verifier and contract** (parts 1 and 4, the verdict schema, the reproduction check). Stop:
   stage 0's result and its stop rule.
2. **Experiment runner and one benchmark adapter**, in the gauntlet, alongside range 1. Stop:
   stage 1's pick.
3. **Tests red first** (part 2: the seed check, the lock, the hidden share).
4. **Review as leads, the ledger, narrow rounds, the cap and the four statuses** (parts 5 and 6).
   Stop: stage 2's budget, set by Rob, before it runs.
5. **Inputs from plumbbob, runciter and Zed**, and the real-use ledger.

## Not in this spec

- Mutation testing of the tester's tests. Meta's results are strong [A13], and it is the next
  thing to try if stage 2 shows weak tests.
- A browser-driving verifier. The verifier has a shell; Playwright is a later tool for it.
- Property-based test generation.
- Ensembles, best-of-N builders, lanes and `volley optimize`.
- Any measure of maintainability.
- Workflows learned from repeated runs, as AgentRun compiles them [I11]. They make a repeated
  task cheaper, which isn't volley's problem, and AgentRun accepts one when it agrees with the
  agent's own past answers, so it can keep the agent's mistakes.

## Open questions

| Id | Question | Lean |
|---|---|---|
| Q1 (review-seat) | Is review a seat of its own, or a second instruction to the verifier? | Its own, read-only and cheap; fold it in if stage 2 shows it adds nothing |
| Q2 (hidden-share) | What share of tests stays hidden? | A third; hiding all of them lowered legitimate performance in one study [A7] |
| Q3 (contract-cap) | Is 12 items the right cap? | Yes to start; revisit with stage 4's ledger |
| Q4 (stage-2-cap) | What is the OpenRouter dollar cap for stage 2? | Rob sets it after stage 0 shows the cost per verify pass |
| Q5 (old-seats) | Do `--tester`, `--critic-prefilter`, the ladders and `--lean-seats` survive? | Remove the tester and prefilter, which parts 2 and 4 replace; keep the ladders and lean seats as they are |
| Q6 (auto-rule) | What should `--verify auto` key on? | Leave unset until stage 2's data |
| Q7 (version) | Is this volley 1.0 or a new major under 0.x? | Rob's call |

## Sources

Tags: A academic, I industry, O open-source code, P practitioner, M methodology.

- **[A1]** Is Self-Repair a Silver Bullet for Code Generation? https://arxiv.org/abs/2306.09896
- **[A2]** The Debugging Decay Index. https://arxiv.org/abs/2506.18403
- **[A3]** AgentCoder. https://arxiv.org/abs/2312.13010
- **[A5]** Are LLMs Reliable Code Reviewers? Systematic Overcorrection.
  https://arxiv.org/abs/2603.00539 and https://arxiv.org/abs/2508.12358
- **[A6]** Self-Attribution Bias: When AI Monitors Go Easy on Themselves.
  https://arxiv.org/abs/2603.04582
- **[A7]** ImpossibleBench. https://arxiv.org/abs/2510.20270
- **[A9]** Agent-as-a-Judge (DevAI). https://arxiv.org/abs/2410.10934
- **[A10]** SWR-Bench. https://arxiv.org/abs/2509.01494
- **[A11]** Can External Validation Tools Improve Annotation Quality for LLM-as-a-Judge?
  https://arxiv.org/abs/2507.17015
- **[A12]** Who Validates the Validators? (criteria drift). https://arxiv.org/abs/2404.12272
- **[A13]** Mutation-Guided LLM-based Test Generation at Meta (ACH).
  https://arxiv.org/abs/2501.12862
- **[A14]** LLM test oracles capture the implementation. https://arxiv.org/abs/2410.21136
- **[A15]** Agentic property-based testing. https://arxiv.org/abs/2510.09907
- **[I1]** Anthropic, Harness design for long-running application development.
  https://www.anthropic.com/engineering/harness-design-long-running-apps
- **[I2]** Claude Code best practices. https://code.claude.com/docs/en/best-practices.md
- **[I3]** Anthropic, Code Review. https://claude.com/blog/code-review
- **[I4]** OpenAI, Verifying code at scale.
  https://openai.com/safety-alignment/scaling-code-verification/
- **[I5]** Cursor, Scaling agents. https://cursor.com/blog/scaling-agents
- **[I7]** Cognition, Closing the agent loop.
  https://cognition.com/blog/closing-the-agent-loop-devin-autofixes-review-comments
- **[I8]** Factory, Missions architecture. https://factory.com/news/missions-architecture
- **[I9]** StrongDM software factory. https://factory.strongdm.ai/ and
  https://simonwillison.net/2026/Feb/7/software-factory/
- **[I10]** Greptile, Make LLMs shut up. https://greptile.com/blog/make-llms-shut-up
- **[I11]** AgentRun, code-review case study and README, read on 2026-11-23. Vendor-reported, on
  its own repo, graded by a Claude model.
  https://github.com/Parcha-ai/agentrun/blob/main/docs/case-studies/code-review.md and
  https://news.ycombinator.com/item?id=50471650
- **[O1]** Source read on 2026-11-22: obra/superpowers, bmad-code-org/BMAD-METHOD,
  anthropics/claude-plugins-official, openai/codex, gsd-build/get-shit-done, github/spec-kit,
  gastownhall/gastown.
- **[P3]** Addy Osmani, Agentic Code Review. https://addyosmani.com/blog/agentic-code-review/
- **[P4]** Ken Imoto, on a TDD hook.
  https://dev.to/kenimo49/i-told-claude-code-to-do-tdd-it-wrote-the-test-after-the-code-6-out-of-10-times-31kd
- **[P7]** HumanLayer, Why Software Factories Fail.
  https://github.com/humanlayer/advanced-context-engineering-for-coding-agents/blob/main/wsff.md
- **[P8]** Armin Ronacher, The Coming Loop. https://lucumr.pocoo.org/2026/6/23/the-coming-loop/
- **[P9]** Birgitta Böckeler, Understanding Spec-Driven-Development.
  https://www.martinfowler.com/articles/exploring-gen-ai/sdd-3-tools.html
- **[M1]** NL2Repo-Bench, SWE-bench Pro and Terminal-Bench 2 task construction.
  https://arxiv.org/abs/2512.12730, https://arxiv.org/abs/2509.16941,
  https://arxiv.org/abs/2601.11868
- **[M2]** Anthropic, Adding error bars to evals.
  https://www.anthropic.com/research/statistical-approach-to-model-evals
- **[M3]** Anthropic, Demystifying evals for AI agents.
  https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents and Hamel Husain's
  evals FAQ, https://hamel.dev/blog/posts/evals-faq/
- **[M4]** AI Agents That Matter. https://arxiv.org/abs/2407.01502
- **[M6]** SWE-rebench. https://swe-rebench.com/
- **[M7]** Harbor. https://github.com/harbor-framework/harbor
- **[M8]** NL2Repo-Bench. https://arxiv.org/abs/2512.12730
- **[M9]** OpenAI, Why we no longer evaluate SWE-bench Verified.
  https://openai.com/index/why-we-no-longer-evaluate-swe-bench-verified/
- **[M10]** METR, Many SWE-bench-passing PRs would not be merged into main.
  https://metr.org/notes/2026-03-10-many-swe-bench-passing-prs-would-not-be-merged-into-main/
