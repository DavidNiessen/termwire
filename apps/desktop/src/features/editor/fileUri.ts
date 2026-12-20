// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The local path of a `file:` URI. Monaco's `Uri.fsPath` answers by the system the web view's
 * user agent names, which need not be the one the app runs on (a web view or browser can name
 * another); this reads it from the URI alone, as `Uri.file` made it: a drive letter or a host
 * (`\\server\share`) only come from Windows paths, anything else is a POSIX path.
 */

/** The parts of a URI this needs (Monaco's `Uri` has them). */
interface FileUri {
  authority: string;
  path: string;
}

export function localPathOf(uri: FileUri): string {
  const { authority, path } = uri;
  // A UNC path: \\server\share\…
  if (authority) return `\\\\${authority}${path.replace(/\//g, '\\')}`;
  // A drive: /c:/… → C:\… (the drive letter upper case, as Windows and the file explorer
  // write it: language servers send it lower case).
  const drive = /^\/([A-Za-z]):(\/|$)/.exec(path);
  if (drive?.[1]) {
    const rest = path.slice(3).replace(/\//g, '\\');
    return `${drive[1].toUpperCase()}:${rest || '\\'}`;
  }
  return path;
}

/**
 * How local path `path` is compared with others (the documents' keys): a Windows path (with a
 * drive or a UNC host) names the same file whatever the case of its letters and whichever
 * slashes separate its parts (`c:/proj/A.ts` is `C:\proj\a.ts`); a POSIX path as it is.
 */
export function localPathKey(path: string): string {
  if (!/^(?:[A-Za-z]:(?:[\\/]|$)|\\\\)/.test(path)) return path;
  return path.replace(/\//g, '\\').toLowerCase();
}
