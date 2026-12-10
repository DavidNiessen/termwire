// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Files inside libraries that language servers serve themselves (`workspace/textDocumentContent`):
 * a source in a sources archive (`jar:///…/lib-sources.jar!/a/B.kt`) or a class the server
 * decompiled (`jrt:///…!/java.base/java/lang/String.class`).
 */

/** The file name of library file `path` (the part after the last `/` or `!`). */
export function libraryFileName(path: string): string {
  const last = path.split(/[!/]/).pop() ?? '';
  try {
    return decodeURIComponent(last) || path;
  } catch {
    return last || path;
  }
}

/**
 * The language of a decompiled class with `text`: Java when it reads like Java (statements end
 * with `;`, which Kotlin's decompiled stubs do not have), else `fallback` (the language of the
 * server that decompiled it).
 */
export function decompiledLanguage(text: string, fallback: string): string {
  let statements = 0;
  for (const line of text.split('\n')) {
    if (/^\s*(\/\/|\*|\/\*)/.test(line)) continue;
    if (/;\s*$/.test(line) && ++statements >= 3) return 'java';
  }
  return fallback;
}

/** Whether library file `name` is a compiled class (its text is decompiled). */
export function isClassFile(name: string): boolean {
  return /\.class$/i.test(name);
}
