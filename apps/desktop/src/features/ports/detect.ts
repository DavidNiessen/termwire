// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Finds the ports a program says it listens on, in a line of terminal output: addresses on
 * the machine itself (`http://localhost:5173/`, `127.0.0.1:8080`, `0.0.0.0:3000`, `[::1]:4000`,
 * `:::3000`) and phrases (`listening on port 3000`, `Listening on :8080`).
 *
 * Output is untrusted and can be long: a line is looked at up to [`MAX_LINE`] characters,
 * once, with plain scans (no backtracking expression), and gives at most [`MAX_PER_LINE`]
 * ports. Addresses of other machines, connection strings (`postgres://…@localhost:5432`,
 * `user@localhost:22`) and lines that report a failure (`address already in use`) are left
 * out.
 */

/** A port found in output, as a forward reaches it on the terminal's machine. */
export interface FoundPort {
  port: number;
  /** `localhost` (every interface or the name), or the loopback address listened on. */
  host: string;
  scheme: 'http' | 'https';
  /** The path of the address it was found in (`/` when none), without query or fragment. */
  path: string;
}

/** Lines longer than this are only looked at up to here. */
export const MAX_LINE = 2000;
/** At most this many ports come from one line. */
export const MAX_PER_LINE = 8;
/** Paths longer than this are left out (the address is kept). */
const MAX_PATH = 200;

/** Words of a line that tells of a failure: what it names is not listening for the program. */
const FAILURE = [
  'in use',
  'eaddrinuse',
  'eacces',
  'error',
  'fail',
  'unable',
  'cannot',
  "can't",
  'could not',
  "couldn't",
  'refused',
  'timed out',
  'timeout',
  'denied',
  'not listening',
];

/** Words that, before `port`, say a server listens on it. */
const LISTENING = [
  'listen',
  'serving',
  'server',
  'running',
  'started',
  'starting',
  'bound',
  'available',
  'ready',
  'accepting',
  'exposed',
];

const isDigit = (c: string | undefined) => c !== undefined && c >= '0' && c <= '9';
const isLetter = (c: string | undefined) => c !== undefined && c >= 'a' && c <= 'z';
const isWordChar = (c: string | undefined) => isDigit(c) || isLetter(c) || c === '_';
/** Characters kept in a path: unreserved ones, `/` and percent escapes. */
const isPathChar = (c: string) => /^[A-Za-z0-9\-._~/%]$/.test(c);

/** `text` with ASCII letters in lower case (the same length, unlike `toLowerCase`). */
function asciiLower(text: string): string {
  return text.replace(/[A-Z]/g, (c) => c.toLowerCase());
}

/**
 * The port in `low` at `at`: 1 to 5 digits, 1 to 65535, not followed by a digit, a letter or
 * a dot and more of a word (`:3000.5`, `:80abc`). Returns it and where it ends.
 */
function readPort(low: string, at: number): { port: number; end: number } | null {
  let end = at;
  while (end < low.length && end - at < 6 && isDigit(low[end])) end++;
  const digits = end - at;
  if (digits === 0 || digits > 5) return null;
  const after = low[end];
  if (isWordChar(after)) return null;
  if (after === '.' && isWordChar(low[end + 1])) return null;
  const port = Number(low.slice(at, end));
  return port >= 1 && port <= 65535 ? { port, end } : null;
}

/** Whether `low` has `word` ending right before `end`, as a word of its own. */
function endsWithWord(low: string, end: number, word: string): boolean {
  const start = end - word.length;
  if (start < 0 || low.slice(start, end) !== word) return false;
  const before = low[start - 1];
  return !isWordChar(before) && before !== '.' && before !== '-' && before !== '@';
}

/**
 * The host of an address whose port's `:` is at `colon`: the name a forward connects to and
 * where the address starts, or `null` for a host that is not the machine itself.
 */
function hostBefore(low: string, colon: number): { host: string; start: number } | null {
  for (const [text, host] of [
    ['localhost', 'localhost'],
    ['0.0.0.0', 'localhost'],
    ['[::1]', '::1'],
    ['[::]', 'localhost'],
    ['[0:0:0:0:0:0:0:1]', '::1'],
  ] as const) {
    if (endsWithWord(low, colon, text)) return { host, start: colon - text.length };
  }
  // `:::3000`: every interface, as Node prints it.
  if (low.slice(colon - 2, colon) === '::' && low[colon - 3] !== ':' && !isWordChar(low[colon - 3]))
    return { host: 'localhost', start: colon - 2 };
  // 127.x.y.z: up to 15 characters of digits and dots.
  let start = colon;
  while (start > 0 && colon - start < 15 && (isDigit(low[start - 1]) || low[start - 1] === '.'))
    start--;
  const ip = low.slice(start, colon);
  const octets = ip.split('.');
  if (
    octets.length === 4 &&
    octets[0] === '127' &&
    octets.every((o) => o.length > 0 && o.length <= 3 && Number(o) <= 255) &&
    endsWithWord(low, colon, ip)
  ) {
    return { host: ip, start };
  }
  return null;
}

/** The scheme written before an address starting at `start`: `null` if none, `''` if not web. */
function schemeBefore(low: string, start: number): 'http' | 'https' | '' | null {
  if (low.slice(start - 3, start) !== '://') {
    // `user@localhost:22`, `host=localhost:5432`: a connection to it, not a listener.
    const before = low[start - 1];
    return before === '@' || before === '=' ? '' : null;
  }
  let s = start - 3;
  while (s > 0 && start - 3 - s < 12 && (isLetter(low[s - 1]) || low[s - 1] === '+')) s--;
  const scheme = low.slice(s, start - 3);
  if (scheme === 'http' || scheme === 'ws') return 'http';
  if (scheme === 'https' || scheme === 'wss') return 'https';
  return '';
}

/** The path of an address, starting at `at` (`/` when none). */
function readPath(text: string, at: number): string {
  if (text[at] !== '/') return '/';
  let end = at;
  while (end < text.length && end - at <= MAX_PATH && isPathChar(text[end] ?? '')) end++;
  if (end - at > MAX_PATH) return '/';
  // Sentence punctuation after an address is not part of it.
  let path = text.slice(at, end).replace(/[.,]+$/, '');
  // `%` only as an escape.
  if (/%(?![0-9A-Fa-f]{2})/.test(path)) path = '/';
  return path || '/';
}

/** Ports in a line of output (see the module's comment). */
export function findPorts(line: string): FoundPort[] {
  const text = line.length > MAX_LINE ? line.slice(0, MAX_LINE) : line;
  // Most lines have no address and none of the words: they cost one scan.
  if (!/:\d|port|listening/i.test(text)) return [];
  const low = asciiLower(text);
  if (FAILURE.some((w) => low.includes(w))) return [];
  const out: FoundPort[] = [];
  const add = (p: FoundPort) => {
    if (out.length < MAX_PER_LINE && !out.some((x) => x.port === p.port)) out.push(p);
  };
  // Addresses: each `:` followed by a digit.
  for (let colon = low.indexOf(':'); colon !== -1; colon = low.indexOf(':', colon + 1)) {
    if (!isDigit(low[colon + 1])) continue;
    const port = readPort(low, colon + 1);
    if (!port) continue;
    const host = hostBefore(low, colon);
    if (!host) continue;
    const scheme = schemeBefore(low, host.start);
    if (scheme === '') continue;
    add({
      port: port.port,
      host: host.host,
      scheme: scheme ?? 'http',
      path: scheme ? readPath(text, port.end) : '/',
    });
  }
  // `listening on port 3000`, `server running at port: 8080`.
  for (let at = low.indexOf('port'); at !== -1; at = low.indexOf('port', at + 4)) {
    if (isLetter(low[at - 1]) || isLetter(low[at + 4])) continue;
    const window = low.slice(Math.max(0, at - 48), at);
    if (!LISTENING.some((w) => window.includes(w))) continue;
    let n = at + 4;
    while (n < low.length && n - at < 8 && ' :=#'.includes(low[n] ?? 'x')) n++;
    const port = readPort(low, n);
    if (port) add({ port: port.port, host: 'localhost', scheme: 'http', path: '/' });
  }
  // `Listening on :8080`, `listening at 3000`.
  for (const phrase of ['listening on ', 'listening at ']) {
    for (let at = low.indexOf(phrase); at !== -1; at = low.indexOf(phrase, at + 1)) {
      let n = at + phrase.length;
      while (low[n] === ' ') n++;
      if (low[n] === ':') n++;
      const port = readPort(low, n);
      if (port && low[port.end] !== ':') {
        add({ port: port.port, host: 'localhost', scheme: 'http', path: '/' });
      }
    }
  }
  return out;
}

/** The address of a port to open in the browser, at `port` on this device. */
export function browserUrl(found: Pick<FoundPort, 'scheme' | 'path'>, port: number): string {
  return `${found.scheme}://localhost:${String(port)}${found.path}`;
}
