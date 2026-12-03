// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Tasks of a folder, run in the editor's terminal panel: the scripts of `package.json` (with
 * the package manager its lock file names), `deno.json` and `composer.json`, the targets of a
 * `Makefile`, the recipes of a `justfile`, and the usual commands of Cargo, Go, Gradle, Maven,
 * CMake and Docker Compose projects. Found by reading the folder's files, on this device or on
 * a server; nothing in them runs until a task is picked.
 */
import { commands, type FsSource } from '@/lib/ipc';
import type { FileRef } from '@/stores/app';

import { joinPath } from '../sftp/paths';
import { autoSaveAll } from './documents';
import { quotePath, toTerminal, windowsShell } from './run';

export interface Task {
  /** What it runs, e.g. `pnpm run build`. */
  command: string;
  /** Its name, e.g. `build`. */
  name: string;
  /** Where it was found, e.g. `package.json`. */
  source: string;
  /** The script's own command, shown as a hint. */
  detail?: string;
}

/** Largest file read for tasks. */
const MAX_READ = 512 * 1024;
/** Most tasks of one file. */
const MAX_PER_FILE = 200;

/** The package manager of a Node project, from its lock file. */
export function nodeRunner(names: ReadonlySet<string>): string {
  if (names.has('pnpm-lock.yaml')) return 'pnpm run';
  if (names.has('yarn.lock')) return 'yarn run';
  if (names.has('bun.lockb') || names.has('bun.lock')) return 'bun run';
  return 'npm run';
}

function jsonObject(text: string): Record<string, unknown> | null {
  try {
    const v: unknown = JSON.parse(text);
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Names of `obj[key]` with string values (scripts, tasks). */
function stringEntries(obj: Record<string, unknown> | null, key: string): [string, string][] {
  const v = obj?.[key];
  if (!v || typeof v !== 'object' || Array.isArray(v)) return [];
  return Object.entries(v as Record<string, unknown>)
    .filter((e): e is [string, string] => typeof e[1] === 'string')
    .slice(0, MAX_PER_FILE);
}

/** A name that can be passed to a runner as it is (no quoting needed). */
const SAFE_NAME = /^[\w:.@/+-]+$/;

function quoteName(name: string): string {
  return SAFE_NAME.test(name) ? name : quotePath(name, false);
}

export function packageJsonTasks(text: string, runner: string): Task[] {
  return stringEntries(jsonObject(text), 'scripts').map(([name, script]) => ({
    command: `${runner} ${quoteName(name)}`,
    name,
    source: 'package.json',
    detail: script,
  }));
}

export function denoTasks(text: string, file: string): Task[] {
  // deno.jsonc may have comments: drop whole-line ones.
  const json = jsonObject(text.replace(/^\s*\/\/.*$/gm, ''));
  return stringEntries(json, 'tasks').map(([name, script]) => ({
    command: `deno task ${quoteName(name)}`,
    name,
    source: file,
    detail: script,
  }));
}

export function composerTasks(text: string): Task[] {
  const scripts = jsonObject(text)?.scripts;
  if (!scripts || typeof scripts !== 'object' || Array.isArray(scripts)) return [];
  return Object.keys(scripts)
    .slice(0, MAX_PER_FILE)
    .map((name) => ({ command: `composer run ${quoteName(name)}`, name, source: 'composer.json' }));
}

/** The targets of a Makefile (not special, pattern or variable ones), in file order. */
export function makeTargets(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^([A-Za-z0-9_][\w./-]*(?:\s+[A-Za-z0-9_][\w./-]*)*)\s*:(?![:=])/.exec(line);
    if (!m?.[1]) continue;
    for (const t of m[1].split(/\s+/)) if (!out.includes(t)) out.push(t);
    if (out.length >= MAX_PER_FILE) break;
  }
  return out;
}

/** The recipes of a justfile (not private ones: `_name` or `[private]`). */
export function justRecipes(text: string): string[] {
  const out: string[] = [];
  let hidden = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^\[.*\bprivate\b.*\]/.test(line)) {
      hidden = true;
      continue;
    }
    const m = /^@?([A-Za-z][\w-]*)(?:\s+[^:]*)?:(?!=)/.exec(line);
    if (m?.[1] && !hidden && !out.includes(m[1])) out.push(m[1]);
    if (!/^\s*(#|$)/.test(line)) hidden = false;
    if (out.length >= MAX_PER_FILE) break;
  }
  return out;
}

const fixed = (source: string, commands: string[]): Task[] =>
  commands.map((command) => ({ command, name: command, source }));

/** The tasks of the files of a folder (`read` gives a file's text, or `null`). */
export async function tasksOf(
  names: ReadonlySet<string>,
  read: (name: string) => Promise<string | null>,
): Promise<Task[]> {
  const tasks: Task[] = [];
  const text = async (name: string) => (names.has(name) ? read(name) : null);
  const pkg = await text('package.json');
  if (pkg) tasks.push(...packageJsonTasks(pkg, nodeRunner(names)));
  for (const f of ['deno.json', 'deno.jsonc']) {
    const d = await text(f);
    if (d) tasks.push(...denoTasks(d, f));
  }
  const composer = await text('composer.json');
  if (composer) tasks.push(...composerTasks(composer));
  for (const f of ['Makefile', 'makefile', 'GNUmakefile']) {
    const m = await text(f);
    if (m) {
      tasks.push(...makeTargets(m).map((t) => ({ command: `make ${t}`, name: t, source: f })));
      break;
    }
  }
  for (const f of ['justfile', 'Justfile', '.justfile']) {
    const j = await text(f);
    if (j) {
      tasks.push(...justRecipes(j).map((r) => ({ command: `just ${r}`, name: r, source: f })));
      break;
    }
  }
  if (names.has('Cargo.toml'))
    tasks.push(
      ...fixed('Cargo.toml', [
        'cargo build',
        'cargo run',
        'cargo test',
        'cargo check',
        'cargo clippy',
        'cargo fmt',
      ]),
    );
  if (names.has('go.mod'))
    tasks.push(...fixed('go.mod', ['go build ./...', 'go test ./...', 'go run .', 'go vet ./...']));
  const gradle = names.has('gradlew') ? './gradlew' : 'gradle';
  if (names.has('build.gradle') || names.has('build.gradle.kts'))
    tasks.push(...fixed('Gradle', [`${gradle} build`, `${gradle} test`, `${gradle} run`]));
  if (names.has('pom.xml')) tasks.push(...fixed('pom.xml', ['mvn package', 'mvn test']));
  if (names.has('CMakeLists.txt'))
    tasks.push(
      ...fixed('CMakeLists.txt', [
        'cmake -S . -B build',
        'cmake --build build',
        'ctest --test-dir build',
      ]),
    );
  const compose = ['compose.yaml', 'compose.yml', 'docker-compose.yml', 'docker-compose.yaml'].find(
    (f) => names.has(f),
  );
  if (compose)
    tasks.push(
      ...fixed(compose, [
        'docker compose up -d',
        'docker compose down',
        'docker compose ps',
        'docker compose logs -f',
        'docker compose build',
      ]),
    );
  return tasks;
}

/** The tasks of folder `dir`. */
export async function detectTasks(dir: FileRef): Promise<Task[]> {
  const listing = await commands.fsList(dir.source, dir.path);
  const names = new Set(listing.entries.filter((e) => e.kind !== 'dir').map((e) => e.name));
  return tasksOf(names, (name) => readSmall(dir.source, joinPath(dir.path, name)));
}

async function readSmall(source: FsSource, path: string): Promise<string | null> {
  const f = await commands.fsReadText(source, path, MAX_READ).catch(() => null);
  return f?.text ?? null;
}

/** The command typed into the terminal: `task` in folder `dir`. */
export function taskCommandLine(task: Task, dir: string, windows: boolean): string {
  const cd = windows ? 'Set-Location' : 'cd';
  return `${cd} ${quotePath(dir, windows)}${windows ? ';' : ' &&'} ${task.command}`;
}

/** The task run last, by editor tab (it is offered first the next time). */
const lastTasks = new Map<string, { dir: string; task: Task }>();

export function lastTask(tabId: string, dir: string): Task | null {
  const l = lastTasks.get(tabId);
  return l?.dir === dir ? l.task : null;
}

/**
 * Runs `task` of folder `dir` in the terminal beside editor pane `tabId`, once auto save has
 * saved the open files (it should build what you see).
 */
export function runTask(tabId: string, dir: FileRef, task: Task): void {
  lastTasks.set(tabId, { dir: dir.path, task });
  void autoSaveAll().then(() =>
    toTerminal(tabId, taskCommandLine(task, dir.path, windowsShell(dir.source))),
  );
}
