/**
 * One terminal record for the run: what was built, the review line, any flaky check, any
 * criterion left to the operator, and the PR if any.
 */
import { flakyLine } from '../../.shared/checks.ts';
import { artifactsDir, emit, run, trimmed } from '../../.shared/io.ts';
import { operatorLine } from '../../.shared/operator.ts';

run(() => {
  const artifacts = artifactsDir();
  const pr = trimmed(process.env.INPUTS_PR_URL);
  const parts = [
    `Built ${trimmed(process.env.INPUTS_TITLE)} (${trimmed(process.env.INPUTS_REF)}); checks re-run green and committed.`,
    `Review: ${trimmed(process.env.INPUTS_REVIEW)}`,
    flakyLine(artifacts),
    operatorLine(artifacts),
    pr === '' || pr === 'null' ? 'No pull request opened (pass --input pr=true to open one).' : `PR: ${pr}`,
  ];
  emit({ green: true, summary: parts.filter(part => part !== '').join(' ') });
});
