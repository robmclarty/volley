/**
 * The harness's tally: what a round's evidence adds up to, with no model call
 * (`research/specs/volley-spec-v4.md`, part 6). No seat gives an overall
 * opinion. Only a `fail` the harness reproduced, a failed hidden test or a red
 * gate sends work back (D8 (harness-tallies) in
 * `.plumbbob/builds/2026-11-22-volley-v4-a-build-step-with-a-verdict-you-can-trust/`).
 *
 * The tally reads the verifier's report after the harness has re-run it
 * (`./verifier/reproduce.ts`), so an item's status here is what the harness's
 * own runs support, never what the seat claimed:
 *
 * - `failed`: the gate is red, a hidden test failed, an item's `fail` was
 *   confirmed, or a finding beyond the contract was.
 * - `satisfied_unverified`: none of those, and at least one item stands at
 *   `cannot_verify`, or got no result at all.
 * - `satisfied`: none of those, and every item's `pass` reproduced.
 *
 * Each confirmed failure is kept on a record across rounds with the part that
 * raised it and whether it was gone at the end (D47 (failure-source)), so a
 * later analysis can say which part earned a fix.
 *
 * The archive writes the run folder's `contract.md`, `verdict.json` and one
 * evidence file per item and per finding under `evidence/`, each by rename
 * (D14 (atomic-verdict-writes)), since a resume and the ledger read them
 * back.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { print_items } from './contract/index.js';
import type { reproduce_report } from './verifier/index.js';
import type { Contract, ContractItem, FailureRecord, FailureSource, VerdictStatus } from './types.js';
import { write_atomic } from './workspace.js';

/** The verifier's report after the harness re-ran it. */
export type CheckedReport = Awaited<ReturnType<typeof reproduce_report>>;
type CheckedResult = CheckedReport['results'][number];
type CheckedFinding = CheckedReport['findings'][number];

/** The round's hidden tests, as the harness ran them after a green gate:
 * how many passed of how many ran, and the ids of the items whose hidden
 * tests failed. Only those ids ever leave the harness. */
export type HiddenTally = { passed: number; total: number; failed_items: string[] };

/** One confirmed failure as a round sees it, before it joins the record. */
export type OpenFailure = { source: FailureSource; subject: string; command: string | null };

/** What the tally is handed for one round. */
export type TallyInput = {
  contract: Contract;
  report: CheckedReport;
  gate_green: boolean;
  /** Null when no hidden test ran this round. */
  hidden: HiddenTally | null;
  /** The round being tallied, from 1. */
  round?: number;
  /** The failure record from earlier rounds, carried forward. */
  history?: readonly FailureRecord[];
  /** Slugs of the findings the verifier made from a review lead; a confirmed
   * one is the lead's failure, not a finding beyond the contract. */
  lead_slugs?: ReadonlySet<string>;
};

/** One item's place in the verdict: what the harness's runs support. */
export type ItemVerdict = { id: string; slug: string; status: CheckedResult['status'] | 'no_result' };

/** The round's verdict, as `verdict.json` holds it. */
export type VerdictRecord = {
  status: VerdictStatus;
  round: number;
  gate_green: boolean;
  hidden: { passed: number; total: number } | null;
  items: ItemVerdict[];
  counts: { pass: number; fail: number; cannot_verify: number; no_result: number; findings_confirmed: number };
  /** The items the run reports as not verified: `cannot_verify` or no
   * result. */
  unverified: string[];
  /** Why the status is what it is, one line a reason. */
  reasons: string[];
  failures: FailureRecord[];
};

/** A failure's key on the record: the part and what it was about, so the same
 * item failing for the verifier and for a hidden test are two failures. */
function failure_key(failure: Pick<OpenFailure, 'source' | 'subject'>): string {
  return `${failure.source}:${failure.subject}`;
}

/** The confirmed failures a round holds open: each item `fail` the harness
 * confirmed, each confirmed finding (a review lead's when its slug is one),
 * and each item whose hidden test failed. */
function open_failures(
  report: CheckedReport,
  hidden: HiddenTally | null,
  lead_slugs: ReadonlySet<string> = new Set(),
): OpenFailure[] {
  const open: OpenFailure[] = [];
  for (const result of report.results) {
    if (result.status === 'fail') open.push({ source: 'contract_item', subject: result.item, command: result.command ?? null });
  }
  for (const finding of report.findings) {
    if (finding.check.outcome !== 'confirmed') continue;
    const source: FailureSource = lead_slugs.has(finding.slug) ? 'review_lead' : 'beyond_contract';
    open.push({ source, subject: finding.slug, command: finding.command });
  }
  for (const item of hidden?.failed_items ?? []) open.push({ source: 'hidden_test', subject: item, command: null });
  return open;
}

/**
 * The record carried forward to `round`: a failure open now is open, last
 * seen this round, and new ones join it; a failure on the record that isn't
 * open now is gone. Its rounds stay as they were. The record handed in is
 * never changed. A failure that comes back after it was gone is open again,
 * from the round it was first seen.
 */
export function fold_failures(
  history: readonly FailureRecord[],
  round: number,
  open: readonly OpenFailure[],
): FailureRecord[] {
  const now = new Map(open.map((failure) => [failure_key(failure), failure]));
  const folded = history.map((record): FailureRecord => {
    const failure = now.get(record.key);
    if (failure === undefined) return { ...record, gone_at_end: true };
    now.delete(record.key);
    return { ...record, command: failure.command ?? record.command, last_round: round, gone_at_end: false };
  });
  for (const [key, failure] of now) {
    folded.push({ key, ...failure, first_round: round, last_round: round, gone_at_end: false });
  }
  return folded;
}

/** The tally of one round: a pure function of its evidence. */
export function tally_verdict(input: TallyInput): VerdictRecord {
  const { contract, report, gate_green, hidden } = input;
  const round = input.round ?? 1;
  const by_item = new Map(report.results.map((result) => [result.item, result]));
  const items: ItemVerdict[] = contract.items.map((item) => ({
    id: item.id,
    slug: item.slug,
    status: by_item.get(item.id)?.status ?? 'no_result',
  }));
  const count = (status: ItemVerdict['status']): number => items.filter((item) => item.status === status).length;
  const confirmed_findings = report.findings.filter((finding) => finding.check.outcome === 'confirmed');
  const failures = fold_failures(input.history ?? [], round, open_failures(report, hidden, input.lead_slugs));
  const unverified = items.filter((item) => item.status === 'cannot_verify' || item.status === 'no_result').map((item) => item.id);

  const reasons: string[] = [];
  if (!gate_green) reasons.push('the gate is red');
  if (hidden !== null && hidden.passed < hidden.total) {
    reasons.push(`${String(hidden.total - hidden.passed)} of ${String(hidden.total)} hidden tests failed`);
  }
  for (const item of items.filter((entry) => entry.status === 'fail')) reasons.push(`${item.id} (${item.slug}) failed, reproduced`);
  for (const finding of confirmed_findings) {
    reasons.push(
      input.lead_slugs?.has(finding.slug) === true
        ? `a review lead, ${finding.slug}, reproduced`
        : `a finding beyond the contract, ${finding.slug}, reproduced`,
    );
  }
  const failed = reasons.length > 0;
  if (!failed && unverified.length > 0) reasons.push(`not verified: ${unverified.join(', ')}`);

  const status: VerdictStatus = failed ? 'failed' : unverified.length > 0 ? 'satisfied_unverified' : 'satisfied';
  return {
    status,
    round,
    gate_green,
    hidden: hidden === null ? null : { passed: hidden.passed, total: hidden.total },
    items,
    counts: {
      pass: count('pass'),
      fail: count('fail'),
      cannot_verify: count('cannot_verify'),
      no_result: count('no_result'),
      findings_confirmed: confirmed_findings.length,
    },
    unverified,
    reasons,
    failures,
  };
}

/** The contract as `contract.md` holds it: its items in keyframes form, which
 * `parse_items` reads back, then each amendment with its reason. */
function contract_markdown(contract: Contract): string {
  const parts = ['# Contract\n', '\n', print_items(contract.items)];
  if (contract.amendments.length > 0) {
    parts.push('\n## Amendments\n\n');
    for (const amendment of contract.amendments) {
      parts.push(`- ${amendment.id}, because ${amendment.reason}: was "${amendment.before}", now "${amendment.after}"\n`);
    }
  }
  return parts.join('');
}

/** An item's evidence: the item, what the seat claimed and what the harness's
 * runs support, the command, what was seen, every run of it, and each
 * failure on the record about this item with its source and whether it was
 * gone at the end. */
function item_evidence(item: ContractItem, result: CheckedResult | undefined, failures: readonly FailureRecord[]): unknown {
  return {
    item: item.id,
    slug: item.slug,
    text: item.text,
    source: item.source,
    status: result?.status ?? 'no_result',
    claimed: result?.claimed ?? null,
    command: result?.command ?? null,
    saw: result?.saw ?? null,
    check: result?.check ?? null,
    failures: failures.filter((record) => record.subject === item.id && record.source !== 'beyond_contract' && record.source !== 'review_lead'),
  };
}

/** A finding's evidence, on the same terms. */
function finding_evidence(finding: CheckedFinding, failures: readonly FailureRecord[]): unknown {
  return {
    finding: finding.slug,
    text: finding.text,
    command: finding.command,
    saw: finding.saw,
    check: finding.check,
    failures: failures.filter(
      (record) => record.subject === finding.slug && (record.source === 'beyond_contract' || record.source === 'review_lead'),
    ),
  };
}

function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

/** The file names the archive writes under the run folder, as paths from it. */
export type ArchivedFiles = { contract: string; verdict: string; evidence: string[] };

/**
 * Write the round's archive into `run_dir`: `contract.md`, `verdict.json`,
 * and under `evidence/` one `<item id>.json` per contract item and one
 * `finding-<slug>.json` per finding beyond it (a repeated slug numbered). Each file is written by rename,
 * so a reader never meets a half-written one, and a later round's archive
 * replaces the last one's file by file.
 */
export function archive_verdict(
  run_dir: string,
  contract: Contract,
  report: CheckedReport,
  verdict: VerdictRecord,
): ArchivedFiles {
  const evidence_dir = join(run_dir, 'evidence');
  mkdirSync(evidence_dir, { recursive: true });
  const by_item = new Map(report.results.map((result) => [result.item, result]));
  const evidence: string[] = [];
  for (const item of contract.items) {
    const name = join('evidence', `${item.id}.json`);
    write_atomic(join(run_dir, name), json(item_evidence(item, by_item.get(item.id), verdict.failures)));
    evidence.push(name);
  }
  const seen = new Map<string, number>();
  for (const finding of report.findings) {
    // Two findings may share a slug; the second gets a number, never the
    // first's file.
    const times = (seen.get(finding.slug) ?? 0) + 1;
    seen.set(finding.slug, times);
    const name = join('evidence', `finding-${finding.slug}${times === 1 ? '' : `-${String(times)}`}.json`);
    write_atomic(join(run_dir, name), json(finding_evidence(finding, verdict.failures)));
    evidence.push(name);
  }
  write_atomic(join(run_dir, 'contract.md'), contract_markdown(contract));
  write_atomic(join(run_dir, 'verdict.json'), json(verdict));
  return { contract: 'contract.md', verdict: 'verdict.json', evidence };
}
