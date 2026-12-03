/**
 * The verifier's side of the verdict: the report it hands back, one result
 * per contract item and any finding beyond it (`schema.ts`), and the
 * harness's re-run of each command in a clean copy, which decides what of it
 * stands (`reproduce.ts`). The seat that writes the report, with a shell in
 * a throwaway copy of the build, is `run.ts`, with its prompts in `prompt.ts`
 * and its tools in `tools.ts`.
 */
export { parse_report } from './schema.js';
export type { VerifierReport } from './schema.js';
export { apply_rulings, merge_narrow, record_commands, reproduce_report, rerun_recorded, standing_items } from './reproduce.js';
export type { RecordedCommand, RegressionRun, ReproduceOptions, RulingRecord, SeedOption } from './reproduce.js';
