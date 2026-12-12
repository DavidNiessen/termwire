// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The slim status line at the foot of an editor pane: the language (click to change), cursor,
 * indentation, encoding, line endings and language server of the document it shows.
 * Indentation, encoding and line endings can be changed.
 */
import { Loader2, Lock } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { DropdownMenu, type MenuItemDef } from '@/components/ui/overlay';
import { cn } from '@/lib/cn';

import { arrowFocus } from '../focus/arrowFocus';
import { editorOfPane, useCursor } from './CodeEditor';
import { modelOf } from './documents';
import { languageName } from './languageNames';
import { LspStatus } from './lsp/LspStatus';
import { monacoIfLoaded } from './monaco/loader';
import { updateDoc, useEditor, type EditorDoc } from './store';

export const ENCODINGS: { id: string; label: string }[] = [
  { id: 'utf8', label: 'UTF-8' },
  { id: 'utf8bom', label: 'UTF-8 with BOM' },
  { id: 'utf16le', label: 'UTF-16 LE' },
  { id: 'utf16be', label: 'UTF-16 BE' },
  { id: 'windows1252', label: 'Windows 1252' },
];

// Controls of the status line (a `pane-bar`), rounded to fit the pane's bottom corners.
const ITEM =
  'pane-control flex shrink-0 items-center gap-1 px-1.5 whitespace-nowrap [&>svg]:size-3';

function Item({
  children,
  label,
  onClick,
  className,
}: {
  children: ReactNode;
  label?: string;
  onClick?: () => void;
  className?: string;
}) {
  const cls = cn(
    ITEM,
    onClick && 'hover:bg-text/[0.08] hover:text-text transition-colors',
    className,
  );
  // The visible text comes first in the accessible name; the label adds what it is.
  return onClick ? (
    <button type="button" title={label} onClick={onClick} className={cls}>
      {children}
      {label ? <span className="sr-only">{label}</span> : null}
    </button>
  ) : (
    <span className={cls} title={label}>
      {children}
    </span>
  );
}

function Menu({
  items,
  children,
  label,
}: {
  items: MenuItemDef[];
  children: ReactNode;
  label: string;
}) {
  return (
    <DropdownMenu
      align="end"
      items={items}
      trigger={
        <button
          type="button"
          title={label}
          className={cn(ITEM, 'hover:bg-text/[0.08] hover:text-text transition-colors')}
        >
          {children}
          <span className="sr-only">{label}</span>
        </button>
      }
    />
  );
}

function Indentation({ doc }: { doc: EditorDoc }) {
  const { t } = useTranslation();
  // Re-render when the cursor moves (indentation can be detected again by then).
  useCursor((s) => s.info);
  const model = modelOf(doc.id);
  if (!model) return null;
  const o = model.getOptions();
  const set = (insertSpaces: boolean, tabSize: number) => {
    model.updateOptions({ insertSpaces, tabSize, indentSize: tabSize });
    updateDoc(doc.id, {});
    useCursor.setState((s) => ({ info: s.info ? { ...s.info } : null }));
  };
  const items: MenuItemDef[] = [
    ...[2, 4, 8].map((n) => ({
      label: t('editor.indentSpaces', { n }),
      onSelect: () => set(true, n),
    })),
    { separator: true },
    ...[2, 4, 8].map((n) => ({
      label: t('editor.indentTabs', { n }),
      onSelect: () => set(false, n),
    })),
    { separator: true },
    {
      label: t('editor.detectIndentation'),
      onSelect: () => {
        model.detectIndentation(o.insertSpaces, o.tabSize);
        set(model.getOptions().insertSpaces, model.getOptions().tabSize);
      },
    },
  ];
  return (
    <Menu items={items} label={t('editor.indentation')}>
      {o.insertSpaces
        ? t('editor.spaces', { n: o.tabSize })
        : t('editor.tabSize', { n: o.tabSize })}
    </Menu>
  );
}

/**
 * The status line of editor pane `paneId`, for document `doc`. That of the pane with the
 * keyboard (`region`) is a region of the window F6 comes to; ←/→ move between its items.
 */
export function StatusLine({
  paneId,
  doc,
  region = false,
}: {
  paneId: string;
  doc: EditorDoc;
  region?: boolean;
}) {
  const { t } = useTranslation();
  const cursor = useCursor((s) => (s.info?.paneId === paneId ? s.info : null));
  const textDoc =
    (doc.viewer === 'text' || doc.viewer === 'markdown') && modelOf(doc.id) ? doc : null;
  return (
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- arrow keys
    <footer
      aria-label={t('editor.statusBar')}
      data-region={region ? 'status' : undefined}
      onKeyDown={(e) => arrowFocus(e, e.currentTarget, 'button', 'horizontal')}
      className="text-subtle pane-bar pane-bar-rule-t flex min-w-0 [scrollbar-width:none] gap-0.5 overflow-x-auto px-(--pane-inset) text-[11px] font-medium [contain:inline-size] [--pane-control:20px]"
    >
      {textDoc ? (
        <Item
          label={t('editor.language')}
          onClick={() => useEditor.setState({ quickOpen: { tabId: paneId, mode: 'languages' } })}
        >
          {languageName(textDoc.language)}
        </Item>
      ) : null}
      {doc.saving ? (
        <Item>
          <Loader2 className="animate-spin" />
          {t('editor.saving')}
        </Item>
      ) : null}
      {doc.readOnly && textDoc ? (
        <Item>
          <Lock />
          {t('editor.readOnly')}
        </Item>
      ) : null}
      {textDoc?.ref?.source.type === 'local' ? (
        <LspStatus
          uri={modelOf(textDoc.id)?.uri.toString() ?? ''}
          language={textDoc.language}
          paneId={paneId}
        />
      ) : null}
      <div className="min-w-0 flex-1" />
      {textDoc && cursor ? (
        <Item
          label={t('editor.goToLine')}
          onClick={() => {
            const ed = editorOfPane(paneId);
            ed?.focus();
            void ed?.getAction('editor.action.gotoLine')?.run();
          }}
        >
          <span className="tabular-nums">
            {t('editor.position', { line: cursor.line, column: cursor.column })}
            {cursor.selected > 0 ? ` ${t('editor.selected', { count: cursor.selected })}` : ''}
            {cursor.cursors > 1 ? ` ${t('editor.cursors', { count: cursor.cursors })}` : ''}
          </span>
        </Item>
      ) : null}
      {textDoc ? (
        <>
          <Indentation doc={textDoc} />
          <Menu
            label={t('editor.encoding')}
            items={ENCODINGS.map((e) => ({
              label: e.label,
              onSelect: () => {
                if (e.id !== textDoc.encoding)
                  updateDoc(textDoc.id, { encoding: e.id, dirty: true });
              },
            }))}
          >
            {ENCODINGS.find((e) => e.id === textDoc.encoding)?.label ?? textDoc.encoding}
          </Menu>
          <Menu
            label={t('editor.lineEndings')}
            items={(['LF', 'CRLF'] as const).map((eol) => ({
              label: eol,
              onSelect: () => {
                const model = modelOf(textDoc.id);
                const monaco = monacoIfLoaded();
                if (!model || !monaco || textDoc.eol === eol) return;
                model.pushEOL(
                  eol === 'LF'
                    ? monaco.editor.EndOfLineSequence.LF
                    : monaco.editor.EndOfLineSequence.CRLF,
                );
                updateDoc(textDoc.id, { eol });
              },
            }))}
          >
            {textDoc.eol}
          </Menu>
        </>
      ) : null}
    </footer>
  );
}
