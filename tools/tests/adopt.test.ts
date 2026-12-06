/**
 * A run started with `--adopt <run-id>` continues an earlier run's branch. Its baseline is
 * the earlier run's start, not the HEAD it inherits, so the inherited commits count for the
 * gate and are what review diffs. Archon hands the adopted run's artifact directory to every
 * script as ADOPTED_RUN_DIR.
 */
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { repoIdentity } from '../../.shared/baseline.ts';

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

function commit(cwd: string, file: string, text: string, message: string): void {
  writeFileSync(join(cwd, file), text);
  git(cwd, 'add', file);
  git(cwd, 'commit', '-q', '-m', message);
}

/** A repo whose first run's artifact directory sits under `runs/<id>`, as Archon lays them out. */
function setup(): { repo: string; runs: string } {
  const root = mkdtempSync(join(tmpdir(), 'lril-adopt-'));
  const repo = join(root, 'repo');
  mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 'test@example.com');
  git(repo, 'config', 'user.name', 'Test');
  commit(repo, 'README.md', '# Shop\n', 'init');
  mkdirSync(join(repo, 'docs/agents'), { recursive: true });
  writeFileSync(join(repo, 'docs/agents/issue-tracker.md'), '# Issue tracker: Local Markdown\n');
  mkdirSync(join(repo, '.scratch/cards/issues'), { recursive: true });
  writeFileSync(join(repo, '.scratch/cards/issues/01-save-a-card.md'), '# 01: Save a card\n\n**Status:** ready\n\n## Acceptance criteria\n\n- [ ] stored\n');
  writeFileSync(join(repo, '.scratch/cards/issues/02-pick-a-card.md'), '# 02: Pick a card\n\n**Status:** ready\n\n## Acceptance criteria\n\n- [ ] shown\n');
  git(repo, 'add', '.scratch', 'docs');
  git(repo, 'commit', '-q', '-m', 'tickets');
  return { repo, runs: join(root, 'runs') };
}

const TICKET = '.scratch/cards/issues/01-save-a-card.md';
const green = JSON.stringify({ done: true, green: true, criteria_met: true, summary: 'nothing left to do', check_commands: ['true'] });

function fetch(repo: string, runs: string, id: string, adopted = '', ticket = TICKET) {
  const artifacts = join(runs, id);
  mkdirSync(artifacts, { recursive: true });
  const result = run(repo, ['bun', join(PACK, 'implement/scripts/fetch-work.ts')], {
    ARTIFACTS_DIR: artifacts,
    INPUTS_TICKET: ticket,
    ADOPTED_RUN_DIR: adopted === '' ? '' : join(runs, adopted),
  });
  return { ...result, artifacts };
}

function gate(repo: string, artifacts: string, start: string) {
  return run(repo, ['bun', join(PACK, 'implement/scripts/gate.ts')], { ARTIFACTS_DIR: artifacts, INPUTS_VERDICT: green, INPUTS_START_SHA: start });
}

describe('lril-implement under --adopt', () => {
  test('an adopted run keeps the first run\'s start, so the inherited commits pass the gate', () => {
    const { repo, runs } = setup();
    const start = git(repo, 'rev-parse', 'HEAD');
    const first = fetch(repo, runs, 'run-1');
    expect(first.code).toBe(0);
    expect(JSON.parse(first.out).start_sha).toBe(start);

    // The first run commits the work, then fails at its gate for some other reason.
    commit(repo, 'cards.ts', 'export const saved = true;\n', 'save a card');

    // The adopting run finds nothing left to do. Its start is still the first run's, which
    // is also the base its review diffs against (`base: $fetch.output.start_sha`).
    const second = fetch(repo, runs, 'run-2', 'run-1');
    expect(second.code).toBe(0);
    expect(JSON.parse(second.out).start_sha).toBe(start);
    const gated = gate(repo, second.artifacts, start);
    expect(gated.code).toBe(0);
    expect(JSON.parse(gated.out).commits).toBe(1);

    // Adopting the adopter carries the same start forward, and records the chain.
    const third = fetch(repo, runs, 'run-3', 'run-2');
    expect(JSON.parse(third.out).start_sha).toBe(start);
    const record = JSON.parse(readFileSync(join(third.artifacts, 'run', 'baseline.json'), 'utf8'));
    expect(record.adopted_from).toEqual(['run-2', 'run-1']);
  });

  test('an adopted run that recorded no baseline stops with what to do instead of guessing', () => {
    const { repo, runs } = setup();
    mkdirSync(join(runs, 'old-run'), { recursive: true });
    const result = fetch(repo, runs, 'run-2', 'old-run');
    expect(result.code).not.toBe(0);
    expect(result.err).toContain('recorded no baseline');
    expect(result.err).toContain('archon workflow resume old-run');
  });

  test('adopting a run for another ticket is refused', () => {
    const { repo, runs } = setup();
    fetch(repo, runs, 'run-1');
    const result = fetch(repo, runs, 'run-2', 'run-1', '.scratch/cards/issues/02-pick-a-card.md');
    expect(result.code).not.toBe(0);
    expect(result.err).toContain('was for');
  });

  test('the same ticket file spelled another way is the same work', () => {
    const { repo, runs } = setup();
    fetch(repo, runs, 'run-1');
    expect(fetch(repo, runs, 'run-2', 'run-1', `./${TICKET}`).code).toBe(0);
  });

  test('carries the adopted run\'s implementation notes forward', () => {
    const { repo, runs } = setup();
    fetch(repo, runs, 'run-1');
    writeFileSync(join(runs, 'run-1', 'implementation.md'), '# Save a card\n\nBuilt at the store seam.\n');
    const second = fetch(repo, runs, 'run-2', 'run-1');
    expect(readFileSync(join(second.artifacts, 'implementation.md'), 'utf8')).toContain('Built at the store seam.');
  });

  test('adopting a run from another branch is refused', () => {
    const { repo, runs } = setup();
    git(repo, 'checkout', '-q', '-b', 'ticket-1');
    fetch(repo, runs, 'run-1');
    git(repo, 'checkout', '-q', '-b', 'ticket-1-again');
    const result = fetch(repo, runs, 'run-2', 'run-1');
    expect(result.code).not.toBe(0);
    expect(result.err).toContain('worked on branch ticket-1');
  });

  test('adopting a run whose start is not in this branch\'s history is refused', () => {
    const { repo, runs } = setup();
    commit(repo, 'other.ts', 'export const other = 1;\n', 'later rewritten away');
    fetch(repo, runs, 'run-1');
    // The branch is rewound past the adopted run's start, so the start resolves but HEAD lacks it.
    git(repo, 'reset', '-q', '--hard', 'HEAD~1');
    const result = fetch(repo, runs, 'run-2', 'run-1');
    expect(result.code).not.toBe(0);
    expect(result.err).toContain('is not in the history of HEAD');
  });
});

describe('lril-implement-spec under --adopt', () => {
  test('carries the start, the done tickets and the open ticket\'s start into the adopting run', () => {
    const { repo, runs } = setup();
    writeFileSync(join(repo, '.scratch/cards/spec.md'), '# Cards\n\n## Problem Statement\n\np\n');
    writeFileSync(join(repo, '.scratch/cards/issues/02-pick-a-card.md'), '# 02: Pick a card\n\n**Status:** ready\n\n**Blocked by:** 01\n\n## Acceptance criteria\n\n- [ ] shown\n');
    git(repo, 'add', '.scratch');
    git(repo, 'commit', '-q', '-m', 'spec');
    const start = git(repo, 'rev-parse', 'HEAD');
    const script = (path: string, artifacts: string, env: Record<string, string> = {}) =>
      run(repo, ['bun', join(PACK, path)], { ARTIFACTS_DIR: artifacts, INPUTS_SPEC: '.scratch/cards/spec.md', ...env });

    // The first run passes ticket 01's gate, commits ticket 02's work, then fails.
    const first = join(runs, 'run-1');
    expect(script('implement-spec/scripts/load-graph.ts', first).code).toBe(0);
    const one = JSON.parse(script('implement-spec/scripts/next-ticket.ts', first).out);
    commit(repo, 'cards.ts', 'export const saved = true;\n', 'save a card');
    expect(script('implement-spec/scripts/ticket-gate.ts', first, { INPUTS_VERDICT: green, INPUTS_KEY: '01', INPUTS_HEAD_SHA: one.head_sha }).code).toBe(0);
    const two = JSON.parse(script('implement-spec/scripts/next-ticket.ts', first).out);
    expect(two.key).toBe('02');
    commit(repo, 'picker.ts', 'export const pick = 1;\n', 'pick a card');

    // The adopting run resumes at ticket 02 from where 02 started, not from HEAD.
    const second = join(runs, 'run-2');
    const loaded = JSON.parse(script('implement-spec/scripts/load-graph.ts', second, { ADOPTED_RUN_DIR: first }).out);
    expect(loaded.start_sha).toBe(start);
    expect(loaded.open).toBe(1);
    const next = JSON.parse(script('implement-spec/scripts/next-ticket.ts', second).out);
    expect(next.key).toBe('02');
    expect(next.head_sha).toBe(two.head_sha);
    expect(script('implement-spec/scripts/ticket-gate.ts', second, { INPUTS_VERDICT: green, INPUTS_KEY: '02', INPUTS_HEAD_SHA: next.head_sha }).code).toBe(0);
  });

  test('adopting a run that gated every ticket still verifies, and keeps what it left to the operator', () => {
    const { repo, runs } = setup();
    writeFileSync(join(repo, '.scratch/cards/spec.md'), '# Cards\n\n## Problem Statement\n\np\n');
    writeFileSync(
      join(repo, '.scratch/cards/issues/01-save-a-card.md'),
      '# 01: Save a card\n\n**Status:** ready\n\n## Acceptance criteria\n\n- [ ] stored\n- [ ] [operator] Checked on a phone\n',
    );
    git(repo, 'add', '.scratch');
    git(repo, 'commit', '-q', '-m', 'spec');
    const start = git(repo, 'rev-parse', 'HEAD');
    const script = (path: string, artifacts: string, env: Record<string, string> = {}) =>
      run(repo, ['bun', join(PACK, path)], { ARTIFACTS_DIR: artifacts, INPUTS_SPEC: '.scratch/cards/spec.md', ...env });
    const deferring = JSON.stringify({
      done: true,
      green: true,
      criteria_met: true,
      summary: 'built',
      check_commands: ['true'],
      pending_operator_checks: [{ criterion: 'Checked on a phone', steps: 'Open checkout on a phone and save a card.' }],
    });

    // The first run gates both tickets, then fails after the build (at review, say).
    const first = join(runs, 'run-1');
    expect(script('implement-spec/scripts/load-graph.ts', first).code).toBe(0);
    for (const [file, verdict] of [['cards.ts', deferring], ['picker.ts', green]] as const) {
      const next = JSON.parse(script('implement-spec/scripts/next-ticket.ts', first).out);
      commit(repo, file, `export const ${file.slice(0, -3)} = 1;\n`, `build ${next.key}`);
      const gated = script('implement-spec/scripts/ticket-gate.ts', first, {
        INPUTS_VERDICT: verdict,
        INPUTS_KEY: next.key,
        INPUTS_HEAD_SHA: next.head_sha,
        INPUTS_OPERATOR_CRITERIA: JSON.stringify(next.operator_criteria),
      });
      expect(gated.err).toBe('');
    }

    // The adopting run has no ticket left to build, so no gate of its own records anything.
    const second = join(runs, 'run-2');
    const loaded = JSON.parse(script('implement-spec/scripts/load-graph.ts', second, { ADOPTED_RUN_DIR: first }).out);
    expect(loaded.start_sha).toBe(start);
    expect(loaded.open).toBe(0);
    expect(JSON.parse(script('implement-spec/scripts/next-ticket.ts', second).out).all_done).toBe(true);
    const verified = script('implement-spec/scripts/verify.ts', second, { INPUTS_START_SHA: start, INPUTS_FIXER: 'null', INPUTS_RESOLVER: '' });
    expect(verified.err).toBe('');
    expect(JSON.parse(verified.out).commits).toBeGreaterThan(0);
    expect(readFileSync(join(second, 'checks', 'operator.md'), 'utf8')).toContain('Checked on a phone');
  });
});

describe('repository identity', () => {
  test('drops credentials, scheme and .git, so one repository compares equal however it is reached', () => {
    const expected = 'github.com/acme/shop';
    for (const url of ['git@github.com:acme/shop.git', 'https://x-access-token:secret@github.com/acme/shop.git', 'ssh://git@github.com/acme/shop', 'https://GitHub.com/acme/shop/']) {
      expect(repoIdentity(url)).toBe(expected);
    }
    expect(repoIdentity('https://x-access-token:secret@github.com/acme/shop')).not.toContain('secret');
    expect(repoIdentity('C:\\repos\\shop.git')).toBe('c:/repos/shop');
  });
});
