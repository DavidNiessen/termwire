// SPDX-License-Identifier: GPL-3.0-or-later
// Runs a build command again when it failed because a download was turned away for a while,
// not because of the build itself.
//
//   node scripts/retry-transient.mjs [--attempts 3] [--wait 60] -- <command> [args…]
//
// Maven Central answers runners with "429 Too Many Requests" now and then while Gradle resolves
// the Android project's plugins, and release builds run without caches (so that nothing a
// cache holds can reach a signed build), so they download everything each time. A failure whose
// output shows such a refusal (429, a 5xx, a timeout) is tried again after a pause that grows
// with each attempt (`--wait` seconds, then twice that, …); any other failure ends at once with
// the command's exit code. What earlier attempts downloaded and compiled stays on the runner, so
// a retry only fetches and builds what is missing.

import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';

/** How much of the end of the output is kept to tell why the command failed. */
const TAIL = 256 * 1024;

/** A download refused or cut off for a while, in a build tool's output (Gradle, Cargo, npm). */
const TRANSIENT = [
  /\bstatus code (?:429|50[234])\b/i,
  /\b(?:429 Too Many Requests|502 Bad Gateway|503 Service Unavailable|504 Gateway Time-?out)\b/i,
  /\b(?:Read timed out|Connect timed out|connect timed out|Connection reset|Connection timed out)\b/,
  /\bRemote host terminated the handshake\b/,
];

/** Whether `output`, from a failed run, shows that a download failed for a while. */
export function isTransientFailure(output) {
  return TRANSIENT.some((re) => re.test(output));
}

/** Seconds to wait before attempt `next` (2, 3, …), with `wait` before the second. */
export function backoff(next, wait) {
  return wait * 2 ** (next - 2);
}

/** Parses `[--attempts N] [--wait S] -- command args…`. */
export function parseArgs(argv) {
  const opts = { attempts: 3, wait: 60, command: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') {
      opts.command = argv.slice(i + 1);
      break;
    }
    const value = Number(argv[i + 1]);
    if ((a === '--attempts' || a === '--wait') && Number.isInteger(value) && value >= 0) {
      opts[a.slice(2)] = value;
      i++;
    } else {
      throw new Error(`unknown argument: ${a}`);
    }
  }
  if (opts.command.length === 0) throw new Error('no command after --');
  if (opts.attempts < 1) throw new Error('--attempts must be at least 1');
  return opts;
}

/** Runs `command` once, passing its output through; its exit code and the end of its output. */
function run([cmd, ...args]) {
  return new Promise((resolve) => {
    let tail = '';
    const keep = (chunk) => {
      tail = (tail + chunk.toString()).slice(-TAIL);
    };
    const child = spawn(cmd, args, { stdio: ['inherit', 'pipe', 'pipe'] });
    child.stdout.on('data', (c) => {
      process.stdout.write(c);
      keep(c);
    });
    child.stderr.on('data', (c) => {
      process.stderr.write(c);
      keep(c);
    });
    child.on('error', (err) => resolve({ code: 127, tail: String(err) }));
    child.on('close', (code, signal) => resolve({ code: code ?? (signal ? 1 : 0), tail }));
  });
}

async function main() {
  const { attempts, wait, command } = parseArgs(process.argv.slice(2));
  for (let attempt = 1; ; attempt++) {
    const { code, tail } = await run(command);
    if (code === 0) return 0;
    if (attempt >= attempts || !isTransientFailure(tail)) return code;
    const seconds = backoff(attempt + 1, wait);
    // A GitHub Actions annotation: the run's summary shows that it was tried again.
    console.log(
      `::warning::A download failed for a while (attempt ${String(attempt)} of ${String(attempts)}); trying again in ${String(seconds)}s`,
    );
    await new Promise((r) => setTimeout(r, seconds * 1000));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(
    (code) => process.exit(code),
    (err) => {
      console.error(`retry-transient: ${err instanceof Error ? err.message : String(err)}`);
      process.exit(2);
    },
  );
}
