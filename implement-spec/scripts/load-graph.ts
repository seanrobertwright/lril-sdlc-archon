/**
 * Load the spec's task graph, snapshot the spec, and pin the integration branch's start:
 * HEAD, or under `--adopt` the adopted run's start (see `.shared/baseline.ts`), with the
 * tickets it finished and the one it was building.
 */
import { join, relative, resolve } from 'node:path';
import { adoptedRunDir, pinBaseline } from '../../.shared/baseline.ts';
import { checkLimitMs } from '../../.shared/checks.ts';
import { loadGraph, readState, specText, statePaths, writeState } from '../../.shared/graph.ts';
import { artifactsDir, emit, run, trimmed } from '../../.shared/io.ts';
import { write } from '../../.shared/local.ts';
import { exec } from '../../.shared/proc.ts';

run(() => {
  checkLimitMs(); // A bad limit is refused now, not at a gate hours later.
  const artifacts = artifactsDir();
  const ref = trimmed(process.env.INPUTS_SPEC) || trimmed(process.env.ARGUMENTS);
  const graph = loadGraph(ref);
  if (exec(['git', 'status', '--porcelain']).stdout.trim() !== '') {
    throw new Error('The integration branch has uncommitted changes. Start from a clean checkout.');
  }
  // What an adoption must match: the spec issue, or the spec file however its path is spelled.
  const work = graph.tracker === 'local' ? relative(process.cwd(), resolve(graph.spec.ref)).replace(/\\/g, '/') : graph.spec.ref;
  const baseline = pinBaseline(artifacts, work);
  const paths = statePaths(artifacts);
  write(paths.graph, JSON.stringify(graph, null, 2));
  // Resume-safe: keep what an earlier attempt of this run, or the run it adopted, already
  // finished. The adopted run's tickets were gated on this branch, which pinBaseline checked.
  const adopted = adoptedRunDir();
  const own = readState(artifacts);
  const inherited = adopted === undefined ? { done: [] } : readState(adopted);
  const done = [...new Set([...inherited.done, ...own.done, ...graph.tickets.filter(ticket => ticket.done).map(ticket => ticket.key)])];
  const current = own.current ?? inherited.current;
  writeState(artifacts, current === undefined || done.includes(current.key) ? { done } : { done, current });
  const specPath = join(artifacts, 'work', 'spec.md');
  write(specPath, specText(graph));
  emit({
    tracker: graph.tracker,
    spec_ref: graph.spec.ref,
    spec_number: graph.spec.number,
    title: graph.spec.title,
    spec_path: resolve(specPath),
    start_sha: baseline.start_sha,
    total: graph.tickets.length,
    // Count the graph's own tickets: an inherited key may name a ticket the spec has since dropped.
    open: graph.tickets.filter(ticket => !done.includes(ticket.key)).length,
  });
});
