// SPDX-License-Identifier: GPL-3.0-or-later
// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

import { backoff, isTransientFailure, parseArgs } from './retry-transient.mjs';

const script = join(dirname(fileURLToPath(import.meta.url)), 'retry-transient.mjs');

describe('isTransientFailure', () => {
  it('knows Maven Central turning a runner away', () => {
    expect(
      isTransientFailure(
        "> Could not GET 'https://repo.maven.apache.org/maven2/org/jetbrains/kotlin/kotlin-gradle-plugins-bom/2.3.21/kotlin-gradle-plugins-bom-2.3.21.pom'. Received status code 429 from server: Too Many Requests",
      ),
    ).toBe(true);
  });

  it('knows server errors and timeouts', () => {
    expect(isTransientFailure('Received status code 503 from server: Service Unavailable')).toBe(
      true,
    );
    expect(isTransientFailure('> Could not GET ...\n   > Read timed out')).toBe(true);
    expect(isTransientFailure('error: failed to download: 502 Bad Gateway')).toBe(true);
    expect(isTransientFailure('Remote host terminated the handshake')).toBe(true);
  });

  it('does not retry a build that is broken', () => {
    expect(isTransientFailure('error[E0308]: mismatched types')).toBe(false);
    expect(
      isTransientFailure(
        '> Could not find org.example:missing:1.0.\n  Searched in the following locations:\n    - https://repo.maven.apache.org/maven2/org/example/missing/1.0/missing-1.0.pom',
      ),
    ).toBe(false);
    expect(isTransientFailure('Received status code 404 from server: Not Found')).toBe(false);
    expect(isTransientFailure('Received status code 401 from server: Unauthorized')).toBe(false);
  });
});

describe('backoff', () => {
  it('doubles the wait for each attempt', () => {
    expect(backoff(2, 60)).toBe(60);
    expect(backoff(3, 60)).toBe(120);
    expect(backoff(4, 60)).toBe(240);
  });
});

describe('parseArgs', () => {
  it('reads the options and the command', () => {
    expect(parseArgs(['--attempts', '4', '--wait', '30', '--', 'pnpm', 'build', '--x'])).toEqual({
      attempts: 4,
      wait: 30,
      command: ['pnpm', 'build', '--x'],
    });
    expect(parseArgs(['--', 'make'])).toEqual({ attempts: 3, wait: 60, command: ['make'] });
  });

  it('refuses what it does not know', () => {
    expect(() => parseArgs(['make'])).toThrow(/unknown argument/);
    expect(() => parseArgs(['--attempts', 'x', '--', 'make'])).toThrow(/unknown argument/);
    expect(() => parseArgs(['--attempts', '0', '--', 'make'])).toThrow(/at least 1/);
    expect(() => parseArgs(['--wait', '5'])).toThrow(/no command/);
  });
});

describe('the command', () => {
  let dir = '';
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = '';
  });

  /**
   * Runs the script on a command that fails with `message` the first `failures` times (counted
   * in a file), then succeeds; how many times it ran, its exit code and output.
   */
  function runWith(message, failures, attempts = 3) {
    dir = mkdtempSync(join(tmpdir(), 'retry-'));
    const count = join(dir, 'count');
    const body = `const fs=require('fs');const f=${JSON.stringify(count)};const n=(fs.existsSync(f)?Number(fs.readFileSync(f,'utf8')):0)+1;fs.writeFileSync(f,String(n));if(n<=${String(failures)}){console.error(${JSON.stringify(message)});process.exit(7)}console.log('built')`;
    const res = spawnSync(
      process.execPath,
      [script, '--attempts', String(attempts), '--wait', '0', '--', process.execPath, '-e', body],
      { encoding: 'utf8' },
    );
    return {
      runs: Number(readFileSync(count, 'utf8')),
      code: res.status,
      out: res.stdout + res.stderr,
    };
  }

  it('tries a rate-limited build again until it succeeds', () => {
    const r = runWith('Received status code 429 from server: Too Many Requests', 2);
    expect(r).toMatchObject({ runs: 3, code: 0 });
    expect(r.out).toContain('built');
    expect(r.out).toContain('::warning::A download failed for a while (attempt 1 of 3)');
  });

  it('gives up after the last attempt with the command exit code', () => {
    expect(runWith('Received status code 429', 5, 2)).toMatchObject({ runs: 2, code: 7 });
  });

  it('does not try a broken build again', () => {
    expect(runWith('error: mismatched types', 1)).toMatchObject({ runs: 1, code: 7 });
  });
});
