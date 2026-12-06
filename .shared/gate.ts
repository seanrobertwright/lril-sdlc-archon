/**
 * The two gates around the implementers.
 *
 * `gate` follows each implementer: its own verdict, the check commands it declared,
 * and proof that the work is committed and nothing is left behind. It records the
 * commands for `verify`, and runs them itself only for an implementer that met every
 * acceptance criterion but did not report green.
 *
 * `verify` runs once per run, on the final tree, after the review fixes and the merge
 * with the base. It re-runs the recorded check commands independently: "I ran the
 * tests" is a claim; this is the evidence. An AI node that declines still exits 0, so
 * run status is never the verdict.
 */
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ATTEMPTS, declaredCommands, describeResult, runChecks } from './checks.ts';
import { note } from './io.ts';
import { write } from './local.ts';
import { authorizeDeferrals, type PendingOperatorCheck, recordOperatorChecks } from './operator.ts';
import { exec, git, tryGit } from './proc.ts';

/** The check commands the last gate to pass recorded, for `verify` to re-run. */
export function lastGreenCommands(artifacts: string): string[] {
  const path = join(artifacts, 'checks', 'commands.json');
  if (!existsSync(path)) return [];
  try {
    return declaredCommands(JSON.parse(readFileSync(path, 'utf8')));
  } catch {
    return [];
  }
}

/** How to run this gate again from where it stopped; '' outside a run. */
function resumeLine(): string {
  const runId = process.env.WORKFLOW_ID ?? '';
  return /^[0-9a-f][0-9a-f-]{7,63}$/i.test(runId)
    ? `\n\nResuming the run reruns this gate without redoing the work before it: archon workflow resume ${runId} --detach`
    : '';
}

export interface ImplementerVerdict {
  readonly done: boolean;
  readonly green: boolean;
  /**
   * Every acceptance criterion is met, whatever the checks did, apart from those listed in
   * `pending_operator_checks`. Absent counts as false.
   */
  readonly criteria_met?: boolean;
  readonly summary: string;
  readonly check_commands: readonly string[];
  /** Criteria the ticket marks `[operator]` that are left for the operator to check (see `operator.ts`). */
  readonly pending_operator_checks?: readonly PendingOperatorCheck[];
}

/** The ticket a gate measures: its key in a spec build ('' for a single ticket) and the criteria it marks `[operator]`. */
export interface GatedTicket {
  readonly key: string;
  readonly operatorCriteria: readonly string[];
}

/** What a review fixer or a merge resolver declares; they run targeted checks only. */
export interface AgentVerdict {
  readonly done: boolean;
  readonly green: boolean;
  readonly summary: string;
}

export interface GateResult {
  readonly passed: true;
  readonly commits: number;
}

export interface VerifyResult {
  readonly passed: true;
  readonly commits: number;
  readonly checks: number;
}

/** Nothing uncommitted, and at least one commit since `startSha`; returns the commit count. */
function committedSince(startSha: string): number {
  const dirty = exec(['git', 'status', '--porcelain']).stdout.trim();
  if (dirty !== '') {
    throw new Error(`Uncommitted changes were left behind; commit or remove them:\n${dirty}`);
  }
  if (tryGit('rev-parse', '--verify', '--quiet', `${startSha}^{commit}`) === undefined) {
    throw new Error(`The recorded start commit ${startSha} does not resolve.`);
  }
  const commits = Number(git('rev-list', '--count', `${startSha}..HEAD`));
  if (commits === 0) {
    throw new Error('Nothing was committed since this run started. The work must be committed to the branch.');
  }
  return commits;
}

/**
 * After an implementer: green by its own account, checks declared, work committed. A green
 * implementer's checks are not run here. One that is done and meets every acceptance
 * criterion but did not report green (a check that failed only in its own sandbox, or one
 * still running when it reported) has its declared checks run here instead, and passes
 * only if every one of them does. Criteria it left to the operator must be ones the ticket
 * marks `[operator]`; a passing gate records them.
 */
export function gate(verdict: ImplementerVerdict, startSha: string, artifacts: string, ticket: GatedTicket): GateResult {
  const notGreen = `The implementer did not reach green.\n${verdict.summary}`;
  if (!verdict.green && !(verdict.done && verdict.criteria_met === true)) throw new Error(notGreen);
  const deferred = authorizeDeferrals(verdict.pending_operator_checks, ticket.operatorCriteria);
  const commands = declaredCommands(verdict.check_commands);
  if (commands.length === 0) {
    if (!verdict.green) throw new Error(notGreen);
    throw new Error(
      'The implementer declared no project checks. It must report the type-check, lint and test commands it ran. ' +
        'A repo with no checks at all needs a guardrail first; lril-retro flags that.',
    );
  }
  const commits = committedSince(startSha);
  if (!verdict.green) {
    const results = runChecks(commands, artifacts, 'gate');
    const failed = results.filter(result => result.code !== 0);
    if (failed.length > 0) {
      throw new Error(
        `${notGreen}\n\n${failed.length} of ${results.length} declared check(s) also failed when the gate ran them:\n` +
          failed.map(result => `$ ${result.command} (${describeResult(result)})\n${result.tail}`).join('\n\n') +
          resumeLine(),
      );
    }
    note(`The implementer did not report green, but met every acceptance criterion, and all ${results.length} check(s) it declared passed when the gate ran them. See checks/gate.md.\n${verdict.summary}`);
  }
  write(join(artifacts, 'checks', 'commands.json'), JSON.stringify(commands, null, 2));
  recordOperatorChecks(artifacts, ticket.key, deferred);
  return { passed: true, commits };
}

/**
 * Once, on the final tree: re-run the recorded check commands. A merge resolver that
 * declined stops the run here. A review fixer's own verdict is advisory, because it runs
 * only targeted checks and these re-runs decide. Check commands that rewrite tracked
 * files (a build that regenerates committed output) do not fail the run: what they
 * changed is stashed, and the record and a note say so.
 */
export function verify(options: {
  readonly startSha: string;
  readonly artifacts: string;
  readonly fixer: AgentVerdict | null;
  readonly resolver: AgentVerdict | null;
}): VerifyResult {
  const { startSha, artifacts, fixer, resolver } = options;
  if (resolver !== null && !resolver.green) {
    throw new Error(`The merge with the base branch was not resolved.\n${resolver.summary}`);
  }
  if (fixer !== null && !fixer.green) {
    note(`The review fixer did not report green; the re-run checks decide.\n${fixer.summary}`);
  }
  const commits = committedSince(startSha);
  const commands = lastGreenCommands(artifacts);
  if (commands.length === 0) {
    throw new Error('No gate recorded the check commands it passed (checks/commands.json), so the branch cannot be verified.');
  }
  const results = runChecks(commands, artifacts, 'verify');
  const failed = results.filter(result => result.code !== 0);
  if (failed.length > 0) {
    throw new Error(
      `${failed.length} of ${results.length} check(s) failed when re-run or were not run:\n` +
        failed.map(result => `$ ${result.command} (${describeResult(result)})\n${result.tail}`).join('\n\n') +
        resumeLine(),
    );
  }
  for (const result of results.filter(r => r.flaky !== undefined)) {
    note(`Flaky: \`${result.command}\` failed (exit ${result.flaky!.code}), then passed when run again (up to ${ATTEMPTS} attempts). See checks/verify.md.`);
  }
  const changed = exec(['git', 'status', '--porcelain']).stdout.trim();
  if (changed !== '') {
    exec(['git', 'stash', 'push', '--include-untracked', '-m', 'lril verify: files the check commands changed']);
    const message = `The check commands changed files in the tree; they were stashed, not committed:\n${changed}`;
    appendFileSync(join(artifacts, 'checks', 'verify.md'), `\n## Files the checks changed\n\n\`\`\`text\n${message}\n\`\`\`\n`);
    note(message);
  }
  return { passed: true, commits, checks: results.length };
}
