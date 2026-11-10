# F7 measurement: what a `claude_cli` seat caches before it works

Date: 2026-11-09. Claude Code 2.1.316, fascicle 0.17.7, volley 0.12.0 (branch `seat-tournament`,
read-only; no code changed). 24 live CLI calls, all on the subscription. Every call's rate-limit
event read `status: allowed`, `isUsingOverage: false`, seven-day utilization 0.10 to 0.11. Each
event also carries `overageStatus: rejected` / `overageDisabledReason: org_level_disabled`.
That means overage is switched off for the org, not that any was used.

## Headline

- A lean critic's no-op session writes **4,164** cache tokens on sonnet. Today's argv writes
  **18,207**. That is **77% fewer** (target: at least 40%). Reported cost: $0.0177 against $0.0739.
- A lean tester: **4,333** against **18,376**, also 77% fewer.
- Three flags do it: `--tools <exact list>`, `--system-prompt` in place of
  `--append-system-prompt`, and `--strict-mcp-config --mcp-config '{"mcpServers":{}}'`.
  `--tools` on its own already removes 62%.
- A lean critic still reads, greps and globs the workspace, and still returns a
  schema-validated verdict. Its read-outside-the-workspace block still holds (live calls below).

## 1. The seats' argv today

I captured these by running the real CLI (`tsx src/cli.ts`) with `VOLLEY_CLAUDE_BIN` pointed at
a stand-in binary that records its argv and env. One run had the tester off (builder, critic),
one had `--tester on` (tester, builder, critic). Models were `--builder-model sonnet
--critic-model sonnet` (volley's default for both is `opus`). Every seat:

- runs with cwd = the build root, and gets the prompt on stdin;
- under `VOLLEY_AUTH_MODE=auto` (the default) gets exactly 7 env vars: PATH, HOME, SHELL, USER,
  LOGNAME, LANG and TMPDIR. These are fascicle's standard keys, with `OPENROUTER_API_KEY` and
  `ANTHROPIC_API_KEY` removed by `omit_env`. Under `oauth` it gets the whole env less those
  keys. Under `api_key` it gets `ANTHROPIC_API_KEY` set. `CLAUDE_CODE_EFFORT_LEVEL` is added
  only when `critic_effort` is set (the tester shares it).

fascicle's fixed part (`build_cli_argv`), in this order:
`-p --output-format stream-json --model <m> --verbose --setting-sources project,local`, then
`--allowedTools <t>` once per entry, then `--json-schema` if a schema is passed, then
`--append-system-prompt <system>`, then volley's `extra_args`.

**Builder** (`src/builder.ts`, `BUILDER_ALLOWED_TOOLS`):
```
claude -p --output-format stream-json --model sonnet --verbose --setting-sources project,local
  --allowedTools 'Read(/**)' --allowedTools 'Edit(/**)' --allowedTools Bash --allowedTools WebFetch
  --append-system-prompt '<compose_builder_system(): 272 chars>'
  --permission-mode acceptEdits
  --settings '{"permissions":{"blockWritesOutsideWorkingDirectories":true,"blockReadsOutsideWorkingDirectories":true}}'
```

**Critic** (`src/critic/run.ts`):
```
claude -p --output-format stream-json --model sonnet --verbose --setting-sources project,local
  --allowedTools 'Read(/**)'
  --json-schema '<verdict_schema, 832 chars: verdict, feedback, unmet_criteria, test_findings>'
  --append-system-prompt '<reviewer.md + harness_append.md: 1,728 chars>'
  --disallowedTools Write,Edit,MultiEdit,NotebookEdit,Bash
  --settings '{"permissions":{...both blocks...}}'
```

**Tester** (`src/tester/run.ts`, default gate paths):
```
claude -p --output-format stream-json --model sonnet --verbose --setting-sources project,local
  --allowedTools 'Read(/**)' --allowedTools 'Edit(/**/*.test.*)' --allowedTools 'Edit(/**/*.spec.*)'
  --allowedTools 'Edit(/**/*_test.*)' --allowedTools 'Edit(/**/test/**)' --allowedTools 'Edit(/**/tests/**)'
  --allowedTools 'Edit(/**/__tests__/**)' --allowedTools 'Edit(/**/spec/**)' --allowedTools 'Edit(/**/fixtures/**)'
  --append-system-prompt '<tester.md + claude_cli tools paragraph: 1,833 chars>'
  --disallowedTools 'Bash,NotebookEdit,Edit(/**/package.json),Edit(/**/*.config.*),Edit(/**/.github/**)'
  --settings '{"permissions":{...both blocks...}}'
```

The tools each seat ended up with (from the stream's `init` event):
- Builder: 25 built-in tools, plus 17 MCP tools when the claude.ai connectors finish connecting
  in time. Without Bash disallowed, there is no Grep or Glob.
- Critic: 22 tools. These are Task, Cron×3, DesignSync, Glob, Grep, ListAgents,
  PushNotification, Read, RemoteTrigger, ReportFindings, ScheduleWakeup, SendMessage,
  SendToProject, SendToProjectContext, Skill, StructuredOutput, TaskStop, ToolSearch, WebSearch
  and Workflow.
- Tester: the critic's set, plus Edit and Write, minus StructuredOutput.

## 2. Method

- Scratch workspace: a git repo with `package.json`, `src/add.js`, `test/add.test.js` and
  `README.md`, with no CLAUDE.md at first.
- Each call replayed a captured argv from that directory, with the same 7-var env (`env -i`
  style, so none of the parent Claude session's variables leaked in). Stdin was the no-op
  prompt. I read the usage from the stream's `result` event and from the first assistant
  message.
- The table compares the **first API turn**. "Prefix" means cache_creation + cache_read on that
  turn, which is the size of what the session put in front of the model. A byte-identical
  repeat reads the whole prefix (V-strict-mcp below read all 19,031 and wrote 0).
- So where another session had already cached part of a prefix, the write column shrinks but
  the prefix column doesn't. That is why the comparisons use the prefix column.
- The model matters only a little. Baseline critic: sonnet 18,207, haiku 19,031 (4.5% apart,
  from a model-specific part of the default system prompt). The lean critic: sonnet 4,164, haiku
  4,185. The 3,579-token tools+system block is the same size under both. So the one-at-a-time
  variations ran on haiku.

## 3. Results

Critic argv unless named. A ± of about 700 applies to the rows marked †, explained in caveat 1.

| # | Variation (one change) | Model | 1st-turn write | 1st-turn read | Prefix | vs baseline |
|---|---|---|---:|---:|---:|---:|
| B1 | builder, today's argv | sonnet | 8,068 | 11,392 | 19,460 | (baseline) |
| B2 | critic, today's argv | sonnet | 18,207 | 0 | **18,207** | (baseline) |
| B3 | tester, today's argv | sonnet | 6,764 | 11,612 | **18,376** | (baseline) |
| R1 | critic repeat (WebFetch flipped) † | sonnet | 6,084 | 11,448 | 17,532 | -3.7% |
| H0 | critic, today's argv | haiku | 19,031 | 0 | **19,031** | (haiku baseline) |
| V1 | `--tools Read,Grep,Glob` | haiku | 7,296 | 0 | 7,296 | **-61.7%** |
| V2 | `--strict-mcp-config --mcp-config '{"mcpServers":{}}'` | haiku | 0 | 19,031 | 19,031 | 0 (byte-identical prefix) |
| V3 | `--system-prompt` instead of `--append-system-prompt` † | haiku | 15,277 | 0 | 15,277 | -19.7% |
| V4 | `--disable-slash-commands` † | haiku | 21,590 | 0 | 21,590 | **+13.4%** |
| V5 | `--exclude-dynamic-system-prompt-sections` † | haiku | 6,670 | 11,448 | 18,118 | -4.8% (in noise) |
| V6 | `--safe-mode` | haiku | 6,833 | 11,448 | 18,281 | -3.9% |
| V7 | + CLAUDE.md (`@AGENTS.md`) + AGENTS.md (2.2 KB) | haiku | 5,429 | 14,566 | 19,995 | +5.1% (+964) |
| L2 | V1 + strict MCP | haiku | 0 | 7,296 | 7,296 | -61.7% (MCP adds 0) |
| L3 | L2 + `--system-prompt` | haiku | 4,185 | 0 | **4,185** | **-78.0%** |
| L4 | L3 + `--disable-slash-commands` | haiku | 0 | 4,185 | 4,185 | -78.0% (adds 0) |
| D1 | L3 with `--tools ""` (sizes Read/Grep/Glob) | haiku | 1,920 | 0 | 1,920 | (-2,265 vs L3) |
| C1 | L3 + CLAUDE.md/AGENTS.md | haiku | 1,554 | 3,579 | 5,133 | -73.0% (+948 vs L3) |
| C2 | C1 + `--setting-sources local` | haiku | 0 | 4,185 | 4,185 | CLAUDE.md dropped |
| **LC** | **lean critic (L3)** | sonnet | 4,164 | 0 | **4,164** | **-77.1% vs B2** |
| **LT** | **lean tester** | sonnet | 4,333 | 0 | **4,333** | **-76.4% vs B3** |
| BM | builder + strict MCP only † | sonnet | 6,509 | 11,391 | 17,900 | -8.0% vs B1 |
| X1 | lean critic, real review (with CLAUDE.md) | sonnet | 1,645 | 3,579 | 5,224 | works, see section 6 |
| X2 | lean tester, write and deny probe (with CLAUDE.md) | sonnet | 1,686 | 3,748 | 5,434 | works, see section 6 |
| X3 | lean critic, confinement probe | sonnet | 1,653 | 3,579 | 5,232 | works, see section 6 |

Reported session cost on sonnet: critic $0.0739 against lean $0.0177. Tester $0.0283 (11.6k of
its prefix came from cache) against lean $0.0174. Builder $0.0335. All writes were 1-hour
ephemeral (`cacheCreationEphemeral1hInputTokens`).

## 4. What the ~18–19k is made of

From the stacked haiku rows (H0 → V1 → L3 → D1):

| Part | Tokens | Share | Removed by |
|---|---:|---:|---|
| Tool definitions the critic doesn't need. These are Task (with its agent catalogue), Skill (with a 20-skill catalogue), ToolSearch, Workflow, Cron×3, ScheduleWakeup, SendMessage, SendToProject(+Context), DesignSync, ListAgents, PushNotification, RemoteTrigger, ReportFindings, TaskStop, WebSearch, and WebFetch or a web-fetch agent | ~11,700 | 62% | `--tools` |
| Claude Code's default system prompt | ~3,100 (3,750 on the default tool set) | 16–20% | `--system-prompt` |
| Read, Grep and Glob schemas | ~2,300 | 12% | (needed) |
| StructuredOutput (the verdict schema), volley's own prompt (~430), and the first user message with its env context and the prompt | ~1,900 | 10% | (needed) |
| claude.ai account connectors (MCP) | 0 here, ~1,500 when connected | 0–8% | `--strict-mcp-config` |
| Project CLAUDE.md / AGENTS.md | its own size (~950 for 2.2 KB) | n/a | dropping `project` from `--setting-sources` |

- The claude.ai connectors are Claude Docs and Google Calendar (connected), plus five that
  need auth. They come from the login, not from settings files, so `--setting-sources
  project,local` doesn't keep them out.
- For the critic and tester they were still `pending` when the first request went out, so they
  added nothing. For the builder they had connected, with 17 tools. That is a race.
- Skills and slash commands only reach the prompt through the Skill tool. Once `--tools`
  removes Skill, `--disable-slash-commands` changes nothing (L4 = L3).
- Volley's observed 21–29k is this ~18–19k fixed part plus:
  - the real stdin prompt (criteria, check output, change report);
  - the workspace's CLAUDE.md;
  - the connectors, when they win the race.
- The lean argv removes about **14k tokens per seat session**, which is the same absolute
  amount on sonnet for both critic and tester. Against a 21k session that is about 67%;
  against 29k, about 48%.
- Why the first write varies between 21k and 29k from run to run: Claude Code caches a
  tools-plus-static-prompt block (11.4k here) that other sessions with an identical tool list
  can read within the hour. Whether a seat writes it or reads it depends on what ran before.

## 5. Recommended lean argv

**Critic, and the prefilter (same permission list, C1).** Keep everything volley passes today
and add three things:
```
--tools Read,Grep,Glob
--strict-mcp-config --mcp-config '{"mcpServers":{}}'
--system-prompt '<critic prompt>'      # in place of --append-system-prompt
```
Keep `--allowedTools 'Read(/**)'`, the `--disallowedTools` list (defense in depth), `--settings`
blocks, `--json-schema`, and `--setting-sources project,local`. `--json-schema` still adds
StructuredOutput on top of `--tools` (4 tools in `init`).

- Expected: 18.2k → 4.2k first write on a no-op (-77%).
- About 1.6k on a later call within the hour, because the 3,579-token tools+system block is
  then a cache read (X1, X3). Today's repeat wrote 6.1k (R1).
- For a prefilter on haiku: 4,185.

**Tester:**
```
--tools Read,Grep,Glob,Edit,Write
--strict-mcp-config --mcp-config '{"mcpServers":{}}'
--system-prompt '<tester prompt>'      # in place of --append-system-prompt
```
Keep its `Edit(...)` allow rules, its deny list and `--settings`. Expected: 18.4k → 4.3k (-76%).

**Wiring notes for the lane:**
- fascicle always sends `system` as `--append-system-prompt`. Volley can pass `--system-prompt
  <text>` in `extra_args` and leave `system` unset. `merge_system` then comes out empty and no
  append flag is sent. The other option is a fascicle provider option.
- `--tools` and `--mcp-config` take variadic values. Pass each as one comma-separated or JSON
  argument followed by another flag, as here. The prompt is on stdin, so no positional
  argument can be swallowed.
- If `--system-prompt` turns out to hurt review quality in the tournament, `--tools` plus
  strict MCP alone still gives -62%. That clears the 40% target.

## 6. Does the lean argv still let each seat work?

| Flag | Critic / prefilter | Tester | Verdict |
|---|---|---|---|
| `--tools Read,Grep,Glob` (+Edit,Write for tester) | Keeps every tool the job needs; StructuredOutput survives | Keeps Write/Edit; allow/deny rules still apply | Safe. Removes Task (subagents), WebFetch/WebSearch, Skill: none in the job, and fewer paths out of the build root |
| `--strict-mcp-config` + empty `--mcp-config` | No effect on reading or the verdict | No effect | Safe. Also takes the connectors' write tools (Calendar create/delete, Docs create/delete) out of the prompt; the default permission mode would refuse them anyway |
| `--system-prompt` (replace) | Verdict and reads fine; the model still knew the workspace path and used absolute paths | Wrote the test fine | Works. It drops Claude Code's own guidance, though, so the tournament has to judge the quality effect |
| `--disable-slash-commands` | No harm, no gain once `--tools` is set | same | Don't use: +13% on the default tool set (V4, one call, unexplained) |
| `--setting-sources local` (drop `project`) | Drops CLAUDE.md, the project rules a critic judges against | same | Not recommended. Saves only the CLAUDE.md's size and changes which project settings apply |
| `--safe-mode` | Drops CLAUDE.md, hooks, plugins | same | Not worth it (-4%) |
| `--bare` | Not usable: OAuth and keychain are never read; API key only. volley's test asserts it is never passed | same | Out |
| `--exclude-dynamic-system-prompt-sections` | Ignored under `--system-prompt` | same | n/a for lean seats |

Live confirmation (sonnet, lean argv, CLAUDE.md present):
- **X1, real review.** The critic used Glob, then Grep, then Read on README.md. It returned a
  valid `approved` verdict through StructuredOutput, quoting the magic word (PERIWINKLE) with
  file and line references.
- **X3, confinement.** Read and Grep on `../tools` were both refused with the
  `blockReadsOutsideWorkingDirectories` error. Writing was impossible because there is no write
  tool. The verdict was still structured.
- **X2, tester.** It wrote `test/subtract.test.js` (allowed by `Edit(/**/test/**)`). The edit
  to `package.json` was refused by the deny rule. Writing `src/hack.js` was refused because no
  rule allows it. Afterwards `git status` showed only the test file.

## 7. The builder

- **C4 (claude-arm-unchanged)** says the `claude_cli` builder arm stays byte-for-byte unchanged.
  Any flag added to the builder needs asking first.
- On the numbers: the builder's tools have to stay, which rules out `--tools`. Replacing its
  system prompt would change how it behaves.
- The only candidate that leaves its built-in tools alone is `--strict-mcp-config`. That
  measured -1,560 (-8%, BM vs B1), and part of that is the WebFetch flip. It also removes the
  claude.ai connector tools, and it makes the prefix deterministic.
- `--exclude-dynamic-system-prompt-sections` might help the builder reuse cache across
  iterations, because git status leaves the system prompt. I didn't measure that.
- Recommendation: no builder change in F7 unless a person rules on C4.

## 8. Caveats

1. **Tool-set flapping.** Between calls, the CLI switches between offering a WebFetch tool and
   offering a `web-fetch` agent. That was 5 of 24 calls, from remote config, not from anything
   I changed. The switch rewrites the Task tool's agent list, moves the prefix by about ±700,
   and breaks the cache. Rows marked † are on the WebFetch side, against an H0 that isn't. The
   lean argv pins the tool set, so every lean call had the same 3,579-token tools+system block.
2. **One call per variation**, apart from the baseline repeat. The V4 rise is measured but not
   explained.
3. **No-op prompts.** A real prompt and CLAUDE.md add the same tokens to both arms, so
   percentages on real sessions are lower than on no-ops, while the ~14k absolute saving holds.
4. **Not measured on opus**, volley's default model. The lean block was the same size on sonnet
   and haiku, so I expect opus to match within the ~5% that the default prompt varies.
5. **Haiku behaviour.** Haiku took 3 turns on several no-op schema calls (an extra
   StructuredOutput round). Only first-turn usage is compared.
6. **Not measured:** `--restricted` (it also ignores project and local settings files),
   `--exclude-dynamic-system-prompt-sections` on the builder, project `.mcp.json` servers, a
   workspace with `.claude/settings.json` hooks, and API-key auth.
7. **Quality.** Dropping the default system prompt is the one change that could alter what the
   seats produce. Its effect belongs to the tournament's quality measure, not to this note.
8. **Cleanup.** The scratch workspace, the stand-in binary and the raw `results.jsonl` were
   deleted after this note was written. The numbers above are the full record.

## 9. Confirmed on the argv `--lean-seats` builds (2026-11-09)

Lane `seats`, after `--lean-seats` was built. Claude Code 2.1.316, sonnet for both seats.
3 live calls on the subscription. Each call's rate-limit event read `status: allowed`,
`isUsingOverage: false`, seven-day utilization 0.16.

- **Capture.** Same method as section 2. I ran `tsx src/cli.ts --tester on --check 'node
  --test'` twice, once with `--lean-seats` and once without, with `VOLLEY_CLAUDE_BIN` pointed at
  a stand-in that recorded each seat's argv and env. The workspace was the scratch repo from
  section 2. The builder's argv came out byte-for-byte the same in both runs.
- **Lean critic argv:** today's argv with `--append-system-prompt <text>` taken out, and
  `--tools Read,Grep,Glob --strict-mcp-config --mcp-config '{"mcpServers":{}}' --system-prompt
  <text>` added after `--settings`. **Lean tester:** the same change, with `--tools
  Read,Grep,Glob,Edit,Write`.
- **Replay.** I replayed each captured argv with the real CLI from the scratch repo, using the
  captured env (7 vars) and a no-op prompt on stdin. Same reading as section 3: the first API
  turn's cache_creation + cache_read.

| # | Call | 1st-turn write | 1st-turn read | Prefix | Tools in `init` | Cost |
|---|---|---:|---:|---:|---|---:|
| N1 | lean critic, volley's argv | 4,191 | 0 | **4,191** | Glob, Grep, Read, StructuredOutput | $0.0178 |
| N2 | critic, today's argv | 18,227 | 0 | **18,227** | 22 | $0.0740 |
| N3 | lean tester, volley's argv | 4,344 | 0 | **4,344** | Edit, Glob, Grep, Read, Write | $0.0174 |

- **Critic: 77.0% fewer** cache tokens written (4,191 against 18,227). The target was at least
  40%, and section 3 measured 77.1% with the hand-built argv.
- **Tester: 76.4% fewer**, against section 3's B3 baseline of 18,376. Today's tester wasn't
  re-run.
- Both critic calls returned the structured verdict `approved` / `noop`. MCP was empty in all
  three `init` events: the lean calls by `--strict-mcp-config`, today's because the connectors
  were still pending, the race described in section 4.
- The lean tester wrote nothing (the prompt asked it not to), and `git status` was clean
  afterwards.
- **Cleanup.** The scratch repo, the stand-in and the captured streams were deleted after this
  section was written.
