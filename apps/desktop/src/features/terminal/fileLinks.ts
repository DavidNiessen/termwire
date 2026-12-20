// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * File names in terminal output open in the editor: paths (`src/main.rs`, `~/notes.md`,
 * `/etc/hosts`), bare names with an extension (`README.md` in `ls` output), with a line and
 * column (`main.rs:12:5`, Python's `File "x.py", line 12`). Candidates are resolved against the
 * terminal's working directory on the terminal's own machine (this device, or the host over its
 * SFTP channel) and only become links when the file exists. The `tw open` command of the shell
 * integration uses the same way in.
 *
 * Names no pattern can tell from ordinary words (`LICENSE`, `.gitignore`, a folder `tests`, `my
 * notes.txt`) are found by reading the working directory: any of its entries' names written in
 * the output is a link (see [`Listing`]).
 */
import type { IDisposable, ILink, Terminal } from '@xterm/xterm';
import { toast } from 'sonner';

import { commands, type FileEntry, type FsSource } from '@/lib/ipc';
import i18n from '@/lib/i18n';
import { useApp, type TerminalTab } from '@/stores/app';

import { containerSource } from '../containers/model';
import { openDiff } from '../editor/diff';
import { openFolder, openInEditor, parentPath } from '../editor/open';
import { currentEditorSettings } from '../editor/settings';
import { isMarker, waitForClose } from '../editor/waiters';
import { useExplorer } from '../explorer/store';
import { terminalCwd } from './cwdStore';
import type { BlockTracker } from './blocks';
import { findPaths } from './hints';
import { CWD, outputFolders } from './listedFolders';
import { isUncPath, unescape633 } from './shellDialect';
import { terminalRegistry } from './registry';

export interface Candidate {
  start: number;
  end: number;
  /** The path as written (without a line suffix). */
  path: string;
  line?: number;
  column?: number;
  /** The entry of the [`Listing`] it names: known to exist, nothing to look up. */
  entry?: FileEntry;
  /**
   * The folder `path` is relative to, if not the one the output was written in: a path through
   * a folder of the [`Listing`] (`src/LICENSE`) is relative to that listing's folder.
   */
  base?: string;
}

/**
 * The entries of the folder a terminal's output is read against (its working directory), by
 * name, so names the patterns cannot tell from words are found too (`LICENSE`, `.gitignore`,
 * `tests`, `my notes.txt`).
 */
export interface Listing {
  source: FsSource;
  /** The folder, as its machine names it. */
  path: string;
  /** Entries by their name in Unicode NFC. */
  entries: ReadonlyMap<string, FileEntry>;
  /**
   * Names with white space in them, by their first word (NFC), longest first: output is cut
   * into words, so these are looked for from the word they start with.
   */
  spaced: ReadonlyMap<string, readonly string[]>;
}

/** The listing of folder `path` on `source` with `entries`. */
export function makeListing(source: FsSource, path: string, entries: FileEntry[]): Listing {
  const byName = new Map<string, FileEntry>();
  const spaced = new Map<string, string[]>();
  for (const e of entries) {
    if (!e.name || e.name === '.' || e.name === '..') continue;
    byName.set(e.name.normalize('NFC'), e);
    const first = /^\S+(?=\s)/.exec(e.name)?.[0];
    if (!first) continue;
    const key = first.normalize('NFC');
    const list = spaced.get(key);
    if (list) list.push(e.name);
    else spaced.set(key, [e.name]);
  }
  for (const list of spaced.values()) list.sort((a, b) => b.length - a.length);
  return { source, path, entries: byName, spaced };
}

/** What may come before a name in output: white space, opening quotes and brackets. */
const OPENERS = `'"\`([{<`;
/**
 * What may come after a name: closing quotes and brackets, punctuation, and the marks `ls -F`
 * puts after names (`dir/`, `run*`, `link@`, `sock=`, `fifo|`).
 */
const CLOSERS = `'"\`)]}>.,;:!?/*@=|`;
/** `:12` or `:12:5` after a name. */
const LINE_SUFFIX = /:(\d+)(?::(\d+))?/y;

function lineSuffix(text: string, at: number): { length: number; line?: number; column?: number } {
  LINE_SUFFIX.lastIndex = at;
  const m = LINE_SUFFIX.exec(text);
  if (!m) return { length: 0 };
  return { length: m[0].length, line: Number(m[1]), ...(m[2] ? { column: Number(m[2]) } : {}) };
}

/**
 * The names of `listing`'s entries in `text`, each a whole word (or words, for names with
 * spaces): quotes, brackets, punctuation and `ls -F` marks around it are not part of it, a
 * `:line:column` after it is read.
 */
function findListed(text: string, listing: Listing): Candidate[] {
  const out: Candidate[] = [];
  const endsName = (i: number) =>
    i >= text.length || /\s/.test(text.charAt(i)) || CLOSERS.includes(text.charAt(i));
  let next = 0;
  for (const m of text.matchAll(/\S+/g)) {
    if (m.index < next) continue;
    const word = m[0];
    let a = 0;
    while (a < word.length - 1 && OPENERS.includes(word.charAt(a))) a++;
    const starts = a > 0 ? [0, a] : [0];
    const found = (() => {
      // A name with spaces in it, from its first word.
      for (const s of starts) {
        const first = /^\S+/.exec(word.slice(s))?.[0] ?? '';
        for (const name of listing.spaced.get(first.normalize('NFC')) ?? []) {
          const start = m.index + s;
          if (!text.startsWith(name, start) || !endsName(start + name.length)) continue;
          const entry = listing.entries.get(name.normalize('NFC'));
          if (entry) return { start, end: start + name.length, entry };
        }
      }
      // A one-word name: the word itself, then without what is around it. Closers come off
      // the end one at a time, so a name that ends in one (`notes.`) is still found; a
      // `:line:column` is tried without. A path through a listed folder (`src/LICENSE`, which
      // the patterns leave alone as they do `and/or`) is a candidate to look up.
      for (const s of starts) {
        for (let e = word.length; e > s; e--) {
          const name = word.slice(s, e);
          const bare = /^(.+?):\d+(?::\d+)?$/.exec(name)?.[1];
          const start = m.index + s;
          for (const n of bare ? [name, bare] : [name]) {
            const entry = listing.entries.get(n.normalize('NFC'));
            if (entry) return { start, end: start + n.length, entry };
          }
          const path = bare ?? name;
          const slash = path.indexOf('/');
          const folder =
            slash > 0 ? listing.entries.get(path.slice(0, slash).normalize('NFC')) : undefined;
          // Only once what comes after it is off (`src/x:12:`, `src/x/`).
          const ends = !CLOSERS.includes(path.charAt(path.length - 1));
          if ((folder?.kind === 'dir' || folder?.kind === 'symlink') && ends) {
            return { start, end: start + path.length, base: listing.path };
          }
          if (!CLOSERS.includes(word.charAt(e - 1))) break;
        }
      }
      return null;
    })();
    if (!found) continue;
    const suffix = lineSuffix(text, found.end);
    out.push({
      start: found.start,
      end: found.end + suffix.length,
      path: text.slice(found.start, found.end),
      ...('entry' in found ? { entry: found.entry } : { base: found.base }),
      ...(suffix.line ? { line: suffix.line } : {}),
      ...(suffix.column ? { column: suffix.column } : {}),
    });
    next = found.end + suffix.length;
  }
  return out;
}

/**
 * What candidate `c` names, to look up from the folder the output was written in: the entry's
 * path, a path made absolute from its [`Candidate.base`], or the path as written.
 */
export function candidatePath(c: Candidate): string {
  if (c.entry) return c.entry.path;
  if (!c.base) return c.path;
  const windows = /^[A-Za-z]:\\/.test(c.base) || (c.base.includes('\\') && !c.base.includes('/'));
  const sep = windows ? '\\' : '/';
  return `${c.base.replace(/[\\/]+$/, '')}${sep}${windows ? c.path.replace(/\//g, '\\') : c.path}`;
}

/** A bare file name with an extension that starts with a letter (`a.md`, not `1.2.3` or `0.5s`). */
const BARE = /(?<![\w/.~@%+-])[\w@%+-][\w.@%+-]*\.[A-Za-z]\w{0,11}(?::\d+(?::\d+)?)?(?![\w/])/g;
/** Python tracebacks: `File "path", line 12`. */
const PYTHON = /File "([^"]+)", line (\d+)/g;
/** `path(12,5)` as compilers on Windows write it. */
const PAREN = /((?:[A-Za-z]:)?[\w./\\~-]+\.\w+)\((\d+)(?:,(\d+))?\)/g;

function split(raw: string): { path: string; line?: number; column?: number } {
  const m = /^(.*?):(\d+)(?::(\d+))?$/.exec(raw);
  if (!m?.[1]) return { path: raw };
  return { path: m[1], line: Number(m[2]), ...(m[3] ? { column: Number(m[3]) } : {}) };
}

/**
 * File name candidates in one line of terminal text; with `listing`, also the names of its
 * entries (see [`Listing`]).
 */
export function findCandidates(text: string, listing?: Listing | null): Candidate[] {
  const out: Candidate[] = [];
  const taken: [number, number][] = [];
  const free = (a: number, b: number) => taken.every(([x, y]) => b <= x || a >= y);
  const add = (c: Candidate) => {
    // `\\host\share\…` in output must not become a link: resolving it on Windows connects to
    // that host (and signs in with the user's Windows credentials).
    if (!c.path || isUncPath(c.path) || c.path.startsWith('\\??\\')) return;
    if (!free(c.start, c.end)) return;
    taken.push([c.start, c.end]);
    out.push(c);
  };
  for (const m of text.matchAll(PYTHON)) {
    const path = m[1] ?? '';
    const start = m.index + m[0].indexOf(path);
    add({ start, end: start + path.length, path, line: Number(m[2]) });
  }
  for (const m of text.matchAll(PAREN)) {
    const path = m[1] ?? '';
    add({
      start: m.index,
      end: m.index + m[0].length,
      path,
      line: Number(m[2]),
      ...(m[3] ? { column: Number(m[3]) } : {}),
    });
  }
  for (const m of findPaths(text)) add({ start: m.start, end: m.end, ...split(m.text) });
  // Before bare names: a name in the listing needs no looking up.
  if (listing) for (const c of findListed(text, listing)) add(c);
  for (const m of text.matchAll(BARE)) {
    const raw = m[0].replace(/[.,;:]+$/, '');
    add({ start: m.index, end: m.index + raw.length, ...split(raw) });
  }
  return out.sort((a, b) => a.start - b.start);
}

/** Where files of a terminal tab live, in the order to try. */
export function sourcesOf(
  tab: Pick<TerminalTab, 'protocol' | 'sessionId' | 'hostId' | 'container'>,
): FsSource[] {
  if (tab.protocol === 'local') return [{ type: 'local' }];
  if (tab.protocol === 'ssh' || tab.protocol === 'mosh') {
    const out: FsSource[] = [];
    if (tab.sessionId) out.push({ type: 'session', sessionId: tab.sessionId });
    if (tab.hostId) out.push({ type: 'remote', hostId: tab.hostId });
    return out;
  }
  if (tab.protocol === 'container' && tab.container) {
    // The shell's own files first; the container directly while the session starts.
    const out: FsSource[] = [];
    if (tab.sessionId) out.push({ type: 'session', sessionId: tab.sessionId });
    out.push(containerSource(tab.container));
    return out;
  }
  return [];
}

interface Resolved {
  source: FsSource;
  entry: FileEntry;
}

const cache = new Map<string, { at: number; value: Promise<Resolved | null> }>();
const listings = new Map<string, { at: number; value: Promise<Listing | null> }>();
/**
 * How long a lookup holds. A shell with integration says when a command starts and ends, which
 * may change files, and the lookups of its terminal are forgotten then (see
 * [`forgetLookups`]); without, they expire after this.
 */
const TTL = 15_000;

/** Remembers `value` under `key` in `map` (the oldest goes past `max` entries). */
function remember<T>(
  map: Map<string, { at: number; value: T }>,
  key: string,
  value: T,
  max: number,
) {
  map.set(key, { at: Date.now(), value });
  if (map.size > max) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
}

/** Forgets what was looked up for terminal `tabId`: its files may have changed. */
export function forgetLookups(tabId: string): void {
  const prefix = `${tabId}\n`;
  for (const map of [cache, listings]) {
    for (const key of [...map.keys()]) if (key.startsWith(prefix)) map.delete(key);
  }
}

/**
 * The entries of `folder` (as written: relative to `cwd`, `~/…` or absolute; [`CWD`]: `cwd`
 * itself, the home directory if `null`) on the terminal's machine, to find names in its output
 * by (see [`Listing`]); `null` if it is not a folder or cannot be read.
 */
export function listingOf(
  tab: TerminalTab,
  cwd: string | null,
  folder: string = CWD,
): Promise<Listing | null> {
  const key = `${tab.id}\n${cwd ?? ''}\n${folder}`;
  const hit = listings.get(key);
  if (hit && Date.now() - hit.at < TTL) return hit.value;
  const value = (async () => {
    if (folder !== CWD) {
      // Found as a name in the output is (with its safeguards against network shares).
      const r = await resolveFile(tab, folder, cwd);
      if (r?.entry.kind !== 'dir') return null;
      try {
        const l = await commands.fsList(r.source, r.entry.path);
        return makeListing(r.source, l.path, l.entries);
      } catch {
        return null;
      }
    }
    for (const source of sourcesOf(tab)) {
      try {
        const l = await commands.fsList(source, cwd);
        return makeListing(source, l.path, l.entries);
      } catch {
        // No file channel on the session (or it is gone, or the folder cannot be read): try
        // the next way in.
      }
    }
    return null;
  })();
  remember(listings, key, value, 50);
  return value;
}

/**
 * The listing of the first of `folders` that can be read (see [`outputFolders`] and
 * [`listingOf`]).
 */
export async function firstListing(
  tab: TerminalTab,
  cwd: string | null,
  folders: readonly string[],
): Promise<Listing | null> {
  for (const folder of folders) {
    const l = await listingOf(tab, cwd, folder);
    if (l) return l;
  }
  return null;
}

/** Finds `path` (relative to `cwd`) on the terminal's machine; `null` if it does not exist. */
export function resolveFile(
  tab: TerminalTab,
  path: string,
  cwd: string | null,
): Promise<Resolved | null> {
  const key = `${tab.id}\n${cwd ?? ''}\n${path}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL) return hit.value;
  const value = (async () => {
    for (const source of sourcesOf(tab)) {
      try {
        const entry = await commands.fsResolve(source, cwd, path);
        if (entry) return { source, entry };
        return null;
      } catch {
        // No file channel on the session (or it is gone): try the next way in.
      }
    }
    return null;
  })();
  remember(cache, key, value, 500);
  return value;
}

/**
 * For terminal tab `tabId`, the listing of the first of `folders` that can be read, relative to
 * `cwd` (`null`: its working directory now), as [`firstListing`]; `null` if it is not a
 * terminal or none can be read.
 */
export function listingFor(
  tabId: string,
  cwd: string | null,
  folders: readonly string[] = [CWD],
): Promise<Listing | null> {
  const tab = tabOf(tabId);
  if (!tab) return Promise.resolve(null);
  return firstListing(tab, cwd ?? terminalRegistry.get(tabId)?.cwd() ?? tab.cwd ?? null, folders);
}

/**
 * Where the names in buffer row `row` of `term` are: the folder the command whose output it is
 * ran in, and the folders it may be listing (see [`outputFolders`]); `null` outside a command's
 * output.
 */
function outputPlace(
  term: Terminal,
  tracker: BlockTracker | null,
  row: number,
): { cwd: string | null; folders: readonly string[] } | null {
  const b = tracker?.at(row);
  const start = b?.output && !b.output.isDisposed ? b.output.line : null;
  if (!b || start === null || row < start) return null;
  if (b.end && !b.end.isDisposed && row > b.end.line) return null;
  // Its output up to the row, as lines (wrapped rows joined); headers far above are not read.
  const buf = term.buffer.active;
  const lines: string[] = [];
  for (let r = Math.max(start, row - 5000); r <= row; r++) {
    const line = buf.getLine(r);
    if (!line) continue;
    const text = line.translateToString(true);
    const last = lines.length - 1;
    if (line.isWrapped && last >= 0) lines[last] = `${lines[last] ?? ''}${text}`;
    else lines.push(text);
  }
  return { cwd: b.cwd, folders: outputFolders(b.command, lines).at(-1) ?? [CWD] };
}

/**
 * What `entry` of `listing` is to open: itself, or for a symbolic link what it points at
 * (`null` if that is gone).
 */
function resolveListed(
  tab: TerminalTab,
  listing: Listing,
  entry: FileEntry,
): Promise<Resolved | null> {
  if (entry.kind !== 'symlink') return Promise.resolve({ source: listing.source, entry });
  return resolveFile(tab, entry.path, null);
}

function tabOf(id: string): TerminalTab | null {
  const t = useApp.getState().tabs.find((x) => x.id === id);
  return t?.kind === 'terminal' ? t : null;
}

/**
 * Opens a resolved entry for terminal `near`: a file in an editor split beside it, a
 * folder in the project explorer beside it.
 */
function openResolved(r: Resolved, near: string, line?: number, column?: number): void {
  if (r.entry.kind === 'dir') {
    openFolder(r.source, r.entry.path, near);
    return;
  }
  openInEditor({
    source: r.source,
    path: r.entry.path,
    near,
    ...(line ? { line } : {}),
    ...(column ? { column } : {}),
  });
}

/** Opens `path` (as written in terminal `tabId`) in the editor; says so if it is not there. */
export async function openFromTerminal(
  tabId: string,
  path: string,
  cwd: string | null,
  line?: number,
  column?: number,
): Promise<boolean> {
  const tab = tabOf(tabId);
  if (!tab) return false;
  if (sourcesOf(tab).length === 0) {
    toast.info(i18n.t('editor.noFilesHere'));
    return false;
  }
  const r = await resolveFile(tab, path, cwd);
  if (!r) {
    toast.error(i18n.t('editor.fileNotFound', { path }));
    return false;
  }
  openResolved(r, tabId, line, column);
  return true;
}

/**
 * Adds a link provider to `term` (terminal tab `tabId`): file names that exist become links,
 * opened with Ctrl/⌘ + click (or a plain click, as set). Names are read against the entries of
 * a folder too (see [`Listing`]): with the commands `blocks` tracks, the folder a command's
 * output lists (`ls src`, see [`outputFolders`]), else the terminal's working directory.
 */
export function registerFileLinks(
  term: Terminal,
  tabId: string,
  blocks: () => BlockTracker | null = () => null,
): IDisposable {
  const provider = term.registerLinkProvider({
    provideLinks(y, callback) {
      const mode = currentEditorSettings().terminalLinks;
      const tab = tabOf(tabId);
      const line = term.buffer.active.getLine(y - 1);
      if (mode === 'off' || !tab || !line || sourcesOf(tab).length === 0) {
        callback(undefined);
        return;
      }
      // The line's text with the cell (column) of each character.
      let text = '';
      const cols: number[] = [];
      for (let x = 0; x < line.length; x++) {
        const cell = line.getCell(x);
        const chars = cell?.getChars() ?? '';
        if (cell?.getWidth() === 0) continue;
        const c = chars || ' ';
        // One entry per UTF-16 unit of the cell's text.
        cols.push(...Array.from({ length: c.length }, () => x + 1));
        text += c;
      }
      // Output is read where its command ran, against the folder it lists (`ls src`).
      const place = outputPlace(term, blocks(), y - 1);
      const cwd = place?.cwd ?? terminalRegistry.get(tabId)?.cwd() ?? tab.cwd ?? null;
      void (async () => {
        const listing = await firstListing(tab, cwd, place?.folders ?? [CWD]);
        const candidates = findCandidates(text, listing);
        const found = await Promise.all(
          candidates.map((c) =>
            c.entry && listing
              ? resolveListed(tab, listing, c.entry)
              : resolveFile(tab, c.path, c.base ?? cwd),
          ),
        );
        const links: ILink[] = [];
        candidates.forEach((c, i) => {
          const r = found[i];
          if (!r) return;
          const startX = cols[c.start] ?? c.start + 1;
          const endX = cols[c.end - 1] ?? c.end;
          links.push({
            range: { start: { x: startX, y }, end: { x: endX, y } },
            text: text.slice(c.start, c.end),
            decorations: { underline: true, pointerCursor: true },
            activate: (event) => {
              const wanted = currentEditorSettings().terminalLinks;
              if (wanted === 'modifier' && !(event.ctrlKey || event.metaKey)) return;
              openResolved(r, tabId, c.line, c.column);
            },
          });
        });
        callback(links.length > 0 ? links : undefined);
      })();
    },
  });
  // A command that starts or ends may add, remove or rename files: look again.
  const onMark = (data: string) => {
    if (/^[CD](?:;|$)/.test(data)) forgetLookups(tabId);
    return false;
  };
  const marks = [
    term.parser.registerOscHandler(633, onMark),
    term.parser.registerOscHandler(133, onMark),
  ];
  return {
    dispose() {
      provider.dispose();
      for (const m of marks) m.dispose();
    },
  };
}

/** What `tw` asked for (see the shell integration scripts). */
export interface OpenReport {
  cmd: 'open' | 'files' | 'diff' | 'folder' | 'wait' | 'log';
  cwd: string | null;
  paths: string[];
}

const COMMANDS = new Set(['open', 'files', 'diff', 'folder', 'wait', 'log']);

/**
 * Reads a `TermwireOpen` report: `<nonce>;<command>;<cwd>;<path>…`, each field escaped as in
 * other 633 reports (`\\`, `\x3b`). `null` unless it carries `nonce` (the session's shell
 * integration nonce), so other output cannot ask for files.
 */
export function parseOpenReport(raw: string, nonce: string | null): OpenReport | null {
  const [given, cmd, cwd, ...paths] = raw.split(';');
  if (!nonce || given !== nonce || !cmd || !COMMANDS.has(cmd)) return null;
  return {
    cmd: cmd as OpenReport['cmd'],
    cwd: cwd ? unescape633(cwd) : null,
    paths: paths
      .map(unescape633)
      .filter((p) => p.length > 0)
      .slice(0, 20),
  };
}

/** Opens `files` for `tw --wait` and deletes `marker` once they are closed again. */
async function openAndWait(
  tab: TerminalTab,
  cwd: string | null,
  marker: string,
  files: string[],
): Promise<void> {
  let source: FsSource | null = null;
  const opened: string[] = [];
  for (const raw of files) {
    const { path, line, column } = split(raw);
    const r = await resolveFile(tab, path, cwd);
    if (!r || r.entry.kind === 'dir') {
      toast.error(i18n.t('editor.fileNotFound', { path }));
      continue;
    }
    openResolved(r, tab.id, line, column);
    opened.push(r.entry.path);
    source = r.source;
  }
  if (source) {
    waitForClose(source, marker, opened);
    return;
  }
  // Nothing to wait for: let the shell go. The marker itself goes (by its own name, never a
  // link's target).
  const m = await resolveFile(tab, marker, null);
  if (m?.entry.kind === 'file') waitForClose(m.source, marker, []);
}

/** Handles a `TermwireOpen` report of terminal `tabId` (see [`parseOpenReport`]). */
export function handleOpenReport(tabId: string, raw: string, nonce: string | null): boolean {
  const req = parseOpenReport(raw, nonce);
  if (!req) return false;
  const tab = tabOf(tabId);
  if (!tab) return false;
  const cwd = req.cwd ?? terminalRegistry.get(tabId)?.cwd() ?? null;
  const { paths } = req;
  switch (req.cmd) {
    case 'open':
      for (const raw of paths) {
        const { path, line, column } = split(raw);
        void openFromTerminal(tabId, path, cwd, line, column);
      }
      return true;
    case 'folder': {
      void openFromTerminal(tabId, paths[0] ?? '.', cwd);
      return true;
    }
    case 'log':
      // `tw log FILE…`: the log view, following the file.
      for (const path of paths) {
        void resolveFile(tab, path, cwd).then((r) => {
          if (!r || r.entry.kind === 'dir') {
            toast.error(i18n.t('editor.fileNotFound', { path }));
            return;
          }
          openInEditor({ source: r.source, path: r.entry.path, viewer: 'log', near: tabId });
        });
      }
      return true;
    case 'wait': {
      // `tw --wait FILE…`: the first path is the marker the shell waits on.
      const [marker, ...files] = paths;
      if (marker && isMarker(marker)) void openAndWait(tab, cwd, marker, files);
      return true;
    }
    case 'files': {
      void resolveFile(tab, paths[0] ?? '.', cwd).then((r) => {
        if (!r) {
          toast.error(i18n.t('editor.fileNotFound', { path: paths[0] ?? '.' }));
          return;
        }
        const dir = r.entry.kind === 'dir' ? r.entry.path : parentPath(r.entry.path);
        // The explorer beside this terminal shows the folder (until the terminal changes
        // directory).
        const explorer = useExplorer.getState();
        explorer.pin({
          terminal: tab.id,
          cwd: terminalCwd(tab, undefined, () => terminalRegistry.get(tab.id)?.cwd() ?? null),
          source: r.source,
          path: dir,
        });
        explorer.setView('files');
        explorer.setOpen(true);
      });
      return true;
    }
    case 'diff': {
      const [a, b] = paths;
      if (!a || !b) return true;
      void Promise.all([resolveFile(tab, a, cwd), resolveFile(tab, b, cwd)]).then(([x, y]) => {
        if (!x || !y) {
          toast.error(i18n.t('editor.fileNotFound', { path: !x ? a : b }));
          return;
        }
        openDiff(
          { source: x.source, path: x.entry.path },
          { source: y.source, path: y.entry.path },
          tabId,
        );
      });
      return true;
    }
    default:
      return false;
  }
}
