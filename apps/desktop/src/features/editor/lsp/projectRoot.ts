// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Where a language server starts for a file: the folder of the project the file belongs to,
 * found from the files that mark one (`Cargo.toml`, `package.json`, a Gradle build…). The
 * server's searches over the project (Find Usages, Rename) cover that folder, so it is the
 * whole project: the workspace of a Cargo, Go, Gradle or JavaScript monorepo rather than the
 * package the file is in, as VS Code, Neovim's lspconfig and Helix pick it.
 */
import { isSameOrInside, joinPath, parentDir, samePath } from '../../sftp/paths';

/**
 * A file that marks a folder: by its name (`*.sln` for any name with that ending), and where
 * `test` is given, only when its text passes it (a `Cargo.toml` with a `[workspace]`).
 */
type Marker = string | { name: string; test: (text: string, dir: string, from: string) => boolean };

/** Files that mark the folder of a C, C++ or Objective-C project (clangd's and the builds'). */
const C_MARKERS = [
  '.clangd',
  'compile_commands.json',
  'compile_flags.txt',
  'CMakeLists.txt',
  'meson.build',
  'Makefile',
  'configure.ac',
];

/** Files that mark a project's folder, per language. */
const MARKERS: Record<string, string[]> = {
  rust: ['Cargo.toml'],
  typescript: ['tsconfig.json', 'jsconfig.json', 'package.json'],
  javascript: ['jsconfig.json', 'tsconfig.json', 'package.json'],
  python: [
    'pyproject.toml',
    'setup.py',
    'setup.cfg',
    'requirements.txt',
    'Pipfile',
    'pyrightconfig.json',
  ],
  go: ['go.mod'],
  c: C_MARKERS,
  cpp: C_MARKERS,
  'objective-c': C_MARKERS,
  java: ['pom.xml', 'build.gradle', 'build.gradle.kts'],
  kotlin: ['build.gradle.kts', 'build.gradle', 'pom.xml'],
  csharp: ['*.csproj'],
  php: ['composer.json'],
  ruby: ['Gemfile'],
  lua: ['.luarc.json', '.luarc.jsonc'],
  zig: ['build.zig'],
};

/** A Cargo manifest of a workspace that does not leave out the crate in folder `from`. */
const CARGO_WORKSPACE: Marker = {
  name: 'Cargo.toml',
  test: (text, dir, from) => {
    if (!/^\s*\[workspace(\.[^\]]*)?\]/m.test(text)) return false;
    // `exclude = ["tools/x", …]` in `[workspace]`: those crates are workspaces of their own.
    const after = text.split(/^\s*\[workspace\]\s*$/m)[1] ?? '';
    const section = after.split(/^\s*\[/m)[0] ?? '';
    const exclude = /^\s*exclude\s*=\s*\[([^\]]*)\]/m.exec(section)?.[1] ?? '';
    const left = [...exclude.matchAll(/["']([^"']+)["']/g)].map((m) => m[1] ?? '');
    return !left.some((rel) => rel && isSameOrInside(joinPath(dir, rel), from));
  },
};

/** A `package.json` that lists the packages of an npm or Yarn workspace. */
const NPM_WORKSPACE: Marker = {
  name: 'package.json',
  test: (text) => {
    try {
      return !!(JSON.parse(text) as { workspaces?: unknown }).workspaces;
    } catch {
      return false;
    }
  },
};

/** A `pyproject.toml` of a uv workspace. */
const UV_WORKSPACE: Marker = {
  name: 'pyproject.toml',
  test: (text) => /^\s*\[tool\.uv\.workspace\]/m.test(text),
};

/** Where a package manager installs: a JavaScript monorepo's top, or a single package. */
const JS_WORKSPACE: Marker[] = [
  'pnpm-workspace.yaml',
  'lerna.json',
  'package-lock.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'bun.lock',
  'bun.lockb',
  NPM_WORKSPACE,
];

/**
 * Files that mark the root of a build of several projects (a Cargo or Go workspace, a Gradle
 * build with its modules, a JavaScript monorepo or a single package's install, a .NET
 * solution), per language: the server starts there, above the project's own marker, so it
 * knows every project that can use the file's code. The closest one wins.
 */
const WORKSPACE_MARKERS: Record<string, Marker[]> = {
  rust: [CARGO_WORKSPACE],
  go: ['go.work'],
  java: ['settings.gradle', 'settings.gradle.kts'],
  kotlin: ['settings.gradle.kts', 'settings.gradle'],
  typescript: JS_WORKSPACE,
  javascript: JS_WORKSPACE,
  python: [UV_WORKSPACE],
  csharp: ['*.sln', '*.slnx'],
};

/**
 * Markers of modules that sit in their parent's folder (Maven modules, CMake and Make
 * subdirectories): of a chain of them in folders one above the other, the outermost wins.
 */
const NESTED_MARKERS = ['pom.xml', 'CMakeLists.txt', 'meson.build', 'Makefile'];

/** Folders of a version control checkout's top (a `.git` file in a submodule or worktree). */
const VCS_MARKERS = ['.git', '.hg', '.jj'];

/** Where the files are read. */
export interface ProjectFiles {
  /** The names in folder `dir` (none when it cannot be read). */
  list: (dir: string) => Promise<string[]>;
  /** The text of a small file (a manifest), or `null`. */
  read: (path: string) => Promise<string | null>;
}

export interface RootBounds {
  /** The editor tab's folder that holds the file, if any. */
  tab: string | null;
  /** The user's home folder: neither it nor anything above it is a project of a file in it. */
  home: string | null;
}

/**
 * The project folder of `path` for `languageId`.
 *
 * The folders above the file are looked at up to the top of its repository (`.git`), else up
 * to the editor tab's folder, never up to the home folder or the file system's root (a stray
 * `package-lock.json` there is no project). In them: the closest folder of a build or workspace
 * that holds the file (`WORKSPACE_MARKERS`), else the closest folder with a marker of the
 * language (of a chain of nested modules, the outermost), else the repository's top, the
 * editor tab's folder, or the file's folder.
 */
export async function findProjectRoot(
  path: string,
  languageId: string,
  bounds: RootBounds,
  files: ProjectFiles,
): Promise<string> {
  const start = parentDir(path) ?? path;
  const home = bounds.home && isSameOrInside(bounds.home, start) ? bounds.home : null;
  const tab = bounds.tab && isSameOrInside(bounds.tab, start) ? bounds.tab : null;

  // The folders from the file's up to its repository's top, its home or the file system's root.
  const walked: { dir: string; names: string[] }[] = [];
  let vcs = -1;
  for (let dir: string | null = start; dir; dir = parentDir(dir)) {
    if (home && samePath(dir, home)) break;
    if (!parentDir(dir)) break;
    const names = await files.list(dir);
    walked.push({ dir, names });
    if (VCS_MARKERS.some((m) => names.includes(m))) {
      vcs = walked.length - 1;
      break;
    }
  }
  // Outside a repository, the editor tab's folder is the project's furthest extent.
  let end = walked.length;
  if (vcs < 0 && tab) {
    const at = walked.findIndex((w) => samePath(w.dir, tab));
    if (at >= 0) end = at + 1;
  }
  const folders = walked.slice(0, end);

  const matches = async ({ dir, names }: (typeof folders)[number], marker: Marker) => {
    const name = typeof marker === 'string' ? marker : marker.name;
    const found = hasMarker(names, name);
    if (!found || typeof marker === 'string') return found;
    const text = await files.read(joinPath(dir, name));
    return text !== null && marker.test(text, dir, start);
  };

  for (const folder of folders) {
    for (const m of WORKSPACE_MARKERS[languageId] ?? [])
      if (await matches(folder, m)) return folder.dir;
  }

  const markers = MARKERS[languageId] ?? [];
  const nests = (names: string[]) =>
    NESTED_MARKERS.some((m) => markers.includes(m) && names.includes(m));
  const closest = folders.findIndex((f) => markers.some((m) => hasMarker(f.names, m)));
  const found = folders[closest];
  if (found) {
    let top = closest;
    if (nests(found.names))
      while (top + 1 < folders.length && nests(folders[top + 1]?.names ?? [])) top += 1;
    return folders[top]?.dir ?? found.dir;
  }

  return (vcs >= 0 ? walked[vcs]?.dir : null) ?? tab ?? start;
}

/** Whether `names` hold `marker` (`*.sln`: any name with that ending). */
function hasMarker(names: string[], marker: string): boolean {
  return marker.startsWith('*')
    ? names.some((n) => n.endsWith(marker.slice(1)))
    : names.includes(marker);
}
