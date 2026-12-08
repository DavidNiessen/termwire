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
  // A drive: /C:/… → c:\… (the drive letter lower case, as `fsPath` gives it).
  const drive = /^\/([A-Za-z]):(\/|$)/.exec(path);
  if (drive?.[1]) {
    const rest = path.slice(3).replace(/\//g, '\\');
    return `${drive[1].toLowerCase()}:${rest || '\\'}`;
  }
  return path;
}
