// SPDX-License-Identifier: GPL-3.0-or-later
/** Icons for files and folders, by kind and type (shared by the Files tab and the editor). */
import {
  File,
  FileArchive,
  FileBraces,
  FileCode,
  FileCog,
  FileDatabase,
  FileDiff,
  FileImage,
  FileKey,
  FileLock,
  FileMusic,
  FileSpreadsheet,
  FileSymlink,
  FileTerminal,
  FileText,
  FileType,
  FileVideoCamera,
  Folder,
  FolderGit,
  FolderOpen,
  NotebookText,
} from 'lucide-react';
import type { ComponentType } from 'react';

import { cn } from '@/lib/cn';

import { extensionOf, fileName, languageFor, viewerFor } from '../editor/fileTypes';

type Icon = ComponentType<{ className?: string }>;

const CODE_LANGS = new Set([
  'typescript',
  'javascript',
  'python',
  'rust',
  'go',
  'java',
  'kotlin',
  'scala',
  'swift',
  'c',
  'cpp',
  'objective-c',
  'csharp',
  'fsharp',
  'vb',
  'php',
  'ruby',
  'perl',
  'lua',
  'r',
  'julia',
  'dart',
  'elixir',
  'clojure',
  'scheme',
  'html',
  'css',
  'scss',
  'less',
  'graphql',
  'sql',
  'proto',
  'hcl',
  'sol',
  'systemverilog',
  'verilog',
  'wgsl',
  'mdx',
  'xml',
  'pug',
  'handlebars',
  'twig',
  'liquid',
  'razor',
  'coffeescript',
  'pascal',
  'tcl',
  'apex',
  'abap',
  'bicep',
]);

const ARCHIVES = [
  'zip',
  'gz',
  'tgz',
  'bz2',
  'xz',
  'zst',
  '7z',
  'rar',
  'tar',
  'jar',
  'war',
  'deb',
  'rpm',
  'apk',
  'dmg',
  'iso',
];
const KEYS = ['pem', 'key', 'crt', 'cer', 'der', 'p12', 'pfx', 'pub', 'gpg', 'asc', 'kdbx'];
const DATABASES = ['sqlite', 'sqlite3', 'db', 'mdb', 'parquet'];
const FONTS = ['ttf', 'otf', 'woff', 'woff2', 'eot'];

/** Icon and colour (a design-token text colour) for a file name. */
export function fileIconFor(name: string): { icon: Icon; tone: string } {
  const base = fileName(name).toLowerCase();
  const ext = extensionOf(base);
  if (
    base.startsWith('id_') ||
    KEYS.includes(ext) ||
    base === 'authorized_keys' ||
    base === 'known_hosts'
  )
    return { icon: FileKey, tone: 'text-warning' };
  if (base.endsWith('.lock') || base === 'package-lock.json')
    return { icon: FileLock, tone: 'text-subtle' };
  if (ARCHIVES.includes(ext)) return { icon: FileArchive, tone: 'text-warning' };
  if (DATABASES.includes(ext)) return { icon: FileDatabase, tone: 'text-info' };
  if (FONTS.includes(ext)) return { icon: FileType, tone: 'text-muted' };
  const viewer = viewerFor(base);
  if (viewer === 'image') return { icon: FileImage, tone: 'text-success' };
  if (viewer === 'video') return { icon: FileVideoCamera, tone: 'text-danger' };
  if (viewer === 'audio') return { icon: FileMusic, tone: 'text-danger' };
  if (viewer === 'pdf') return { icon: FileText, tone: 'text-danger' };
  if (viewer === 'table') return { icon: FileSpreadsheet, tone: 'text-success' };
  if (viewer === 'markdown') return { icon: FileText, tone: 'text-info' };
  if (viewer === 'notebook') return { icon: NotebookText, tone: 'text-warning' };
  const lang = languageFor(base);
  if (lang === 'json' || lang === 'yaml' || lang === 'toml')
    return { icon: FileBraces, tone: 'text-warning' };
  if (
    lang === 'shell' ||
    lang === 'powershell' ||
    lang === 'bat' ||
    lang === 'makefile' ||
    lang === 'dockerfile'
  )
    return { icon: FileTerminal, tone: 'text-success' };
  if (lang === 'ini' || lang === 'dotenv' || lang === 'nginx' || lang === 'ignore')
    return { icon: FileCog, tone: 'text-muted' };
  if (lang === 'diff') return { icon: FileDiff, tone: 'text-info' };
  if (CODE_LANGS.has(lang)) return { icon: FileCode, tone: 'text-accent-text' };
  if (lang === 'log' || lang === 'plaintext') return { icon: FileText, tone: 'text-muted' };
  return { icon: File, tone: 'text-muted' };
}

/** The icon of a file or folder entry. */
export function EntryIcon({
  name,
  kind,
  open = false,
  className,
}: {
  name: string;
  kind: 'file' | 'dir' | 'symlink' | 'other';
  open?: boolean;
  className?: string;
}) {
  if (kind === 'dir') {
    const I = name === '.git' ? FolderGit : open ? FolderOpen : Folder;
    return <I className={cn('text-info size-4 shrink-0 fill-current/20', className)} />;
  }
  if (kind === 'symlink')
    return <FileSymlink className={cn('text-muted size-4 shrink-0', className)} />;
  const { icon: I, tone } = fileIconFor(name);
  return <I className={cn('size-4 shrink-0', tone, className)} />;
}
