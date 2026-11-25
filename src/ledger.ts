/**
 * The run's ledger: the review leads that never became evidence
 * (`research/specs/volley-spec-v4.md`, part 5). Review reads the diff for
 * what running can't see, and its findings are leads, not verdicts. Each
 * lead goes to the verifier's next pass to be reproduced; one the verifier
 * turns into a `fail` the harness confirms blocks like any other failure,
 * raised by a review lead (D47 (failure-source) in
 * `.plumbbob/builds/2026-11-22-volley-v4-a-build-step-with-a-verdict-you-can-trust/`).
 * Every other lead lands here: reported with the run, and never a reason to
 * send work back, since nothing a seat says alone decides a run (D8
 * (harness-tallies)).
 *
 * This is the run's own record, `lead_ledger.json` in the run's state
 * directory, written by rename after each round that reviewed (D14
 * (atomic-verdict-writes)). It is not the real-use ledger under the state
 * root (`./use_ledger.ts`), which records whole runs and Rob's mark on them.
 *
 * Nothing here calls a model. Which of a round's leads stand is read off the
 * verifier's report after the harness re-ran it: a lead stands when a
 * finding under its slug was confirmed.
 */
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Lead } from './review/schema.js';
import type { CheckedReport } from './verdict.js';
import { write_atomic } from './workspace.js';

/** The ledger's file, in the run's state directory. */
export const LEAD_LEDGER_FILE = 'lead_ledger.json';

/** A lead as the verifier is handed it: the review seat's lead, under a slug
 * the verifier can report a finding by. */
export type OpenLead = Lead & { slug: string };

/** Why a lead went to the ledger instead of sending work back. */
export type LedgerReason =
  /** The verifier reported no finding for it. */
  | 'not_reproduced'
  /** The verifier reported one, and the harness's runs of its command did
   * not confirm it (refuted, dropped as refuted before, or unchecked). */
  | 'not_confirmed';

/** One lead on the ledger: what the reviewer said, where, the round it was
 * raised in, and why it stands as a lead alone. */
export type LedgerEntry = {
  slug: string;
  file: string;
  line: number;
  text: string;
  round: number;
  reason: LedgerReason;
  /** The harness's reason, when the verifier offered a command for it and
   * the harness did not confirm it. */
  detail?: string;
};

/** A slug the verifier's finding schema takes: lower-case words joined by
 * hyphens. */
function finding_slug(text: string): string {
  const slug = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug === '' ? 'lead' : slug;
}

/** The round's leads as the verifier is handed them, each under a slug of
 * the finding schema's form and unique in the round, so a finding names
 * exactly one lead. */
export function open_leads(leads: readonly Lead[]): OpenLead[] {
  const taken = new Set<string>();
  return leads.map((lead) => {
    const base = finding_slug(lead.slug);
    let slug = base;
    for (let n = 2; taken.has(slug); n += 1) slug = `${base}-${String(n)}`;
    taken.add(slug);
    return { ...lead, slug };
  });
}

/** The slugs of the round's leads, which the tally reads a confirmed finding
 * under as the lead's failure. */
export function lead_slugs(leads: readonly OpenLead[]): Set<string> {
  return new Set(leads.map((lead) => lead.slug));
}

/** What became of a round's leads: those a confirmed finding stands for,
 * and the ledger entries for the rest. */
export type LeadOutcome = { confirmed: OpenLead[]; ledger: LedgerEntry[] };

/** Sort a round's leads by the verifier's report after the harness re-ran
 * it: a lead with a confirmed finding under its slug is confirmed, and every
 * other lead is a ledger entry, with why. */
export function settle_leads(leads: readonly OpenLead[], report: CheckedReport, round: number): LeadOutcome {
  const confirmed: OpenLead[] = [];
  const ledger: LedgerEntry[] = [];
  for (const lead of leads) {
    const findings = report.findings.filter((finding) => finding.slug === lead.slug);
    if (findings.some((finding) => finding.check.outcome === 'confirmed')) {
      confirmed.push(lead);
      continue;
    }
    const entry = { slug: lead.slug, file: lead.file, line: lead.line, text: lead.text, round };
    const tried = findings[0];
    if (tried === undefined) {
      ledger.push({ ...entry, reason: 'not_reproduced' });
      continue;
    }
    const detail = 'reason' in tried.check ? tried.check.reason : `the harness's check came to ${tried.check.outcome}`;
    ledger.push({ ...entry, reason: 'not_confirmed', detail });
  }
  return { confirmed, ledger };
}

/** The run's ledger with a round's entries added: a lead raised again, at
 * the same file and under the same slug, keeps its first entry. */
export function merge_ledger(ledger: readonly LedgerEntry[], added: readonly LedgerEntry[]): LedgerEntry[] {
  const key = (entry: LedgerEntry): string => `${entry.file}\u0000${entry.slug}`;
  const seen = new Set(ledger.map(key));
  const merged = [...ledger];
  for (const entry of added) {
    if (seen.has(key(entry))) continue;
    seen.add(key(entry));
    merged.push(entry);
  }
  return merged;
}

/** The run's ledger as its state directory holds it; empty before any round
 * reviewed, and on every run without a review seat. */
export function read_ledger(run_dir: string): LedgerEntry[] {
  let held: { entries?: unknown } | null;
  try {
    held = JSON.parse(readFileSync(join(run_dir, LEAD_LEDGER_FILE), 'utf8')) as { entries?: unknown } | null;
  } catch {
    // No ledger yet, or one cut short: the run has no entry to read back.
    return [];
  }
  return Array.isArray(held?.entries) ? (held.entries as LedgerEntry[]) : [];
}

/** Write the run's ledger into `run_dir`, by rename. */
export function archive_ledger(run_dir: string, entries: readonly LedgerEntry[]): void {
  mkdirSync(run_dir, { recursive: true });
  write_atomic(join(run_dir, LEAD_LEDGER_FILE), `${JSON.stringify({ entries }, null, 2)}\n`);
}
