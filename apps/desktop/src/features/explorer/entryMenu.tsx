// SPDX-License-Identifier: GPL-3.0-or-later
/** The context menu of an entry in the project explorer's file tree. */
import {
  CloudDownload,
  Copy,
  Download,
  FileDiff,
  FilePlus,
  FileText,
  FolderInput,
  FolderOpen,
  FolderPlus,
  GitCompare,
  Link,
  Pencil,
  SquareTerminal,
  Trash2,
} from 'lucide-react';

import type { MenuItemDef } from '@/components/ui/overlay';
import i18n from '@/lib/i18n';
import type { FileEntry, FsSource } from '@/lib/ipc';
import type { FileRef } from '@/stores/app';

import { openDiff } from '../editor/diff';
import { hasSource, viewerFor } from '../editor/fileTypes';
import { comparableWithHead, compareWithHead } from '../editor/git/actions';
import { openClone } from '../editor/git/clone';
import { fileStatus, repoFor } from '../editor/git/status';
import { cachedGitHubOf, openPathOnGitHub } from '../editor/github/github';
import { GitHubMark } from '../editor/github/GitHubMark';
import { openInEditor } from '../editor/open';
import {
  copyText,
  createFile,
  createFolder,
  deleteEntries,
  download,
  openTerminalAt,
  openWithSystem,
  renameEntry,
  revealInFileExplorer,
} from '../files/actions';
import { parentDir } from '../sftp/paths';

export interface EntryMenuOptions {
  /** The pane files open beside (the terminal the explorer follows). */
  near?: string | undefined;
  /** Shows a folder on its own in the explorer. */
  showFolder?: (path: string) => void;
  /** A file picked for "Compare with selected". */
  compareWith?: FileRef | null;
  setCompareWith?: (r: FileRef | null) => void;
}

export function entryMenu(
  source: FsSource,
  e: FileEntry,
  opts: EntryMenuOptions = {},
): MenuItemDef[] {
  const t = (k: string) => i18n.t(k);
  const dir = e.kind === 'dir' ? e.path : (parentDir(e.path) ?? e.path);
  const ref: FileRef = { source, path: e.path };
  const viewer = viewerFor(e.name);
  const near = opts.near ? { near: opts.near } : {};
  const repo = repoFor(source, e.path);
  // On GitHub: in a repository whose remote is there, and not untracked (GitHub lacks it).
  const onGitHub =
    repo !== null &&
    cachedGitHubOf(repo) !== null &&
    fileStatus(repo, e.path)?.unstaged !== 'untracked';
  return [
    ...(e.kind === 'dir'
      ? opts.showFolder
        ? [
            {
              label: t('explorer.showFolder'),
              icon: <FolderOpen />,
              onSelect: () => opts.showFolder?.(e.path),
            },
          ]
        : []
      : [
          {
            label: t('editor.open'),
            icon: <FileText />,
            onSelect: () => void openInEditor({ ...ref, ...near }),
          },
          ...(viewer !== 'text' && hasSource(e.name, viewer)
            ? [
                {
                  label: t('editor.openAsText'),
                  onSelect: () => void openInEditor({ ...ref, viewer: 'text' as const, ...near }),
                },
              ]
            : []),
          {
            label: t('files.openWithSystem'),
            icon: <FolderInput />,
            onSelect: () => openWithSystem(ref),
          },
          ...(opts.setCompareWith
            ? opts.compareWith && opts.compareWith.path !== e.path
              ? [
                  {
                    label: t('editor.compareWithSelected'),
                    icon: <GitCompare />,
                    onSelect: () => {
                      if (opts.compareWith) openDiff(opts.compareWith, ref, opts.near);
                      opts.setCompareWith?.(null);
                    },
                  },
                ]
              : [
                  {
                    label: t('editor.selectForCompare'),
                    icon: <GitCompare />,
                    onSelect: () => opts.setCompareWith?.(ref),
                  },
                ]
            : []),
          ...(comparableWithHead(fileStatus(repo, e.path))
            ? [
                {
                  label: t('git.compareWithHead'),
                  icon: <FileDiff />,
                  onSelect: () => void compareWithHead(ref, opts.near),
                },
              ]
            : []),
        ]),
    { separator: true },
    {
      label: t('files.newFile'),
      icon: <FilePlus />,
      onSelect: () =>
        void createFile(source, dir).then((p) => {
          if (p) openInEditor({ source, path: p, ...near });
        }),
    },
    {
      label: t('sftp.newFolder'),
      icon: <FolderPlus />,
      onSelect: () => void createFolder(source, dir),
    },
    {
      label: t('git.clone.here'),
      icon: <CloudDownload />,
      onSelect: () => openClone({ source, parent: dir, near: opts.near }),
    },
    {
      label: t('sftp.rename'),
      icon: <Pencil />,
      onSelect: () => void renameEntry(source, e),
    },
    { separator: true },
    { label: t('files.copyPath'), icon: <Copy />, onSelect: () => void copyText(e.path) },
    ...(onGitHub
      ? [
          {
            label: t('github.openOnGitHub'),
            icon: <GitHubMark />,
            onSelect: () => void openPathOnGitHub(ref, { dir: e.kind === 'dir' }),
          },
          {
            label: t('github.copyLink'),
            icon: <Link />,
            onSelect: () => void openPathOnGitHub(ref, { dir: e.kind === 'dir', copy: true }),
          },
        ]
      : []),
    {
      label: t('files.openTerminalHere'),
      icon: <SquareTerminal />,
      onSelect: () => openTerminalAt(source, dir),
    },
    {
      label: t('files.revealInExplorer'),
      icon: <FolderOpen />,
      onSelect: () => revealInFileExplorer(source, dir),
    },
    ...(source.type !== 'local'
      ? [
          {
            label: t('sftp.download'),
            icon: <Download />,
            onSelect: () => void download(source, [e]),
          },
        ]
      : []),
    { separator: true },
    {
      label: t('common.delete'),
      icon: <Trash2 />,
      danger: true,
      onSelect: () => void deleteEntries(source, [e]),
    },
  ];
}
