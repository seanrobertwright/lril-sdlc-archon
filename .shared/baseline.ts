/**
 * The commit a run's work is measured from: the gate counts commits since it, review diffs
 * against it, and sync falls back to it. A fresh run starts at HEAD. A run started with
 * `archon workflow run --adopt <run-id>` continues that run's branch, so its HEAD already
 * holds the earlier work; it carries the adopted run's baseline forward instead, so the
 * inherited commits count and get reviewed. It also carries forward the records later
 * nodes read (see `INHERITED`), so work the adopted run already gated is not lost.
 *
 * Each run records its baseline in its artifacts (`run/baseline.json`) for a later run to
 * adopt. Archon hands a script the adopted run's artifact directory as ADOPTED_RUN_DIR
 * ('' without an adoption).
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { write } from './local.ts';
import { exec, git, tryGit } from './proc.ts';

export interface Baseline {
  readonly start_sha: string;
  /** The work the run was for: a ticket or spec reference, or a fingerprint of an inline description. */
  readonly work: string;
  /** origin as host and path, with no credentials (see `repoIdentity`); '' in a repo with no origin. */
  readonly origin: string;
  /** The branch the run worked on; '' on a detached HEAD. */
  readonly branch: string;
  /** The runs this one continues, nearest first: the adopted run, the run it adopted, and so on. */
  readonly adopted_from: readonly string[];
}

const RECORD = join('run', 'baseline.json');

/**
 * What an adopting run takes over from the run it adopts, when it has none of its own: the
 * implementation notes the PR is written from, the check commands the last gate passed (which
 * `verify` re-runs), and the criteria left to the operator.
 */
const INHERITED = ['implementation.md', join('checks', 'commands.json'), join('checks', 'operator.json'), join('checks', 'operator.md')];

/**
 * A remote URL reduced to what names the repository: host and path, with no scheme, no
 * credentials (a URL may carry a token, which must never be stored or printed), no `.git`,
 * in lower case. `git@github.com:o/r.git`, `https://x:token@github.com/o/r` and
 * `ssh://git@github.com/o/r` all become `github.com/o/r`. A local path is kept as a path.
 */
export function repoIdentity(url: string): string {
  const text = url.trim();
  let identity: string;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
    try {
      const parsed = new URL(text);
      identity = `${parsed.hostname}${parsed.pathname}`;
    } catch {
      identity = '';
    }
  } else {
    // scp-like `user@host:path`, but not a Windows drive (`C:\` or `C:/`).
    const scp = /^(?:[^@/\\]+@)?([^:/\\]+):(?![\\/])(.+)$/.exec(text);
    identity = scp === null ? text.replace(/\\/g, '/') : `${scp[1]}/${scp[2]}`;
  }
  return identity.replace(/\/+$/, '').replace(/\.git$/i, '').toLowerCase();
}

function origin(): string {
  const url = tryGit('remote', 'get-url', 'origin');
  return url === undefined ? '' : repoIdentity(url);
}

function branch(): string {
  return tryGit('symbolic-ref', '--quiet', '--short', 'HEAD') ?? '';
}

function readRecord(path: string): Baseline | undefined {
  if (!existsSync(path)) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    throw new Error(`${path} is not valid JSON.`);
  }
  const record = value as Partial<Baseline> | null;
  if (
    record === null ||
    typeof record !== 'object' ||
    typeof record.start_sha !== 'string' ||
    !/^[0-9a-f]{40}$/.test(record.start_sha) ||
    typeof record.work !== 'string' ||
    typeof record.origin !== 'string' ||
    typeof record.branch !== 'string' ||
    !Array.isArray(record.adopted_from) ||
    !record.adopted_from.every(entry => typeof entry === 'string')
  ) {
    throw new Error(`${path} is not a baseline record.`);
  }
  return record as Baseline;
}

/**
 * The adopted run's baseline, checked against this run: the same work, the same origin and
 * branch (each compared only when both runs had one), and a start in HEAD's history.
 */
function adopted(dir: string, work: string): Baseline {
  const id = basename(dir);
  const record = readRecord(join(dir, RECORD));
  if (record === undefined) {
    throw new Error(
      `The adopted run ${id} recorded no baseline (${RECORD}), so this run cannot tell where its work began and will not guess. ` +
        `Resume that run instead, which keeps its start commit: archon workflow resume ${id}`,
    );
  }
  if (record.work !== work) {
    throw new Error(`The adopted run ${id} was for ${record.work}, not ${work}. Adopt a run for the same work.`);
  }
  const here = { origin: origin(), branch: branch() };
  if (record.origin !== '' && here.origin !== '' && record.origin !== here.origin) {
    throw new Error(`The adopted run ${id} ran against ${record.origin}, but this repository's origin is ${here.origin}.`);
  }
  if (record.branch !== '' && here.branch !== '' && record.branch !== here.branch) {
    throw new Error(`The adopted run ${id} worked on branch ${record.branch}, but this run is on ${here.branch}. Adopt the run whose branch this is.`);
  }
  if (tryGit('rev-parse', '--verify', '--quiet', `${record.start_sha}^{commit}`) === undefined) {
    throw new Error(`The adopted run ${id} started at ${record.start_sha}, which does not resolve in this repository.`);
  }
  const ancestor = exec(['git', 'merge-base', '--is-ancestor', record.start_sha, 'HEAD']);
  if (ancestor.code === 1) {
    throw new Error(`The adopted run ${id} started at ${record.start_sha}, which is not in the history of HEAD. Adopt the run whose branch this is.`);
  }
  if (ancestor.code !== 0) {
    throw new Error(`git merge-base --is-ancestor failed (exit ${ancestor.code}): ${ancestor.stderr.trim()}`);
  }
  return {
    start_sha: record.start_sha,
    work,
    origin: here.origin || record.origin,
    branch: here.branch || record.branch,
    adopted_from: [id, ...record.adopted_from],
  };
}

/** Copy each inherited record the adopted run has and this run does not; a resumed node keeps its own. */
function inherit(dir: string, artifacts: string): void {
  for (const path of INHERITED) {
    const from = join(dir, path);
    const to = join(artifacts, path);
    if (!existsSync(from) || existsSync(to)) continue;
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(from, to);
  }
}

/**
 * Pin this run's baseline and record it for a later adoption: the adopted run's when one
 * is adopted, else HEAD. `work` names what the run is for; an adoption must match it.
 * Under an adoption, the adopted run's records are carried forward too.
 */
export function pinBaseline(artifacts: string, work: string): Baseline {
  const dir = adoptedRunDir();
  const baseline =
    dir === undefined
      ? { start_sha: git('rev-parse', 'HEAD'), work, origin: origin(), branch: branch(), adopted_from: [] }
      : adopted(dir, work);
  if (dir !== undefined) inherit(dir, artifacts);
  write(join(artifacts, RECORD), JSON.stringify(baseline, null, 2));
  return baseline;
}

/** The adopted run's artifact directory, or undefined without an adoption. */
export function adoptedRunDir(): string | undefined {
  const dir = (process.env.ADOPTED_RUN_DIR ?? '').trim();
  return dir === '' ? undefined : dir;
}
