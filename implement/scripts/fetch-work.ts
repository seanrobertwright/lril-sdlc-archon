/**
 * Resolve the ticket (or described work) and pin the commit this run's work is measured
 * from: HEAD, or under `--adopt` the adopted run's start (see `.shared/baseline.ts`).
 */
import { createHash } from 'node:crypto';
import { relative, resolve } from 'node:path';
import { pinBaseline } from '../../.shared/baseline.ts';
import { checkLimitMs } from '../../.shared/checks.ts';
import { artifactsDir, emit, run, trimmed } from '../../.shared/io.ts';
import { resolveWork, type Work } from '../../.shared/work.ts';

/** What an adoption must match: the issue, the ticket file however its path is spelled, or the whole description. */
function identity(work: Work, ref: string): string {
  if (work.kind === 'github') return work.ref;
  if (work.kind === 'local') return relative(process.cwd(), resolve(work.path)).replace(/\\/g, '/');
  return `the inline work "${work.title}" (${createHash('sha256').update(ref).digest('hex').slice(0, 12)})`;
}

run(() => {
  checkLimitMs(); // A bad limit is refused now, not at a gate hours later.
  const ref = trimmed(process.env.INPUTS_TICKET) || trimmed(process.env.ARGUMENTS);
  const artifacts = artifactsDir();
  const work = resolveWork(ref, artifacts);
  emit({ ...work, start_sha: pinBaseline(artifacts, identity(work, ref)).start_sha });
});
