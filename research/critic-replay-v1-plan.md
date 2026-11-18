
- **2026-11-18, step 4 called: the tester doesn't repair the leak, on sonnet or on opus.**
  `vt run q0e --arms at:3,ato:3` (gauntlet `076bd65`, driver tests 266 of 266), six runs, all
  audited ok, the guard clean. The leak is in the final build of 3 of 3 in each arm. No tester
  wrote a test a defective build would fail; one test requires the leaked file and five require a
  state directory inside the workspace. All six ended approved. Mean cost: AT $1.54 (1.15× A), ATO
  $2.21 (1.64× A). The section is in `research/loop-value-finding.md`. Nothing further is planned
  here; the next step is Rob's.
