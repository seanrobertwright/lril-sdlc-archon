/**
 * Acceptance criteria only the operator can check, such as a live build or a device in
 * hand. The ticket marks each one `[operator]` (`- [ ] [operator] <criterion>`). An
 * implementer lists the ones it leaves open under `pending_operator_checks`, with the steps
 * to check them, and they do not count against `green` or `criteria_met`.
 *
 * The ticket is the authority: a deferral of any criterion it does not mark is refused. The
 * marked criteria are read from the ticket's own text (a GitHub issue's body, never its
 * comments) by a node that runs before the implementer, and reach the gate as that node's
 * output, which the implementer cannot change. The accepted list is recorded in
 * `checks/operator.md` for the outcome and the pull request.
 */
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { write } from './local.ts';

export const OPERATOR_MARK = '[operator]';

export interface PendingOperatorCheck {
  /** The criterion's text, as the ticket words it. */
  readonly criterion: string;
  /** How the operator checks it. */
  readonly steps: string;
}

interface Recorded extends PendingOperatorCheck {
  /** The ticket it belongs to in a spec build; '' for a single-ticket run. */
  readonly ticket: string;
}

/** Comparable form of a criterion: no marker, single spaces, no trailing period, any case. */
function normalize(text: string): string {
  return text
    .replace(/^\s*\[operator\]\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\.$/, '')
    .toLowerCase();
}

/** The criteria a ticket's text marks `[operator]`, as checklist items `- [ ] [operator] <text>`. */
export function operatorCriteria(ticket: string): string[] {
  return [...ticket.matchAll(/^[ \t]*[-*][ \t]+\[[ xX]\][ \t]+\[operator\][ \t]*(\S[^\n]*)$/gim)].map(match => match[1]!.trim());
}

/** Parse the marked criteria a node handed the gate as JSON at the boundary. */
export function parseMarked(text: string): string[] {
  if (text === '' || text === 'null') return [];
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error("The ticket's [operator] criteria are not valid JSON.");
  }
  if (!Array.isArray(value) || !value.every(entry => typeof entry === 'string')) {
    throw new Error("The ticket's [operator] criteria must be a list of strings.");
  }
  return value;
}

/** Parse the verdict's list at the boundary: absent is none; anything else must be well formed. */
export function parsePending(value: unknown): PendingOperatorCheck[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new Error('pending_operator_checks must be a list of { criterion, steps }.');
  return value.map((entry, index) => {
    const item = entry as Partial<PendingOperatorCheck> | null;
    if (item === null || typeof item !== 'object' || typeof item.criterion !== 'string' || item.criterion.trim() === '') {
      throw new Error(`pending_operator_checks[${index}] has no criterion.`);
    }
    if (typeof item.steps !== 'string' || item.steps.trim() === '') {
      throw new Error(`pending_operator_checks[${index}] ("${item.criterion.trim()}") has no steps for the operator to check it.`);
    }
    return { criterion: item.criterion.trim(), steps: item.steps.trim() };
  });
}

/** Refuse any deferral of a criterion the ticket does not mark `[operator]`; return the accepted list. */
export function authorizeDeferrals(value: unknown, allowed: readonly string[]): PendingOperatorCheck[] {
  const pending = parsePending(value);
  if (pending.length === 0) return [];
  const marked = new Set(allowed.map(normalize));
  const refused = pending.filter(entry => !marked.has(normalize(entry.criterion)));
  if (refused.length > 0) {
    throw new Error(
      `The implementer left criteria to the operator that the ticket does not mark [operator]:\n` +
        refused.map(entry => `- ${entry.criterion}`).join('\n') +
        `\n\nOnly a criterion written "- [ ] ${OPERATOR_MARK} <criterion>" in the ticket can be deferred; any other unmet criterion means criteria_met is false.` +
        (allowed.length === 0 ? ' This ticket marks none.' : `\nThe ticket marks:\n${allowed.map(text => `- ${text}`).join('\n')}`),
    );
  }
  return pending;
}

function paths(artifacts: string): { json: string; md: string } {
  return { json: join(artifacts, 'checks', 'operator.json'), md: join(artifacts, 'checks', 'operator.md') };
}

function readRecorded(artifacts: string): Recorded[] {
  const path = paths(artifacts).json;
  return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as Recorded[]) : [];
}

/** Record a ticket's accepted deferrals, replacing any it recorded before (a resumed gate). */
export function recordOperatorChecks(artifacts: string, ticket: string, pending: readonly PendingOperatorCheck[]): void {
  const kept = readRecorded(artifacts).filter(entry => entry.ticket !== ticket);
  const all = [...kept, ...pending.map(entry => ({ ticket, ...entry }))];
  if (all.length === 0) {
    rmSync(paths(artifacts).json, { force: true });
    rmSync(paths(artifacts).md, { force: true });
    return;
  }
  write(paths(artifacts).json, JSON.stringify(all, null, 2));
  const tickets = [...new Set(all.map(entry => entry.ticket))];
  const items = (key: string) =>
    all
      .filter(entry => entry.ticket === key)
      .map(entry => `- **${entry.criterion}**\n  ${entry.steps}`)
      .join('\n');
  const body = tickets.map(key => (key === '' ? items(key) : `## ${key}\n\n${items(key)}`)).join('\n\n');
  write(
    paths(artifacts).md,
    `# Left to the operator\n\nThe ticket marks these criteria ${OPERATOR_MARK}: only the operator can check them, after the run.\n\n${body}\n`,
  );
}

/** One line for an outcome summary, or '' when nothing was left to the operator. */
export function operatorLine(artifacts: string): string {
  const recorded = readRecorded(artifacts);
  if (recorded.length === 0) return '';
  return `Left to the operator: ${recorded.map(entry => (entry.ticket === '' ? entry.criterion : `${entry.ticket} ${entry.criterion}`)).join('; ')}. See checks/operator.md.`;
}
