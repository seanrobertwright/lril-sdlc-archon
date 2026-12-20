/** The repo preflight (see `.shared/preflight.ts`) for the frontier ticket, before its implementer runs. */
import { join } from 'node:path';
import { artifactsDir, emit, run, trimmed } from '../../.shared/io.ts';
import { preflight } from '../../.shared/preflight.ts';

run(() => {
  // next-ticket wrote the ticket's text here.
  const ticketFile = join(artifactsDir(), 'current', 'ticket.md');
  emit(preflight({ repo: process.cwd(), ticketFile, ticketRef: trimmed(process.env.INPUTS_REF) }));
});
