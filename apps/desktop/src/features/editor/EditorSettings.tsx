// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Settings → Editor: how the editor shows and edits files, and how files open. How it looks
 * (colours, font, cursor) is in Appearance → Editor (EditorLookCard).
 */
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { Segmented, Select, Switch } from '@/components/ui/controls';
import { NumberInput } from '@/components/ui/input';
import { Card, Row } from '@/components/ui/misc';

import { AppearanceLink } from '../appearance/settings/AppearanceLink';
import { FontPicker } from '../appearance/settings/controls';
import {
  MINIMAP_MAX_COLUMNS,
  MINIMAP_MIN_COLUMNS,
  useEditorSettings,
  type EditorSettings as Settings,
} from './settings';
import { forgetViewModes } from './viewModes';

/** Rows for the editor settings: switches, choices and numbers. */
function useControls() {
  const { t } = useTranslation();
  const { settings, update } = useEditorSettings();
  const toggle = (key: keyof Settings, label: string, description?: string) => (
    <Row label={label} description={description}>
      <Switch
        label={label}
        checked={Boolean(settings[key])}
        onCheckedChange={(v) => update({ [key]: v })}
      />
    </Row>
  );
  const select = (
    key: keyof Settings,
    label: string,
    options: { value: string; label: string }[],
    description?: string,
  ) => (
    <Row label={label} description={description}>
      <Select
        aria-label={label}
        value={String(settings[key])}
        onChange={(e) => {
          update({
            [key]: typeof settings[key] === 'number' ? Number(e.target.value) : e.target.value,
          });
          // A default picked here applies to every Markdown file, not only to new types.
          if (key === 'markdownMode') void forgetViewModes('markdown');
        }}
        className="w-48"
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </Select>
    </Row>
  );
  const number = (
    key: 'fontSize' | 'lineHeight' | 'tabSize' | 'autoSaveDelay' | 'largeFileMb' | 'minimapWidth',
    label: string,
    min: number,
    max: number,
    description?: string,
  ) => (
    <Row label={label} description={description}>
      <NumberInput
        aria-label={label}
        className="w-24"
        min={min}
        max={max}
        value={settings[key]}
        onValue={(v) => update({ [key]: v })}
      />
    </Row>
  );
  return { t, settings, update, toggle, select, number };
}

export function EditorSettingsCards({ extra }: { extra?: ReactNode }) {
  const { t, toggle, select, number, settings } = useControls();
  return (
    <>
      <Card title={t('settings.editor.display')}>
        <AppearanceLink tab="editor" />
        {select('lineNumbers', t('settings.editor.lineNumbers'), [
          { value: 'on', label: t('settings.editor.on') },
          { value: 'relative', label: t('settings.editor.relative') },
          { value: 'off', label: t('settings.editor.off') },
        ])}
        {select('wordWrap', t('settings.editor.wordWrap'), [
          { value: 'off', label: t('settings.editor.off') },
          { value: 'on', label: t('settings.editor.wrapWindow') },
          { value: 'bounded', label: t('settings.editor.wrapBounded') },
        ])}
        {select('renderWhitespace', t('settings.editor.whitespace'), [
          { value: 'none', label: t('settings.editor.none') },
          { value: 'boundary', label: t('settings.editor.wsBoundary') },
          { value: 'selection', label: t('settings.editor.wsSelection') },
          { value: 'trailing', label: t('settings.editor.wsTrailing') },
          { value: 'all', label: t('settings.editor.all') },
        ])}
        {toggle('minimap', t('settings.editor.minimap'))}
        {settings.minimap
          ? number(
              'minimapWidth',
              t('settings.editor.minimapWidth'),
              MINIMAP_MIN_COLUMNS,
              MINIMAP_MAX_COLUMNS,
              t('settings.editor.minimapWidthHint'),
            )
          : null}
        {settings.minimap
          ? select('minimapScale', t('settings.editor.minimapScale'), [
              { value: '1', label: '1×' },
              { value: '2', label: '2×' },
              { value: '3', label: '3×' },
            ])
          : null}
        {toggle('guides', t('settings.editor.guides'))}
        {toggle(
          'stickyScroll',
          t('settings.editor.stickyScroll'),
          t('settings.editor.stickyScrollHint'),
        )}
        {toggle(
          'inlineBlame',
          t('settings.editor.inlineBlame'),
          t('settings.editor.inlineBlameHint'),
        )}
        {toggle('autoFetch', t('settings.editor.autoFetch'), t('settings.editor.autoFetchHint'))}
        {toggle('smoothScrolling', t('settings.editor.smoothScrolling'))}
      </Card>
      <Card title={t('settings.editor.editing')}>
        {select(
          'keymap',
          t('settings.editor.keymap'),
          [
            { value: 'default', label: t('settings.editor.keymapDefault') },
            { value: 'vim', label: 'Vim' },
            { value: 'intellij', label: 'IntelliJ' },
          ],
          settings.keymap === 'intellij'
            ? t('settings.editor.keymapIntelliJHint')
            : t('settings.editor.keymapHint'),
        )}
        {number('tabSize', t('settings.editor.tabSize'), 1, 16)}
        {toggle('insertSpaces', t('settings.editor.insertSpaces'))}
        {toggle(
          'detectIndentation',
          t('settings.editor.detectIndentation'),
          t('settings.editor.detectIndentationHint'),
        )}
        {select(
          'autoSave',
          t('settings.editor.autoSave'),
          [
            { value: 'afterDelay', label: t('settings.editor.afterDelay') },
            { value: 'onFocusChange', label: t('settings.editor.onFocusChange') },
            { value: 'off', label: t('settings.editor.off') },
          ],
          settings.autoSave === 'off' ? undefined : t('settings.editor.autoSaveHint'),
        )}
        {settings.autoSave === 'afterDelay'
          ? number('autoSaveDelay', t('settings.editor.autoSaveDelay'), 200, 60_000)
          : null}
        {toggle(
          'formatOnSave',
          t('settings.editor.formatOnSave'),
          t('settings.editor.formatOnSaveHint'),
        )}
        {toggle('emmet', t('settings.editor.emmet'), t('settings.editor.emmetHint'))}
        {toggle('trimTrailingWhitespace', t('settings.editor.trimWhitespace'))}
        {toggle('insertFinalNewline', t('settings.editor.finalNewline'))}
        {toggle(
          'previewTabs',
          t('settings.editor.previewTabs'),
          t('settings.editor.previewTabsHint'),
        )}
        {select(
          'markdownMode',
          t('settings.editor.markdownMode'),
          [
            { value: 'split', label: t('markdown.split') },
            { value: 'preview', label: t('markdown.preview') },
            { value: 'editor', label: t('markdown.source') },
          ],
          t('settings.editor.markdownModeHint'),
        )}
      </Card>
      <Card title={t('settings.editor.files')}>
        {toggle('showHidden', t('settings.editor.showHidden'), t('settings.editor.showHiddenHint'))}
        {select(
          'openWith',
          t('settings.editor.openWith'),
          [
            { value: 'termwire', label: t('settings.editor.openWithTermwire') },
            { value: 'system', label: t('settings.editor.openWithSystem') },
          ],
          t('settings.editor.openWithHint'),
        )}
        {select(
          'terminalLinks',
          t('settings.editor.terminalLinks'),
          [
            { value: 'modifier', label: t('settings.editor.linksModifier') },
            { value: 'click', label: t('settings.editor.linksClick') },
            { value: 'off', label: t('settings.editor.off') },
          ],
          t('settings.editor.terminalLinksHint'),
        )}
        {toggle(
          'restoreFiles',
          t('settings.editor.restoreFiles'),
          t('settings.editor.restoreFilesHint'),
        )}
        {number(
          'largeFileMb',
          t('settings.editor.largeFile'),
          1,
          64,
          t('settings.editor.largeFileHint'),
        )}
      </Card>
      {extra}
    </>
  );
}

/** The editor's font and cursor (in Settings → Appearance → Editor). */
export function EditorLookCard() {
  const { t, toggle, select, number, settings, update } = useControls();
  return (
    <Card title={t('appearance.editor.fontCursor')} id="appearance-editor-font">
      <Row label={t('settings.fontFamily')}>
        <FontPicker
          kind="mono"
          label={t('settings.fontFamily')}
          inherit={t('settings.editor.sameAsTerminal')}
          value={settings.fontFamily}
          onChange={(fontFamily) => update({ fontFamily })}
        />
      </Row>
      {number('fontSize', t('hosts.fontSize'), 8, 40)}
      {number(
        'lineHeight',
        t('settings.editor.lineHeight'),
        0,
        80,
        t('settings.editor.lineHeightHint'),
      )}
      {toggle('ligatures', t('settings.editor.ligatures'), t('settings.editor.ligaturesHint'))}
      <Row label={t('settings.cursor')}>
        <Segmented
          ariaLabel={t('settings.cursor')}
          value={settings.cursorStyle}
          onChange={(cursorStyle) => update({ cursorStyle })}
          options={[
            { value: 'line', label: '▏' },
            { value: 'block', label: '█' },
            { value: 'underline', label: '▁' },
          ]}
        />
      </Row>
      {select('cursorBlinking', t('settings.editor.cursorBlinking'), [
        { value: 'blink', label: t('settings.editor.blink') },
        { value: 'smooth', label: t('settings.editor.smooth') },
        { value: 'phase', label: t('settings.editor.phase') },
        { value: 'expand', label: t('settings.editor.expand') },
        { value: 'solid', label: t('settings.editor.solid') },
      ])}
    </Card>
  );
}
