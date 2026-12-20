// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * tmux in control mode, drawn natively: the session's windows as tabs, and the panes of the
 * active window as terminals laid out the way tmux lays them out. Each pane keeps its own
 * scrollback; keys typed in a pane go to tmux with `send-keys`.
 */
import { Terminal, type ITheme } from '@xterm/xterm';
import { Columns2, LogOut, Plus, Rows2, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';

import { cn } from '@/lib/cn';

import { onTyped } from '../deadKeys';
import { safePaste } from '../safePaste';
import { forProgram } from '../sanitize';

import type { TmuxClient, TmuxWindow } from './client';
import type { LayoutPane } from './protocol';

/** Height of the window tab strip, in px (`h-8`). */
const STRIP_PX = 32;

export interface TmuxLook {
  fontFamily: string;
  fontSize: number;
  theme: ITheme;
  /** Size of one cell in px, measured on the terminal the session runs in. */
  cell: { width: number; height: number };
  scrollback: number;
}

function Pane({
  client,
  pane,
  look,
  pasteGuard,
  visible,
  focused,
}: {
  client: TmuxClient;
  pane: LayoutPane;
  look: TmuxLook;
  /** Settings → Terminal → paste guard (see `safePaste`). */
  pasteGuard: boolean;
  visible: boolean;
  focused: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const guardRef = useRef(pasteGuard);
  useEffect(() => {
    guardRef.current = pasteGuard;
  }, [pasteGuard]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const term = new Terminal({
      cols: Math.max(2, pane.width),
      rows: Math.max(1, pane.height),
      fontFamily: look.fontFamily,
      fontSize: look.fontSize,
      lineHeight: 1.15,
      theme: look.theme,
      allowTransparency: true,
      scrollback: look.scrollback,
    });
    term.open(el);
    termRef.current = term;
    const detach = client.attachPane(pane.pane, (data) => term.write(data));
    // A paste's bracketed paste marks only where the pane's program asked for them.
    const input = onTyped(term, (d) =>
      client.sendKeys(pane.pane, forProgram(d, term.modes.bracketedPasteMode)),
    );
    // Pasted text goes through safePaste as in the terminal itself (cleaned, confirmed when it
    // runs line by line or looks risky): caught before xterm's own paste handling.
    const onPaste = (e: ClipboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const text = e.clipboardData?.getData('text/plain') ?? '';
      if (text) void safePaste(term, text, guardRef.current, term.modes.bracketedPasteMode);
    };
    el.addEventListener('paste', onPaste, true);
    const binary = term.onBinary((d) => client.sendKeys(pane.pane, d));
    const onFocus = () => client.selectPane(pane.pane);
    term.textarea?.addEventListener('focus', onFocus);
    return () => {
      detach();
      el.removeEventListener('paste', onPaste, true);
      input.dispose();
      binary.dispose();
      term.textarea?.removeEventListener('focus', onFocus);
      term.dispose();
      termRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one terminal per pane
  }, [client, pane.pane]);

  // tmux decides the size of each pane: follow it.
  useEffect(() => {
    const term = termRef.current;
    if (term && (term.cols !== pane.width || term.rows !== pane.height)) {
      term.resize(Math.max(2, pane.width), Math.max(1, pane.height));
    }
  }, [pane.width, pane.height]);

  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    term.options.theme = look.theme;
    term.options.fontFamily = look.fontFamily;
    term.options.fontSize = look.fontSize;
  }, [look.theme, look.fontFamily, look.fontSize]);

  useEffect(() => {
    if (visible && focused) termRef.current?.focus();
  }, [visible, focused]);

  const { width: cw, height: ch } = look.cell;
  return (
    <div
      ref={ref}
      data-testid="tmux-pane"
      data-pane={pane.pane}
      className={cn(
        'tmux-pane absolute overflow-hidden rounded-[3px]',
        focused ? 'ring-accent/70 ring-1' : 'ring-border/50 ring-1',
        !visible && 'hidden',
      )}
      style={{
        left: pane.x * cw,
        top: pane.y * ch,
        width: pane.width * cw,
        height: pane.height * ch,
      }}
    />
  );
}

export function TmuxView({
  client,
  look,
  background,
  pasteGuard,
}: {
  client: TmuxClient;
  look: TmuxLook;
  background: string;
  /** Settings → Terminal → paste guard (see `safePaste`). */
  pasteGuard: boolean;
}) {
  const { t } = useTranslation();
  const state = useSyncExternalStore(
    (l) => client.subscribe(l),
    () => client.state,
  );
  const areaRef = useRef<HTMLDivElement>(null);
  const [, setTick] = useState(0);

  // The pane area sets the size of the tmux client, in cells.
  useLayoutEffect(() => {
    const el = areaRef.current;
    if (!el) return;
    const measure = () => {
      const cols = Math.floor(el.clientWidth / look.cell.width);
      const rows = Math.floor(el.clientHeight / look.cell.height);
      client.resize(cols, rows);
      setTick((n) => n + 1);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [client, look.cell.width, look.cell.height]);

  const active: TmuxWindow | undefined = state.windows.find((w) => w.id === state.active);
  const activePane = active?.activePane ?? active?.panes[0]?.pane ?? null;
  const iconButton =
    'text-muted hover:text-text hover:bg-text/[0.05] flex size-7 items-center justify-center rounded-[var(--radius-tab)]';

  return (
    <div
      className="absolute inset-0 z-10 flex flex-col"
      style={{ background }}
      data-testid="tmux-view"
    >
      <div
        role="tablist"
        aria-label={t('terminal.tmux.windows')}
        className="border-border/60 flex shrink-0 items-center gap-1 border-b px-2"
        style={{ height: STRIP_PX }}
      >
        <span className="text-subtle mr-1 font-mono text-[11px] font-medium">tmux</span>
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
          {state.windows.map((w, i) => (
            <div
              key={w.id}
              className={cn(
                'group flex h-6 shrink-0 items-center gap-1 rounded-[6px] pr-1 pl-2 text-[12px] font-medium',
                w.id === state.active
                  ? 'bg-text/[0.08] text-text'
                  : 'text-muted hover:bg-text/[0.05]',
              )}
            >
              <button
                type="button"
                role="tab"
                aria-selected={w.id === state.active}
                onClick={() => client.selectWindow(w.id)}
                className="h-full max-w-40 truncate"
              >
                <span className="text-subtle mr-1 tabular-nums">{i}</span>
                {w.name || w.id}
              </button>
              <button
                type="button"
                aria-label={t('terminal.tmux.closeWindow', { name: w.name || w.id })}
                onClick={() => client.killWindow(w.id)}
                className="hover:bg-text/[0.08] -mr-1 flex size-6 shrink-0 items-center justify-center rounded-[5px] opacity-0 group-hover:opacity-100 focus:opacity-100"
              >
                <X className="size-3" />
              </button>
            </div>
          ))}
          <button
            type="button"
            aria-label={t('terminal.tmux.newWindow')}
            title={t('terminal.tmux.newWindow')}
            onClick={() => client.newWindow()}
            className={iconButton}
          >
            <Plus className="size-3.5" />
          </button>
        </div>
        {activePane ? (
          <>
            <button
              type="button"
              aria-label={t('terminal.tmux.splitRight')}
              title={t('terminal.tmux.splitRight')}
              onClick={() => client.split(activePane, 'right')}
              className={iconButton}
            >
              <Columns2 className="size-3.5" />
            </button>
            <button
              type="button"
              aria-label={t('terminal.tmux.splitDown')}
              title={t('terminal.tmux.splitDown')}
              onClick={() => client.split(activePane, 'down')}
              className={iconButton}
            >
              <Rows2 className="size-3.5" />
            </button>
          </>
        ) : null}
        <button
          type="button"
          aria-label={t('terminal.tmux.detach')}
          title={t('terminal.tmux.detachHint')}
          onClick={() => client.detach()}
          className="text-muted hover:text-text hover:bg-text/[0.05] flex h-7 items-center gap-1 rounded-[var(--radius-tab)] px-2 text-[12px] font-medium"
        >
          <LogOut className="size-3.5" aria-hidden />
          {t('terminal.tmux.detach')}
        </button>
      </div>
      {/* Padded like the terminal itself; the inner box is what the panes are laid out in. */}
      <div className="min-h-0 flex-1 pt-2 pr-1 pb-1 pl-2.5">
        <div ref={areaRef} className="relative h-full w-full overflow-hidden">
          {state.windows.flatMap((w) =>
            w.panes.map((p) => (
              <Pane
                key={p.pane}
                client={client}
                pane={p}
                look={look}
                pasteGuard={pasteGuard}
                visible={w.id === state.active}
                focused={w.id === state.active && p.pane === activePane}
              />
            )),
          )}
        </div>
      </div>
    </div>
  );
}
