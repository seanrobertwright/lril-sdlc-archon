/** Green gate: the implementer's verdict, its declared checks recorded for verify, and committed work. */
import { gate, type ImplementerVerdict } from '../../.shared/gate.ts';
import { artifactsDir, emit, parseJson, run, trimmed } from '../../.shared/io.ts';
import { parseMarked } from '../../.shared/operator.ts';

run(() => {
  const verdict = parseJson<ImplementerVerdict>('the implementer verdict', trimmed(process.env.INPUTS_VERDICT));
  // fetch's output, fixed before the implementer ran: the criteria the ticket marks [operator].
  const operatorCriteria = parseMarked(trimmed(process.env.INPUTS_OPERATOR_CRITERIA));
  emit(gate(verdict, trimmed(process.env.INPUTS_START_SHA), artifactsDir(), { key: '', operatorCriteria }));
});
