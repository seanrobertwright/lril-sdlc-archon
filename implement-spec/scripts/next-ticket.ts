/**
 * Pick the next frontier ticket (every blocker done), or declare the graph finished. A
 * ticket keeps the commit it started from until its gate passes, so a resumed or adopting
 * run that finds its work already committed still counts that work.
 */
import { join } from 'node:path';
import { readGraph, readState, ticketText, writeState } from '../../.shared/graph.ts';
import { artifactsDir, emit, run } from '../../.shared/io.ts';
import { write } from '../../.shared/local.ts';
import { operatorCriteria } from '../../.shared/operator.ts';
import { exec, git } from '../../.shared/proc.ts';
import { frontier } from '../../.shared/tickets.ts';

run(() => {
  const artifacts = artifactsDir();
  const graph = readGraph(artifacts);
  const state = readState(artifacts);
  const done = new Set(state.done);
  const head = git('rev-parse', 'HEAD');
  const open = graph.tickets.filter(ticket => !done.has(ticket.key));
  if (open.length === 0) {
    emit({ all_done: true, key: '', ref: '', title: '', head_sha: head, operator_criteria: [] });
    return;
  }
  const ready = frontier(graph.tickets, done);
  const next = ready[0];
  if (next === undefined) {
    throw new Error(
      `No ticket is ready: ${open.map(ticket => ticket.key).join(', ')} still wait on blockers that are not done.`,
    );
  }
  const started =
    state.current?.key === next.key && exec(['git', 'merge-base', '--is-ancestor', state.current.head_sha, 'HEAD']).code === 0
      ? state.current.head_sha
      : head;
  writeState(artifacts, { done: state.done, current: { key: next.key, head_sha: started } });
  const ticket = ticketText(graph, next);
  write(join(artifacts, 'current', 'ticket.md'), ticket.text);
  // Read before the implementer runs and handed to the gate as this node's output, so the
  // implementer cannot widen what it may leave to the operator.
  emit({ all_done: false, key: next.key, ref: next.ref, title: next.title, head_sha: started, operator_criteria: operatorCriteria(ticket.body) });
});
