/**
 * One terminal record: the spec, how many tickets landed, the review line, any flaky check,
 * any criterion left to the operator, the PR.
 */
import { flakyLine } from '../../.shared/checks.ts';
import { artifactsDir, emit, run, trimmed } from '../../.shared/io.ts';
import { operatorLine } from '../../.shared/operator.ts';

run(() => {
  const artifacts = artifactsDir();
  const pr = trimmed(process.env.INPUTS_PR_URL);
  const parts = [
    `Implemented ${trimmed(process.env.INPUTS_TITLE)} (${trimmed(process.env.INPUTS_SPEC_REF)}): ${trimmed(process.env.INPUTS_TOTAL)} ticket(s) on this integration branch, each gated green, checks re-run green on the final tree.`,
    `Review: ${trimmed(process.env.INPUTS_REVIEW)}`,
    flakyLine(artifacts),
    operatorLine(artifacts),
    pr === '' || pr === 'null' ? 'No pull request opened.' : `PR: ${pr}`,
  ];
  emit({ green: true, summary: parts.filter(part => part !== '').join(' ') });
});
