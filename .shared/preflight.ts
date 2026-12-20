/**
 * The repo preflight: a project's own check that a ticket can be built on this machine,
 * run before any agent spends on it.
 *
 * A project opts in by committing `.lril/preflight.mjs`. It runs with `node` in the run's
 * worktree, with the ticket's text in the file `LRIL_TICKET_FILE` names and its reference
 * (`#42`, a ticket file path, or `inline description`) in `LRIL_TICKET_REF`. Exit 0 lets
 * the ticket go on. Any other exit, or a run past `PREFLIGHT_TIMEOUT_MS`, fails the node
 * with the script's output as the reason. A repo without the file is not checked.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { note } from './io.ts';
import { exec, type Result } from './proc.ts';

/** Where a project keeps its preflight, relative to the repo root. */
export const PREFLIGHT_PATH = '.lril/preflight.mjs';

/** How long a preflight may run. The node's own `timeout:` in the workflow must be above it. */
export const PREFLIGHT_TIMEOUT_MS = 120_000;

/** The most of the script's output a failure carries: its tail, where the reason usually is. */
const OUTPUT_CHARS = 4000;

export interface PreflightOptions {
  /** The repo root: the run's worktree. */
  readonly repo: string;
  /** The ticket's text, as this run fetched it. */
  readonly ticketFile: string;
  readonly ticketRef: string;
  readonly timeoutMs?: number;
}

/** What the script printed, stdout then stderr, cut to its last `OUTPUT_CHARS` characters. */
function output(result: Result): string {
  const text = [result.stdout.trim(), result.stderr.trim()].filter(part => part !== '').join('\n');
  return text.length > OUTPUT_CHARS ? `...${text.slice(-OUTPUT_CHARS)}` : text;
}

/**
 * Run the repo's preflight for one ticket. `ran` is false when the repo has none. Throws,
 * with the script's output, when it exits non-zero or runs past its limit.
 */
export function preflight(options: PreflightOptions): { ran: boolean } {
  const script = join(options.repo, PREFLIGHT_PATH);
  if (!existsSync(script)) return { ran: false };
  if (!existsSync(options.ticketFile)) {
    throw new Error(`The ticket text for ${PREFLIGHT_PATH} is missing: ${options.ticketFile}.`);
  }
  const timeoutMs = options.timeoutMs ?? PREFLIGHT_TIMEOUT_MS;
  let result: Result;
  try {
    result = exec(['node', script], {
      cwd: options.repo,
      timeoutMs,
      env: { LRIL_TICKET_FILE: options.ticketFile, LRIL_TICKET_REF: options.ticketRef },
    });
  } catch (error) {
    throw new Error(`${PREFLIGHT_PATH} could not be run with node: ${error instanceof Error ? error.message : String(error)}`);
  }
  const said = output(result);
  if (result.timedOut) {
    throw new Error(`${PREFLIGHT_PATH} ran past ${timeoutMs / 1000} s and was stopped.${said === '' ? '' : `\n${said}`}`);
  }
  if (result.code !== 0) {
    throw new Error(`${PREFLIGHT_PATH} stopped ${options.ticketRef} (exit ${result.code}): ${said === '' ? 'it printed no reason.' : said}`);
  }
  if (said !== '') note(said);
  return { ran: true };
}
