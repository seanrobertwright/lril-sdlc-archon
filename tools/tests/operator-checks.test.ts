/**
 * An acceptance criterion only the operator can check (a live build, a device in hand) is
 * marked `[operator]` in the ticket. The implementer lists it under `pending_operator_checks`
 * with the steps to check it, and it does not count against `green` or `criteria_met`. The
 * gate accepts only criteria the ticket marks, as read by the node before the implementer,
 * still requires the automated checks, and records the list so the outcome and the pull
 * request carry it.
 */
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { operatorCriteria } from '../../.shared/operator.ts';

const PACK = resolve(import.meta.dir, '..', '..');
// Each test spawns several bun and git subprocesses; on Windows that outlasts the 5s default.
setDefaultTimeout(60_000);

function run(cwd: string, argv: string[], env: Record<string, string> = {}): { code: number; out: string; err: string } {
  const result = Bun.spawnSync(argv, { cwd, stdout: 'pipe', stderr: 'pipe', env: { ...process.env, ADOPTED_RUN_DIR: '', ...env } });
  return { code: result.exitCode ?? 1, out: result.stdout.toString().trim(), err: result.stderr.toString() };
}

function git(cwd: string, ...args: string[]): string {
  const result = run(cwd, ['git', ...args]);
  if (result.code !== 0) throw new Error(`git ${args.join(' ')}: ${result.err}`);
  return result.out;
}

const LIVE = 'Checked in a live build, with what was seen noted on the pull request';
const PAGE = 'The features page says what this ticket adds';
const STEPS = 'Launch the build, dismiss a Review card, push a commit, and confirm the card returns.';
const TICKET = [
  '# 07: Dismiss an action card',
  '',
  '## Acceptance criteria',
  '',
  '- [ ] A dismissed card stays hidden until its subject changes',
  `- [ ] [operator] ${LIVE}`,
  `- [ ] ${PAGE}`,
  '',
].join('\n');
const TICKET_PATH = '.scratch/cards/issues/07-dismiss-an-action-card.md';

/**
 * A repo with the ticket, fetched by the real fetch-work, then one commit of work. Returns
 * the start and the [operator] criteria as fetch's output hands them to the gate.
 */
function setup(): { repo: string; start: string; artifacts: string; marked: string } {
  const root = mkdtempSync(join(tmpdir(), 'lril-operator-'));
  const repo = join(root, 'repo');
  mkdirSync(join(repo, '.scratch/cards/issues'), { recursive: true });
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 'test@example.com');
  git(repo, 'config', 'user.name', 'Test');
  writeFileSync(join(repo, TICKET_PATH), TICKET);
  git(repo, 'add', '.scratch');
  git(repo, 'commit', '-q', '-m', 'ticket');
  const artifacts = join(root, 'artifacts');
  const fetched = run(repo, ['bun', join(PACK, 'implement/scripts/fetch-work.ts')], { ARTIFACTS_DIR: artifacts, INPUTS_TICKET: TICKET_PATH });
  if (fetched.code !== 0) throw new Error(fetched.err);
  const work = JSON.parse(fetched.out);
  writeFileSync(join(repo, 'cards.ts'), 'export const dismissed = true;\n');
  git(repo, 'add', 'cards.ts');
  git(repo, 'commit', '-q', '-m', 'dismiss a card');
  return { repo, start: work.start_sha, artifacts, marked: JSON.stringify(work.operator_criteria) };
}

function verdict(pending: unknown, options: { green?: boolean; checks?: string[] } = {}): string {
  return JSON.stringify({
    done: true,
    green: options.green ?? true,
    criteria_met: true,
    summary: 'built; the live check is left to the operator',
    check_commands: options.checks ?? ['true'],
    pending_operator_checks: pending,
  });
}

function gate(env: { repo: string; artifacts: string; start: string; marked: string }, body: string) {
  return run(env.repo, ['bun', join(PACK, 'implement/scripts/gate.ts')], {
    ARTIFACTS_DIR: env.artifacts,
    INPUTS_VERDICT: body,
    INPUTS_START_SHA: env.start,
    INPUTS_OPERATOR_CRITERIA: env.marked,
  });
}

describe('the [operator] criteria a ticket marks', () => {
  test('are read from checklist lines, one line each', () => {
    expect(operatorCriteria(TICKET)).toEqual([LIVE]);
    // A marker that ends its line does not take the next line as its criterion.
    expect(operatorCriteria('- [ ] [operator]\n- [ ] the next criterion\n')).toEqual([]);
  });

  test('reach the gate through fetch\'s output', () => {
    expect(JSON.parse(setup().marked)).toEqual([LIVE]);
  });
});

describe('pending operator checks at the implement gate', () => {
  test('a criterion the ticket marks [operator] is deferred, recorded, and reaches the outcome', () => {
    const env = setup();
    const gated = gate(env, verdict([{ criterion: LIVE, steps: STEPS }]));
    expect(gated.err).toBe('');
    expect(gated.code).toBe(0);
    const record = readFileSync(join(env.artifacts, 'checks', 'operator.md'), 'utf8');
    expect(record).toContain('# Left to the operator');
    expect(record).toContain(LIVE);
    expect(record).toContain(STEPS);

    const outcome = run(env.repo, ['bun', join(PACK, 'implement/scripts/outcome.ts')], {
      ARTIFACTS_DIR: env.artifacts,
      INPUTS_TITLE: 'Dismiss an action card',
      INPUTS_REF: TICKET_PATH,
      INPUTS_REVIEW: 'clean',
      INPUTS_PR_URL: 'null',
    });
    expect(JSON.parse(outcome.out).summary).toContain(`Left to the operator: ${LIVE}`);
  });

  test('the marker on the deferred entry itself, and spacing, do not matter', () => {
    const gated = gate(setup(), verdict([{ criterion: `[operator]  ${LIVE}.`, steps: STEPS }]));
    expect(gated.code).toBe(0);
  });

  test('a criterion the ticket does not mark [operator] cannot be deferred', () => {
    const env = setup();
    const gated = gate(env, verdict([{ criterion: PAGE, steps: 'read it' }]));
    expect(gated.code).not.toBe(0);
    expect(gated.err).toContain('does not mark [operator]');
    expect(gated.err).toContain(PAGE);
    expect(existsSync(join(env.artifacts, 'checks', 'operator.md'))).toBe(false);
  });

  test('marking the criterion in the run\'s ticket snapshot does not authorize it', () => {
    const env = setup();
    // The implementer can write to the artifacts; the gate reads fetch's output, not this file.
    writeFileSync(join(env.artifacts, 'work', 'ticket.md'), TICKET.replace(`- [ ] ${PAGE}`, `- [ ] [operator] ${PAGE}`));
    const gated = gate(env, verdict([{ criterion: PAGE, steps: 'read it' }]));
    expect(gated.code).not.toBe(0);
    expect(gated.err).toContain('does not mark [operator]');
  });

  test('a deferral without steps is refused', () => {
    const gated = gate(setup(), verdict([{ criterion: LIVE, steps: ' ' }]));
    expect(gated.code).not.toBe(0);
    expect(gated.err).toContain('steps');
  });

  test('a failing automated check still blocks when the rest is deferred', () => {
    const env = setup();
    const gated = gate(env, verdict([{ criterion: LIVE, steps: STEPS }], { green: false, checks: ['true', 'false'] }));
    expect(gated.code).not.toBe(0);
    expect(gated.err).toContain('1 of 2 declared check(s) also failed when the gate ran them');
    expect(existsSync(join(env.artifacts, 'checks', 'operator.md'))).toBe(false);
  });

  test('a verdict with nothing deferred records nothing, and clears what a resumed gate recorded before', () => {
    const env = setup();
    expect(gate(env, verdict([])).code).toBe(0);
    expect(existsSync(join(env.artifacts, 'checks', 'operator.md'))).toBe(false);
    expect(gate(env, verdict([{ criterion: LIVE, steps: STEPS }])).code).toBe(0);
    expect(gate(env, verdict([])).code).toBe(0);
    expect(existsSync(join(env.artifacts, 'checks', 'operator.md'))).toBe(false);
  });
});

describe('pending operator checks at the implement-spec ticket gate', () => {
  test('takes the marked criteria from next-ticket and records the deferral under the ticket\'s key', () => {
    const env = setup();
    mkdirSync(join(env.artifacts, 'state'), { recursive: true });
    writeFileSync(
      join(env.artifacts, 'state', 'graph.json'),
      JSON.stringify({ tracker: 'github', spec: { ref: '#6', number: 6, title: 'Cards', dir: '' }, tickets: [{ key: '#7', ref: '#7', title: 'Dismiss', blocked_by: [], done: false }] }),
    );
    const gated = run(env.repo, ['bun', join(PACK, 'implement-spec/scripts/ticket-gate.ts')], {
      ARTIFACTS_DIR: env.artifacts,
      INPUTS_VERDICT: verdict([{ criterion: LIVE, steps: STEPS }]),
      INPUTS_KEY: '#7',
      INPUTS_HEAD_SHA: env.start,
      INPUTS_OPERATOR_CRITERIA: env.marked,
    });
    expect(gated.err).toBe('');
    expect(gated.code).toBe(0);
    const record = readFileSync(join(env.artifacts, 'checks', 'operator.md'), 'utf8');
    expect(record).toContain('## #7');
    expect(record).toContain(LIVE);
  });
});
