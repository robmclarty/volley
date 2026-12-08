# Findings from "give your model a computer, not a toolbox"

*Written 2026-12-07. Source: Philipp Schmid (Google DeepMind) comparing four agent harnesses
over about 350 coding, knowledge-work and terminal tasks, one run per task. The metric columns
it suggested are in [assay-metrics.md](./assay-metrics.md). This doc holds the rest.*

Most of the talk is already covered here:

- **Bash-only versus structured tools:** [local-builder-tool-strategy.md](./local-builder-tool-strategy.md),
  settled as [D8 (local-tool-loop)](../keyframes.md).
- **Equal accuracy, very different cost:** the bare-versus-full-run finding.
- **Cache-prefix care:** `src/builder/trim.ts`.
- **Files instead of a planning tool:** the builder's notes and D16's steps.

What follows is what's left.

## 1. Re-test the tool set for each model, with data instead of literature

**Claim (talk):** a model's training sets which harness suits it. With the same tasks and
scores, the stronger model on bash only used up to 3x fewer tokens than on structured tools,
because it chained more commands per call and wrote one inline script for many edits. The
weaker model was neither helped nor hurt: same turns, same tokens either way. His advice is to
try "remove the harness, give it one tool" again whenever a model ships.

**Where we stand:** our case for keeping structured tools on local builders rests on SWE-agent's
GPT-4-Turbo ablations and the reported state of native tool-calling on Ollama, from July 2026.
It has never been measured on `qwen3.8:27b`. The talk's weak-model result is mildly reassuring
for that choice: even when bash-only doesn't pay, it doesn't seem to hurt. But Gemini 3.5 Flash
is well above our local tier, so this is not evidence for our case.

**What the data already says:** commands per bash call for the local builder is about 1.9–2.5
on the threading-fix runs ([assay-metrics.md](./assay-metrics.md)). That sits between the
talk's weak and strong figures, so the question is open.

**Proposal:** give `assay` a harness-variant setting (full tools / bash + `read_file` / bash
only) as a corpus-phase experiment, run on tasks with headroom, two runs per cell. Don't add it
to volley's local eval, whose arms and decision rules are fixed. Changing the builder's tools
based on the result would touch D8 and is Rob's call.

**Watch for:** bash-only changes what the trim can do. `trim.ts` marks a read stale when a
later `write_file` or `edit_file` touches the same path. Bash edits leave no path it can see,
so stale reads would stay at full size. Any bash-only arm needs that counted, or its token
numbers will look worse than the tool set itself would make them.

## 2. Make each primitive of the new builder tool runnable as a command

**Claim (talk):** if the agent is a CLI, it calls itself through bash, so it needs no subagent
tool. Long-running state goes in files the agent can read back.

**Use:** the successor plan's builder tool compiles recipes to fascicle flows from primitives
(build, probe, fix, lay out, judge). If each primitive is also runnable on its own, as a command
over a workspace and a standard directory, then:

- a recipe step can shell out to it;
- a builder or probe session can call one;
- a pipeline-design tool or a viewer can drive it without linking the flow code.

This fits Rob's requirement that custom pipelines and tools plug in later without rework, and
it costs little if decided before the first primitive is written. `recce`'s handoff directory
already works this way.

## 3. Instruction size is a recurring cost on local builders

**Claim (talk):** system prompts and tool descriptions should shrink as models absorb what
they used to be told. Each new model is a reason to cut and re-test.

**Where we stand:** unmeasured. The first request of local run a5 is 7.5k tokens: system
prompt, tool definitions and task together. On a warm cache that prefix is nearly free locally,
but every cold turn processes it again. At about a third of turns looking cold (see
[assay-metrics.md](./assay-metrics.md)), it adds up. Worth splitting those 7.5k by source before
anyone trims anything. It's a measurement, not a change.

## Checked and dropped, or parked

- **Moving long commands to the background** (the talk's bash tool returns a log handle after a
  threshold). Builder bash is synchronous with a 600 s kill (`src/builder/tools.ts:55`). No
  builder bash timeout appears in any run on disk. The 234 "timed out" hits in `scratch/` are
  source copies, checkride's README and one 900 s timeout of a whole seat run. **Dropped** until
  a run actually hits the limit.
- **Code mode / MCP as an audit layer.** The talk argues bash is hard to inspect and a typed
  TypeScript layer lets the harness see every action. That's hardening. **Parked** per
  value-before-hardening; worth a look if the Seatbelt work keeps finding new ways out.
- **Image viewing (`view_media`).** No current task needs it.

## Caveats on the source

- One run per task, which the speaker says himself.
- Gemini-specific models and harness (Pi).
- No numbers below the Flash tier.

Read it as a reason to measure, not as a result.
