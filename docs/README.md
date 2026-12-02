# volley docs

These pages explain volley as a system: what its parts are, why they're
split the way they are, and where it sits beside other tools. The
[README](../README.md) remains the reference for every flag, exit code and
file. Where the two differ, the README is right and this folder is out of
date.

![The full run: contract, red-first tests, build, check, hidden tests, review, verifier, reproduction and tally](./diagrams/full-run-flowchart.svg)

## Pages

- [How it works](./how-it-works.md): the two runs, each part of the full
  run in order, what carries between rounds, and what a run leaves behind.
- [Why it works this way](./why.md): the problem volley is aimed at, the
  ideas behind each part, and what has and hasn't been shown yet.
- [Getting started](./getting-started.md): install, a first run with a cost
  cap, a first full run, and how to read the result.
- [Security and sandboxing](./security.md): what each seat can reach, how
  the hidden tests are kept hidden, and the container a local builder runs in.
- [volley and runciter](./runciter.md): how volley runs as a build stage
  inside runciter, over the `runciter.run/1` protocol.
- [Compared with similar tools](./comparison.md): coding agents, agent
  platforms, test-first generators, and volley's sibling projects.

## Diagrams

All in [`diagrams/`](./diagrams/), as plain SVG:

| Diagram | Shows |
| --- | --- |
| [full-run-flowchart.svg](./diagrams/full-run-flowchart.svg) | Every moving part of `--verify always`, in order |
| [builder-critic-loop.svg](./diagrams/builder-critic-loop.svg) | The default run |
| [verify-evidence.svg](./diagrams/verify-evidence.svg) | How each kind of verifier claim is checked |
| [trust-boundaries.svg](./diagrams/trust-boundaries.svg) | Where each part runs and what it can reach |
| [runciter-protocol.svg](./diagrams/runciter-protocol.svg) | volley as a runciter run child |

`pnpm diagram` prints a third view, drawn from the code itself: the fascicle
flow in `src/flow.ts`, as a tree.
