// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Where a language server starts for a file: the folder of the project the file belongs to,
 * found from the files that mark one (`Cargo.toml`, `package.json`, a Gradle build…).
 */
import { parentDir } from '../../sftp/paths';

/** Files that mark a project's folder, per language. */
const MARKERS: Record<string, string[]> = {
  rust: ['Cargo.toml'],
  typescript: ['tsconfig.json', 'jsconfig.json', 'package.json'],
  javascript: ['jsconfig.json', 'tsconfig.json', 'package.json'],
  python: ['pyproject.toml', 'setup.py', 'setup.cfg', 'requirements.txt', 'Pipfile'],
  go: ['go.mod', 'go.work'],
  c: ['compile_commands.json', 'CMakeLists.txt', 'Makefile'],
  cpp: ['compile_commands.json', 'CMakeLists.txt', 'Makefile'],
  java: ['pom.xml', 'build.gradle', 'build.gradle.kts'],
  kotlin: ['build.gradle.kts', 'build.gradle', 'pom.xml'],
  csharp: ['*.sln', '*.csproj'],
  php: ['composer.json'],
  ruby: ['Gemfile'],
  lua: ['.luarc.json'],
};

/**
 * Files that mark the root of a build of several projects (a Gradle build with its modules),
 * per language: the server starts there, above the module's own marker. The JVM servers only
 * understand a module from its build's root.
 */
const WORKSPACE_MARKERS: Record<string, string[]> = {
  java: ['settings.gradle', 'settings.gradle.kts'],
  kotlin: ['settings.gradle.kts', 'settings.gradle'],
};

/** Markers of modules that sit in their parent's folder (Maven): the outermost one wins. */
const NESTED_MARKERS = ['pom.xml'];

/**
 * The project folder of `path` for `languageId`, from the names in each folder above it
 * (`list`), up to `limit` (an editor tab's folder) or else the repository's top: the folder of
 * the build it belongs to (`WORKSPACE_MARKERS`) if any, else the closest one with a marker of
 * the language (of a chain of nested modules, the outermost), else `limit` or its folder.
 */
export async function findProjectRoot(
  path: string,
  languageId: string,
  limit: string | null,
  list: (dir: string) => Promise<string[]>,
): Promise<string> {
  const markers = MARKERS[languageId] ?? [];
  const workspace = WORKSPACE_MARKERS[languageId] ?? [];
  const has = (names: string[], marker: string) =>
    marker.startsWith('*')
      ? names.some((n) => n.endsWith(marker.slice(1)))
      : names.includes(marker);
  const nests = (names: string[]) =>
    NESTED_MARKERS.some((m) => markers.includes(m) && names.includes(m));
  const walked: { dir: string; names: string[] }[] = [];
  let closest = -1;
  let dir = parentDir(path);
  while (dir && (markers.length > 0 || workspace.length > 0)) {
    const names = await list(dir);
    walked.push({ dir, names });
    if (workspace.some((m) => has(names, m))) return dir;
    if (closest < 0) {
      if (markers.some((m) => has(names, m))) {
        closest = walked.length - 1;
        // Nothing above can win: done.
        if (workspace.length === 0 && !nests(names)) return dir;
      }
    } else if (workspace.length === 0 && !nests(names)) break;
    if (limit && dir.length <= limit.length) break;
    if (!limit && names.includes('.git')) break;
    dir = parentDir(dir);
  }
  const found = walked[closest];
  if (!found) return limit ?? parentDir(path) ?? path;
  let top = closest;
  if (nests(found.names))
    while (top + 1 < walked.length && nests(walked[top + 1]?.names ?? [])) top += 1;
  return walked[top]?.dir ?? found.dir;
}
