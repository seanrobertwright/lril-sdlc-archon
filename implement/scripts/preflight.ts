/** The repo preflight (see `.shared/preflight.ts`) for the fetched ticket, before the implementer runs. */
import { join } from 'node:path';
import { artifactsDir, emit, run, trimmed } from '../../.shared/io.ts';
import { preflight } from '../../.shared/preflight.ts';

run(() => {
  // fetch wrote the ticket's text here (`.shared/work.ts`).
  const ticketFile = join(artifactsDir(), 'work', 'ticket.md');
  emit(preflight({ repo: process.cwd(), ticketFile, ticketRef: trimmed(process.env.INPUTS_REF) }));
});
