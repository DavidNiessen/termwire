// SPDX-License-Identifier: GPL-3.0-or-later
/** What an editor group without documents shows: ways to open something, and recent files. */
import { FilePlus, FileSearch, FolderOpen, History } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { Kbd } from '@/components/ui/controls';
import { formatShortcut, usePlatform } from '@/lib/platform';
import { useApp } from '@/stores/app';

import { primaryBinding, useKeymap, type ShortcutId } from '../palette/shortcuts';
import { EntryIcon } from '../files/fileIcons';
import { fileName } from './fileTypes';
import { newFile, openInEditor, setRoot } from './open';
import { pickFolder } from './pickers';
import { docKey, useEditor } from './store';

function Action({
  icon,
  label,
  shortcut,
  onClick,
}: {
  icon: ReactNode;
  label: string;
  shortcut?: string | null;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="text-muted hover:bg-text/[0.06] hover:text-text flex h-9 w-full items-center gap-3 rounded-[10px] px-3 text-[13.5px] font-semibold transition-colors [&>svg]:size-4 [&>svg]:shrink-0"
    >
      {icon}
      <span className="min-w-0 flex-1 truncate text-left">{label}</span>
      {shortcut ? <Kbd>{shortcut}</Kbd> : null}
    </button>
  );
}

export function EmptyGroup({ tabId }: { tabId: string }) {
  const { t } = useTranslation();
  const platform = usePlatform();
  const keymap = useKeymap((s) => s.keymap);
  const recent = useEditor((s) => s.recent);
  const tab = useApp((s) => s.tabs.find((x) => x.id === tabId));
  const root = tab?.kind === 'editor' ? tab.root : null;
  const fmt = (id: ShortcutId) => {
    const k = primaryBinding(keymap, id);
    return k ? formatShortcut(platform, k) : null;
  };
  const source = root?.source ?? { type: 'local' as const };
  return (
    <div className="flex h-full min-h-0 items-center justify-center overflow-y-auto p-6">
      <div className="w-full max-w-sm">
        <h2 className="font-display mb-1 text-[22px] leading-tight">{t('editor.welcome')}</h2>
        <p className="text-muted mb-4 text-[13px]">{t('editor.welcomeHint')}</p>
        <div className="grid gap-0.5">
          <Action
            icon={<FileSearch />}
            label={t('editor.quickOpen')}
            shortcut={fmt('quickOpen')}
            onClick={() => useEditor.setState({ quickOpen: { tabId, mode: 'files' } })}
          />
          <Action
            icon={<FilePlus />}
            label={t('editor.newFile')}
            shortcut={fmt('newFile')}
            onClick={() => newFile()}
          />
          <Action
            icon={<FolderOpen />}
            label={t('editor.openFolder')}
            onClick={() => {
              void pickFolder(source, root?.path).then((p) => {
                if (p) setRoot(tabId, { source, path: p });
              });
            }}
          />
        </div>
        {recent.length > 0 ? (
          <>
            <div className="text-subtle mt-5 mb-1 flex items-center gap-1.5 px-3 text-[11px] font-extrabold tracking-[0.1em] uppercase">
              <History className="size-3.5" />
              {t('editor.recent')}
            </div>
            <div className="grid gap-0.5">
              {recent.slice(0, 8).map((r) => (
                <button
                  key={docKey(r)}
                  type="button"
                  title={r.path}
                  onClick={() => openInEditor({ ...r, tabId })}
                  className="hover:bg-text/[0.06] flex h-8 w-full items-center gap-2.5 rounded-[10px] px-3 text-left text-[13px] transition-colors"
                >
                  <EntryIcon name={r.path} kind="file" />
                  <span className="min-w-0 truncate font-semibold">{fileName(r.path)}</span>
                  <span className="text-subtle min-w-0 flex-1 truncate text-[11.5px]">
                    {r.path}
                  </span>
                </button>
              ))}
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
}
