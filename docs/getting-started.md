# Getting started

volley is a v0.x personal research harness. Flags, the config shape and the
`--json` output can change between releases, so read the
[CHANGELOG](../CHANGELOG.md) before upgrading.

## 1. Install

You need Node 24 or later and pnpm. The default seats run on the
[Claude Code CLI](https://docs.anthropic.com/en/docs/claude-code), installed
and logged in. Seats on OpenRouter or a local model server don't need it.

From npm (the package is scoped; the command is still `volley`):

```sh
pnpm add -g @robmclarty/volley
```

Or from a checkout:

```sh
git clone https://github.com/robmclarty/volley.git && cd volley
pnpm install && pnpm build
pnpm link --global
```

How a Claude seat is billed: with `VOLLEY_AUTH_MODE=auto` (the default) it
uses the Claude CLI's own login, so your subscription's usage limits.
`VOLLEY_AUTH_MODE=api_key` with `ANTHROPIC_API_KEY` set bills the key at API
rates.

## 2. Check before you spend

`--dry-run` resolves the config, runs `checkride doctor`, probes any local or
OpenRouter endpoint, and names what the run would do, without calling a model:

```sh
volley --dry-run \
  --prompt "Implement the TODO items in src/parser.ts" \
  --workspace ./my-project \
  --criteria "All TODOs resolved; existing tests still pass"
```

## 3. A first run: the builder/critic loop

**Always set a cost cap.** A run is a loop of complete agentic sessions. The
cap is checked between phases, so set it about one round's cost below your
real limit.

```sh
volley \
  --prompt "Implement the TODO items in src/parser.ts" \
  --workspace ./my-project \
  --criteria "All TODOs resolved; existing tests still pass" \
  --max-cost-usd 10
```

`--prompt` and `--criteria` take a string or `@path/to/file.md`. The check is
found for you: checkride if the workspace uses it, else none. Pass
`--check "pnpm test"` to name your own.

Progress goes to stderr. When the run ends you get a summary with the status,
rounds, cost, and where its state lives (`state: ~/.local/state/volley/<run id>`).

To keep the work off your working tree until it converges, add `--worktree`
(the workspace must be a git repo). The work lands on a `volley/<run id>`
branch; add `--git` to squash-merge it back instead.

## 4. A first full run

```sh
volley run --verify always \
  --prompt @goal.md \
  --workspace ./my-project \
  --check "pnpm test" \
  --worktree \
  --max-cost-usd 15
```

What to expect:

1. If `pnpm test` is already red, the run stops before any model call and
   says what failed. Fix it, or pass `--seed-gate red-ok` if fixing it is the
   goal.
2. stderr shows the contract being drafted and the tests being written.
3. Each round shows the build, the check, the hidden tests, the review and the
   verifier.
4. The run ends with one of `satisfied`, `satisfied_unverified`,
   `not_converged` or `needs_person`, one line per item with the command that
   showed it, and an `attention:` list.

If you already know what done means, hand it over with `--items items.md`, one
item per line (a line starting `C:` is a constraint, something that must keep
working). Your items come first and keep their wording.

## 5. Read the result

In the run's state directory:

- `contract.md`: what the run decided the goal required. Read this first: a
  verdict is only as good as its contract.
- `verdict.md`: each item, its status, and the command behind it.
- `evidence/`: each command and what it showed, on the build and on the seed.
- `iterations/NNN/changes.patch`: the work as a diff against the baseline.

For machines, `--json` prints one summary document on stdout. The exit code
alone is enough for a script: 0 for `satisfied` or `satisfied_unverified`,
2 for `not_converged`, 9 for `needs_person`, 7 for the cost cap, 5 for a
config error. The README has [the full table](../README.md#exit-codes).

Once you've used a full run's result, record whether it was right:

```sh
volley ledger mark <run-id> right    # or wrong
```

## 6. Other setups

- **A config file.** `volley --config volley.config.ts`, with a
  `VolleyConfig` default export. Flags override it.
- **Examples.** [`examples/`](../examples/) has ready configs: `all-claude`,
  `all-local`, `local-critic`, `ladder`, and one per critic preset.
- **Local models.** `--builder-provider ollama` or `lmstudio`. A local
  builder has a real shell, so it runs only inside volley's container. See
  [Security and sandboxing](./security.md) and the README's
  [Local builder](../README.md#local-builder) section, including the context
  length you need to set.
- **An interrupted run.** `volley resume <run id>`.
- **From an editor.** `volley acp` serves volley to Zed over the Agent Client
  Protocol ([Run volley from Zed](../README.md#run-volley-from-zed)).
- **From runciter.** See [volley and runciter](./runciter.md).
- **From plumbbob.** Hand a step's proof lines to `--items`
  ([Run volley from plumbbob](../README.md#run-volley-from-plumbbob)).
