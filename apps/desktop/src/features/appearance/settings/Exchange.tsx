// SPDX-License-Identifier: GPL-3.0-or-later
/** Importing and exporting themes in Appearance (see appearance/exchange.ts). */
import { ClipboardCopy, ClipboardPaste, Download, Upload } from 'lucide-react';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { writeText } from '@tauri-apps/plugin-clipboard-manager';
import { isTauri } from '@tauri-apps/api/core';

import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/input';
import { Dialog, type MenuItemDef } from '@/components/ui/overlay';
import i18n from '@/lib/i18n';
import { commands, errorMessage, hasNativeDialogs } from '@/lib/ipc';

import { loadAsset, storeAsset } from '../assets';
import { readThemeFile, themeFile, themeFileName } from '../exchange';
import type { ThemeDef } from '../model';
import { useAppearance } from '../store';
import { applyTheme } from './ThemesTab';

function copyText(text: string): Promise<void> {
  return isTauri() ? writeText(text) : navigator.clipboard.writeText(text);
}

/** Adds the theme in `text` (with its fonts and images) and makes it active. */
export async function importThemeText(text: string): Promise<ThemeDef> {
  const { theme, assets } = readThemeFile(text, useAppearance.getState().library);
  for (const record of assets) useAppearance.getState().addAsset(await storeAsset(record));
  useAppearance.getState().saveTheme(theme);
  applyTheme(theme);
  return theme;
}

/** Saves `theme` as a file (the system's save dialog), else copies it. */
export async function exportTheme(theme: ThemeDef) {
  const t = i18n.t.bind(i18n);
  const text = await themeFile(theme, loadAsset);
  if (hasNativeDialogs()) {
    const { save } = await import('@tauri-apps/plugin-dialog');
    const path = await save({
      title: t('appearance.exportTitle'),
      defaultPath: themeFileName(theme),
      filters: [{ name: t('appearance.themeFile'), extensions: ['json'] }],
    });
    if (!path) return;
    await commands.fsWriteText({
      source: { type: 'local' },
      path,
      text,
      encoding: 'utf8',
      mode: { type: 'overwrite' },
    });
    toast.success(t('appearance.exported', { name: theme.name }));
    return;
  }
  // No file dialog (browser, mobile without one): a download, or the clipboard.
  try {
    const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = themeFileName(theme);
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    toast.success(t('appearance.exported', { name: theme.name }));
  } catch {
    await copyText(text);
    toast.success(t('appearance.copied', { name: theme.name }));
  }
}

/** Export entries for a theme's menu. */
export function useExportActions(): (theme: ThemeDef) => MenuItemDef[] {
  const { t } = useTranslation();
  const fail = (e: unknown) => toast.error(errorMessage(e));
  return (theme) => [
    {
      label: t('appearance.export'),
      icon: <Download />,
      onSelect: () => void exportTheme(theme).catch(fail),
    },
    {
      label: t('appearance.copyJson'),
      icon: <ClipboardCopy />,
      onSelect: () =>
        void themeFile(theme, loadAsset)
          .then(copyText)
          .then(() => toast.success(t('appearance.copied', { name: theme.name })))
          .catch(fail),
    },
  ];
}

/** Import from a file or pasted JSON. */
export function ImportButtons() {
  const { t } = useTranslation();
  const input = useRef<HTMLInputElement>(null);
  const [pasting, setPasting] = useState(false);
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const run = async (json: string) => {
    const theme = await importThemeText(json);
    toast.success(t('appearance.imported', { name: theme.name }));
  };
  return (
    <>
      <Button size="sm" variant="ghost" onClick={() => input.current?.click()}>
        <Upload />
        {t('appearance.import')}
      </Button>
      <Button
        size="sm"
        variant="ghost"
        onClick={() => {
          setText('');
          setError(null);
          setPasting(true);
        }}
      >
        <ClipboardPaste />
        {t('appearance.paste')}
      </Button>
      <input
        ref={input}
        type="file"
        hidden
        aria-label={t('appearance.import')}
        accept=".json,application/json"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (!file) return;
          void file
            .text()
            .then(run)
            .catch((err: unknown) => toast.error(errorMessage(err)));
        }}
      />
      <Dialog
        open={pasting}
        onOpenChange={setPasting}
        title={t('appearance.pasteTitle')}
        description={t('appearance.pasteHint')}
        footer={
          <>
            <Button variant="ghost" onClick={() => setPasting(false)}>
              {t('common.cancel')}
            </Button>
            <Button
              variant="primary"
              disabled={!text.trim()}
              onClick={() =>
                void run(text)
                  .then(() => setPasting(false))
                  .catch((err: unknown) => setError(errorMessage(err)))
              }
            >
              {t('appearance.import')}
            </Button>
          </>
        }
      >
        <Textarea
          aria-label={t('appearance.pasteTitle')}
          className="h-48 font-mono text-[12px]"
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setError(null);
          }}
        />
        {error ? <p className="text-danger mt-2 text-[13px]">{error}</p> : null}
      </Dialog>
    </>
  );
}
