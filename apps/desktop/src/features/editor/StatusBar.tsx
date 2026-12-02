// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The editor's status bar: where the file lives, the cursor, indentation, encoding, line endings
 * and language of the active document. Indentation, encoding and line endings can be changed.
 */
import { CircleAlert, HardDrive, Loader2, Lock, Server, SquareTerminal } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { DropdownMenu, type MenuItemDef } from '@/components/ui/overlay';
import { cn } from '@/lib/cn';

import { editorOfGroup, useCursor } from './CodeEditor';
import { modelOf } from './documents';
import { useSourceLabel } from './EditorGroup';
import { languageName } from './languageNames';
import { LspStatus } from './lsp/LspStatus';
import { monacoIfLoaded } from './monaco/loader';
import { toggleTerminalPanel } from './TerminalPanel';
import {
  activeGroup,
  setSidebar,
  updateDoc,
  useEditor,
  type EditorDoc,
  type EditorWorkspace,
} from './store';

export const ENCODINGS: { id: string; label: string }[] = [
  { id: 'utf8', label: 'UTF-8' },
  { id: 'utf8bom', label: 'UTF-8 with BOM' },
  { id: 'utf16le', label: 'UTF-16 LE' },
  { id: 'utf16be', label: 'UTF-16 BE' },
  { id: 'windows1252', label: 'Windows 1252' },
];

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
    'flex h-6 shrink-0 items-center gap-1.5 rounded-md px-1.5 whitespace-nowrap [&>svg]:size-3.5',
    onClick && 'hover:bg-text/[0.08] hover:text-text transition-colors',
    className,
  );
  return onClick ? (
    <button type="button" aria-label={label} title={label} onClick={onClick} className={cls}>
      {children}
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
          aria-label={label}
          title={label}
          className="hover:bg-text/[0.08] hover:text-text flex h-6 shrink-0 items-center gap-1.5 rounded-md px-1.5 whitespace-nowrap transition-colors"
        >
          {children}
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

export function StatusBar({ tabId, w }: { tabId: string; w: EditorWorkspace }) {
  const { t } = useTranslation();
  const group = activeGroup(w);
  const doc = useEditor((s) => (group.active ? s.docs[group.active] : undefined));
  const problems = useEditor((s) => s.problemCount);
  const cursor = useCursor((s) => (s.info?.groupId === group.id ? s.info : null));
  const source = useSourceLabel(doc?.ref ?? null);
  const textDoc =
    doc && (doc.viewer === 'text' || doc.viewer === 'markdown') && modelOf(doc.id) ? doc : null;
  const RemoteIcon = doc?.ref?.source.type === 'local' ? HardDrive : Server;
  return (
    <footer
      aria-label={t('editor.statusBar')}
      className="text-subtle bg-sidebar glass flex h-7 shrink-0 [scrollbar-width:none] items-center gap-0.5 overflow-x-auto border-t border-[var(--border)] px-1.5 text-[11.5px] font-semibold"
    >
      {doc ? (
        <Item label={doc.ref?.path ?? doc.name}>
          <RemoteIcon />
          <span className="max-w-48 truncate">{source}</span>
        </Item>
      ) : null}
      {doc?.saving ? (
        <Item>
          <Loader2 className="animate-spin" />
          {t('editor.saving')}
        </Item>
      ) : null}
      {doc?.readOnly && (doc.viewer === 'text' || doc.viewer === 'markdown') ? (
        <Item>
          <Lock />
          {t('editor.readOnly')}
        </Item>
      ) : null}
      <Item
        label={t('editor.problems')}
        onClick={() => setSidebar(tabId, w.sidebar === 'problems' ? null : 'problems')}
      >
        <CircleAlert />
        <span className="tabular-nums">{problems}</span>
      </Item>
      <Item label={t('shortcuts.toggleTerminal')} onClick={() => toggleTerminalPanel(tabId)}>
        <SquareTerminal />
      </Item>
      <div className="min-w-0 flex-1" />
      {textDoc && cursor ? (
        <Item
          label={t('editor.goToLine')}
          onClick={() => {
            const ed = editorOfGroup(group.id);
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
          {textDoc.ref?.source.type === 'local' ? (
            <LspStatus uri={modelOf(textDoc.id)?.uri.toString() ?? ''} />
          ) : null}
          <Item
            label={t('editor.language')}
            onClick={() => useEditor.setState({ quickOpen: { tabId, mode: 'languages' } })}
          >
            {languageName(textDoc.language)}
          </Item>
        </>
      ) : null}
    </footer>
  );
}
