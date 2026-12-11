// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The usages view of the project explorer, as IntelliJ's Find tool window: the usages of a
 * symbol grouped by file, each line shown with the symbol marked and its declaration apart; a
 * click (or Enter) opens the spot. A rename's preview shows here too: every change, which can be
 * left out one by one or by file, then "Do Refactor".
 */
import { ChevronRight, FileSymlink, RefreshCw, X } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Spinner, Tooltip } from '@/components/ui/controls';
import { cn } from '@/lib/cn';
import { formatShortcut, usePlatform } from '@/lib/platform';

import { arrowFocus } from '../../focus/arrowFocus';
import { EntryIcon } from '../../files/fileIcons';
import { primaryBinding, useKeymap } from '../../palette/shortcuts';
import { fileName } from '../fileTypes';
import { openInEditor } from '../open';
import { fileOfUri } from './apply';
import type { FileStep } from './edits';
import {
  clearUsages,
  countLabel,
  doPreviewedRename,
  searchAgain,
  toggleExcluded,
  useUsages,
  type UsageGroup,
  type UsageItem,
} from './usages';

const ROW = '[data-usage-row]';

function HeaderButton({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Tooltip content={label}>
      <button
        type="button"
        aria-label={label}
        onClick={onClick}
        className="text-muted hover:bg-text/[0.08] hover:text-text flex size-7 items-center justify-center rounded-[var(--radius-tab)] transition-colors pointer-coarse:size-11 [&>svg]:size-3.5"
      >
        {children}
      </button>
    </Tooltip>
  );
}

/** A spot's line, the symbol marked (and, in a rename, what replaces it). */
function Line({ item }: { item: UsageItem }) {
  const p = item.preview;
  return (
    <span className="text-text min-w-0 flex-1 truncate font-mono text-[12px]">
      {p.before}
      {item.newText === undefined ? (
        <mark className="bg-accent/25 text-text rounded-[3px]">{p.match}</mark>
      ) : (
        <>
          {p.match ? (
            <del className="bg-danger/20 decoration-danger/70 rounded-[3px]">{p.match}</del>
          ) : null}
          <ins className="bg-success/20 rounded-[3px] no-underline">{item.newText}</ins>
        </>
      )}
      {p.after}
    </span>
  );
}

function ItemRow({
  item,
  near,
  check,
}: {
  item: UsageItem;
  near: string | null;
  /** In a rename: whether the change is done, and how to change that. */
  check?: { on: boolean; set: (on: boolean) => void; label: string } | undefined;
}) {
  const open = () =>
    openInEditor({
      ...item.ref,
      line: item.preview.line,
      column: item.preview.column,
      ...(near ? { near } : {}),
    });
  return (
    <div
      role="treeitem"
      aria-selected={false}
      aria-level={2}
      className={cn(
        'hover:bg-text/[0.05] flex h-6 items-center gap-1.5 rounded-md pr-2 pl-6 pointer-coarse:h-11',
        check && !check.on && 'opacity-50',
      )}
    >
      {check ? (
        <input
          type="checkbox"
          aria-label={check.label}
          checked={check.on}
          onChange={(e) => check.set(e.target.checked)}
          className="accent-accent size-3.5 shrink-0"
        />
      ) : null}
      <button
        type="button"
        data-usage-row
        onClick={open}
        title={`${item.ref.path}:${String(item.preview.line)}`}
        className="flex min-w-0 flex-1 items-center gap-2 self-stretch text-left outline-none focus-visible:underline"
      >
        <span className="text-subtle w-8 shrink-0 text-right text-[11px] tabular-nums">
          {item.preview.line}
        </span>
        <Line item={item} />
      </button>
    </div>
  );
}

function FileGroup({
  group,
  near,
  excluded,
}: {
  group: UsageGroup;
  near: string | null;
  /** In a rename: the changes left out. */
  excluded?: Set<string> | undefined;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(true);
  const keys = group.items.map((i) => i.key);
  const on = excluded ? keys.filter((k) => !excluded.has(k)).length : keys.length;
  return (
    <div role="treeitem" aria-expanded={open} aria-selected={false} aria-label={group.name}>
      <div className="hover:bg-text/[0.05] flex h-7 items-center gap-1.5 rounded-md px-1 pointer-coarse:h-11">
        <button
          type="button"
          data-usage-row
          onClick={() => setOpen(!open)}
          title={group.ref.path}
          className="flex min-w-0 flex-1 items-center gap-1.5 self-stretch text-left text-[13px] outline-none focus-visible:underline"
        >
          <ChevronRight
            className={cn(
              'text-subtle size-3.5 shrink-0 transition-transform',
              open && 'rotate-90',
            )}
          />
          <EntryIcon name={group.name} kind="file" path={group.ref.path} className="size-3.5" />
          <span className="text-text shrink-0 truncate font-semibold">{group.name}</span>
          {group.dir ? (
            <span className="text-subtle min-w-0 truncate text-[11.5px]">{group.dir}</span>
          ) : null}
        </button>
        {excluded ? (
          <input
            type="checkbox"
            aria-label={t('refactor.includeFile', { name: group.name })}
            checked={on === keys.length}
            ref={(el) => {
              if (el) el.indeterminate = on > 0 && on < keys.length;
            }}
            onChange={(e) => toggleExcluded(keys, !e.target.checked)}
            className="accent-accent size-3.5 shrink-0"
          />
        ) : null}
        <span className="bg-text/[0.08] text-muted rounded-full px-1.5 text-[11px] font-medium tabular-nums">
          {excluded ? `${String(on)}/${String(keys.length)}` : keys.length}
        </span>
      </div>
      {open ? (
        <div role="group">
          {group.items.map((item) => (
            <ItemRow
              key={item.key}
              item={item}
              near={near}
              check={
                excluded
                  ? {
                      on: !excluded.has(item.key),
                      set: (v) => toggleExcluded([item.key], !v),
                      label: t('refactor.includeChange', { line: item.preview.line }),
                    }
                  : undefined
              }
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** A file a rename creates, renames or deletes. */
function FileStepRow({ step }: { step: FileStep }) {
  const { t } = useTranslation();
  const name = (uri: string) => {
    const ref = fileOfUri(uri);
    return ref ? fileName(ref.path) : uri;
  };
  const label =
    step.kind === 'rename'
      ? t('refactor.renameFile', { from: name(step.oldUri), to: name(step.newUri) })
      : step.kind === 'create'
        ? t('refactor.createFile', { name: name(step.uri) })
        : step.kind === 'delete'
          ? t('refactor.deleteFile', { name: name(step.uri) })
          : '';
  return (
    <div className="text-text flex h-6 items-center gap-1.5 pl-6 text-[12.5px]">
      <FileSymlink className="text-subtle size-3.5 shrink-0" />
      <span className="min-w-0 truncate">{label}</span>
    </div>
  );
}

function Section({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={label}>
      <div className="text-subtle px-2 pt-2 pb-1 text-[12px] font-medium">{label}</div>
      {children}
    </div>
  );
}

export function UsagesPanel() {
  const { t } = useTranslation();
  const platform = usePlatform();
  const { result, busy, excluded, near } = useUsages();
  const findKey = useKeymap((s) => primaryBinding(s.keymap, 'findUsages'));
  const renameKey = useKeymap((s) => primaryBinding(s.keymap, 'renameSymbol'));
  const out = new Set(excluded);

  const header = (
    <div className="flex h-10 shrink-0 items-center gap-0.5 pr-1.5 pl-3">
      <span className="text-subtle min-w-0 flex-1 truncate text-[12px] font-medium">
        {result?.kind === 'rename' ? t('refactor.renamePreview') : t('refactor.usages')}
      </span>
      {result?.kind === 'usages' ? (
        <HeaderButton label={t('refactor.searchAgain')} onClick={searchAgain}>
          {busy ? <Spinner className="size-3.5" /> : <RefreshCw />}
        </HeaderButton>
      ) : null}
      {result ? (
        <HeaderButton label={t('refactor.clear')} onClick={clearUsages}>
          <X />
        </HeaderButton>
      ) : null}
    </div>
  );

  let body: ReactNode;
  if (busy && !result) {
    body = (
      <p className="text-muted flex items-center gap-2 px-3 py-2 text-[12.5px]">
        <Spinner className="size-3.5" />
        {t('refactor.searching', { name: busy })}
      </p>
    );
  } else if (!result) {
    body = (
      <p className="text-subtle px-3 py-2 text-[12.5px]">
        {t('refactor.hint', {
          find: findKey ? formatShortcut(platform, findKey) : '',
          rename: renameKey ? formatShortcut(platform, renameKey) : '',
        })}
      </p>
    );
  } else if (result.kind === 'usages') {
    const files = result.groups.length;
    body = (
      <>
        <p className="text-muted px-3 pb-1 text-[12.5px]">
          {t('refactor.usagesOf')} <code className="text-text font-semibold">{result.symbol}</code>
          {' · '}
          {result.count === 0 ? t('refactor.noUsages') : countLabel('usages', result.count, files)}
          {result.cut ? ` · ${t('refactor.cut')}` : ''}
        </p>
        <div
          role="tree"
          tabIndex={-1}
          aria-label={t('refactor.usages')}
          onKeyDown={(e) => arrowFocus(e, e.currentTarget, ROW, 'vertical')}
          className="min-h-0 flex-1 overflow-y-auto px-1 pb-2"
        >
          {result.declarations.length > 0 ? (
            <Section label={t('refactor.declaration')}>
              {result.declarations.map((item) => (
                <ItemRow key={item.key} item={item} near={near} />
              ))}
            </Section>
          ) : null}
          {files > 0 ? (
            <Section label={t('refactor.usagesSection')}>
              {result.groups.map((g) => (
                <FileGroup key={g.ref.path} group={g} near={near} />
              ))}
            </Section>
          ) : null}
        </div>
      </>
    );
  } else {
    const on =
      result.count -
      result.groups.reduce((n, g) => n + g.items.filter((i) => out.has(i.key)).length, 0);
    body = (
      <>
        <p className="text-muted px-3 pb-1 text-[12.5px]">
          <code className="text-text font-semibold">{result.symbol}</code>
          {' → '}
          <code className="text-text font-semibold">{result.newName}</code>
          {' · '}
          {countLabel('changes', result.count, result.groups.length)}
        </p>
        <div
          role="tree"
          tabIndex={-1}
          aria-label={t('refactor.renamePreview')}
          onKeyDown={(e) => arrowFocus(e, e.currentTarget, ROW, 'vertical')}
          className="min-h-0 flex-1 overflow-y-auto px-1 pb-2"
        >
          {result.files.length > 0 ? (
            <Section label={t('refactor.files')}>
              {result.files.map((s, i) => (
                <FileStepRow key={String(i)} step={s} />
              ))}
            </Section>
          ) : null}
          <Section label={t('refactor.changes')}>
            {result.groups.map((g) => (
              <FileGroup key={g.ref.path} group={g} near={near} excluded={out} />
            ))}
          </Section>
        </div>
        <div className="flex shrink-0 items-center justify-end gap-2 border-t border-[var(--border)] px-2 py-2">
          <Button size="sm" variant="ghost" onClick={clearUsages}>
            {t('common.cancel')}
          </Button>
          <Button
            size="sm"
            variant="accent"
            disabled={on === 0 && result.files.length === 0}
            onClick={() => void doPreviewedRename()}
          >
            {t('refactor.doRefactor')}
          </Button>
        </div>
      </>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {header}
      {body}
    </div>
  );
}
