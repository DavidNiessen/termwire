// SPDX-License-Identifier: GPL-3.0-or-later
/** Appearance → Fonts: the theme's fonts, and font files imported into the vault. */
import { Trash2, Upload } from 'lucide-react';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Card, Row } from '@/components/ui/misc';
import { errorMessage } from '@/lib/ipc';

import { FONT_TYPES } from '../assets';
import { assetFontFamily, fontFamily } from '../derive';
import { useThemeEditor } from '../edit';
import { deleteFont, importFont, useFontRef } from '../fonts';
import { ASSET_PREFIX, type ThemeFonts } from '../model';
import { useAppearance, type AssetMeta } from '../store';
import { FontPicker } from './controls';

const SAMPLE = 'The quick brown fox jumps over the lazy dog 0123456789';

function ImportedFont({ font }: { font: AssetMeta }) {
  const { t } = useTranslation();
  useFontRef(`${ASSET_PREFIX}${font.id}`);
  return (
    <div className="border-border flex items-center gap-3 border-t py-2.5 first:border-t-0">
      <div className="min-w-0 flex-1">
        <div className="text-[13px] font-medium">{font.name}</div>
        <div
          className="text-muted truncate text-[15px]"
          style={{ fontFamily: `"${assetFontFamily(font.id)}", system-ui` }}
        >
          {SAMPLE}
        </div>
      </div>
      <span className="text-subtle text-xs tabular-nums">{Math.ceil(font.size / 1024)} KB</span>
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label={t('appearance.deleteFont', { name: font.name })}
        onClick={() =>
          void deleteFont(font.id)
            .then(() => toast(t('appearance.fontDeleted', { name: font.name })))
            .catch((e: unknown) => toast.error(errorMessage(e)))
        }
      >
        <Trash2 />
      </Button>
    </div>
  );
}

export function FontsTab() {
  const { t } = useTranslation();
  const { theme, change } = useThemeEditor();
  const assets = useAppearance((s) => s.library.assets);
  const fonts = assets.filter((a) => a.kind === 'font');
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const set = (key: keyof ThemeFonts) => (ref: string | null) => {
    if (ref) change((th) => ({ ...th, fonts: { ...th.fonts, [key]: ref } }));
  };
  const row = (key: keyof ThemeFonts, sample: string) => (
    <Row label={t(`appearance.font.${key}`)} description={t(`appearance.font.${key}Hint`)}>
      <span className="flex flex-col items-end gap-1">
        <FontPicker
          kind={key}
          label={t(`appearance.font.${key}`)}
          value={theme.fonts[key]}
          onChange={set(key)}
        />
        <span
          className="text-muted max-w-56 truncate text-[13px]"
          style={{ fontFamily: fontFamily(theme.fonts[key], key) }}
        >
          {sample}
        </span>
      </span>
    </Row>
  );
  return (
    <>
      <Card title={t('appearance.themeFonts')}>
        {row('ui', 'Hosts · Keychain · Snippets')}
        {row('display', 'TERMWIRE')}
        {row('mono', 'ssh deploy@bastion -p 22')}
      </Card>
      <Card
        title={t('appearance.importedFonts')}
        actions={
          <Button size="sm" loading={busy} onClick={() => input.current?.click()}>
            <Upload />
            {t('appearance.importFont')}
          </Button>
        }
      >
        <input
          ref={input}
          type="file"
          hidden
          multiple
          accept={Object.keys(FONT_TYPES)
            .map((ext) => `.${ext}`)
            .join(',')}
          onChange={(e) => {
            const files = [...(e.target.files ?? [])];
            e.target.value = '';
            if (!files.length) return;
            setBusy(true);
            void (async () => {
              for (const file of files) {
                try {
                  const meta = await importFont(file);
                  toast.success(t('appearance.fontImported', { name: meta.name }));
                } catch (err) {
                  toast.error(errorMessage(err));
                }
              }
              setBusy(false);
            })();
          }}
        />
        <p className="text-muted mb-2 text-xs">{t('appearance.importedFontsHint')}</p>
        {fonts.length ? (
          fonts.map((font) => <ImportedFont key={font.id} font={font} />)
        ) : (
          <p className="text-subtle py-4 text-center text-[13px]">{t('appearance.noFonts')}</p>
        )}
      </Card>
    </>
  );
}
