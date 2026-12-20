/**
 * The repo preflight: skipped when a repo has none, and otherwise run with node in the
 * repo, handed the ticket, and able to stop the run with its own words.
 */
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PREFLIGHT_PATH, preflight } from '../../.shared/preflight.ts';

setDefaultTimeout(60_000);

/** A repo with `script` as its preflight (none when undefined) and a fetched ticket beside it. */
function repoWith(script: string | undefined): { repo: string; ticketFile: string } {
  const repo = mkdtempSync(join(tmpdir(), 'lril-preflight-'));
  if (script !== undefined) {
    mkdirSync(join(repo, '.lril'), { recursive: true });
    writeFileSync(join(repo, PREFLIGHT_PATH), script);
  }
  const ticketFile = join(repo, 'ticket.md');
  writeFileSync(ticketFile, '# #42: Retake the planner stills\n\nDrive agy in a pane.\n');
  return { repo, ticketFile };
}

describe('preflight', () => {
  test('does nothing in a repo without .lril/preflight.mjs', () => {
    const { repo, ticketFile } = repoWith(undefined);
    expect(preflight({ repo, ticketFile, ticketRef: '#42' })).toEqual({ ran: false });
  });

  test('lets the ticket go on when the script exits 0', () => {
    const { repo, ticketFile } = repoWith("console.log('agy is signed in');\n");
    expect(preflight({ repo, ticketFile, ticketRef: '#42' })).toEqual({ ran: true });
  });

  test('hands the script the ticket text, its reference, and the repo as its folder', () => {
    const { repo, ticketFile } = repoWith(
      [
        "import { readFileSync, realpathSync } from 'node:fs';",
        "import { dirname } from 'node:path';",
        "import { fileURLToPath } from 'node:url';",
        "const repo = dirname(dirname(fileURLToPath(import.meta.url)));",
        "const text = readFileSync(process.env.LRIL_TICKET_FILE, 'utf8');",
        "if (!text.includes('Drive agy')) { console.error('no ticket text'); process.exitCode = 1; }",
        "if (process.env.LRIL_TICKET_REF !== '#42') { console.error('no ticket ref'); process.exitCode = 1; }",
        "if (realpathSync(process.cwd()) !== realpathSync(repo)) { console.error('not in the repo'); process.exitCode = 1; }",
      ].join('\n'),
    );
    expect(preflight({ repo, ticketFile, ticketRef: '#42' })).toEqual({ ran: true });
  });

  test('stops the run with what the script said when it exits non-zero', () => {
    const { repo, ticketFile } = repoWith("console.error('agy is not signed in: run `agy login`');\nprocess.exitCode = 3;\n");
    expect(() => preflight({ repo, ticketFile, ticketRef: '#42' })).toThrow(
      '.lril/preflight.mjs stopped #42 (exit 3): agy is not signed in: run `agy login`',
    );
  });

  test('says so when a failing script printed nothing', () => {
    const { repo, ticketFile } = repoWith('process.exitCode = 1;\n');
    expect(() => preflight({ repo, ticketFile, ticketRef: '#42' })).toThrow('it printed no reason.');
  });

  test('stops a script that runs past its limit, and fails', () => {
    const { repo, ticketFile } = repoWith("console.log('checking');\nsetTimeout(() => {}, 60_000);\n");
    const started = Date.now();
    expect(() => preflight({ repo, ticketFile, ticketRef: '#42', timeoutMs: 2000 })).toThrow('.lril/preflight.mjs ran past 2 s and was stopped.');
    expect(Date.now() - started).toBeLessThan(30_000);
  });

  test('refuses when the fetched ticket text is missing', () => {
    const { repo } = repoWith("console.log('ok');\n");
    expect(() => preflight({ repo, ticketFile: join(repo, 'absent.md'), ticketRef: '#42' })).toThrow('The ticket text for .lril/preflight.mjs is missing');
  });
});
