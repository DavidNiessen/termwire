// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The terminals that need you (a program in them is blocked, or finished or failed while you were
 * elsewhere): a menu in the title bar on desktop and tablet, a section above the connections on
 * phones, a group of the command palette. Choosing one shows that terminal. See
 * `programStatus.ts`.
 *
 * `useProgramStatusWatcher` (mounted once, by the shell) marks a terminal's results seen while you
 * are in it, notifies you of the ones that arrive while you are elsewhere and forgets the
 * terminals that close.
 */
import { Hand } from 'lucide-react';
import { useEffect, useRef, type MouseEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { useShallow } from 'zustand/react/shallow';

import { DropdownMenu, type MenuItemDef } from '@/components/ui/overlay';
import { cn } from '@/lib/cn';
import { commands } from '@/lib/ipc';
import { useSettings } from '@/lib/queries';
import { useApp, type Tab } from '@/stores/app';

import { rateLimiter } from './notify';
import {
  describeRecord,
  hasResults,
  newlyNeedingUser,
  programName,
  recordsOf,
  shownText,
  showTerminal,
  stateLabel,
  terminalInView,
  useNeedsYou,
  useProgramStatus,
  type NeedsYouItem,
  type TerminalStatus,
} from './programStatus';
import { DEFAULT_TERMINAL_SETTINGS, type TerminalSettings } from './settings';
import { StatusIndicator } from './StatusIndicator';

/** Whether program status is shown (Settings → General → Program status on tabs). */
export function useStatusShown(): boolean {
  const { settings } = useSettings<TerminalSettings>('terminal', DEFAULT_TERMINAL_SETTINGS);
  return settings.programStatus;
}

/** The title of terminal tab `id` (a pane: with its split's). */
function terminalTitle(tabs: readonly Tab[], id: string): string {
  const tab = tabs.find((t) => t.id === id);
  if (!tab) return '';
  const ws =
    tab.kind === 'terminal' && tab.workspace ? tabs.find((t) => t.id === tab.workspace) : null;
  return ws && ws.title !== tab.title ? `${tab.title} — ${ws.title}` : tab.title;
}

/** The titles of the terminals of `items` (only theirs: not every change to the tabs). */
function useTitles(items: readonly NeedsYouItem[]): string[] {
  return useApp(useShallow((s) => items.map((item) => terminalTitle(s.tabs, item.tabId))));
}

/** One line of the list: the mark, the terminal, the program's state and message. */
function ItemLine({ item, title }: { item: NeedsYouItem; title: string }) {
  const { t } = useTranslation();
  const r = item.record;
  const name = programName(r);
  const msg = shownText(r.msg, 120);
  return (
    <span className="flex min-w-0 flex-1 items-center gap-2.5">
      <StatusIndicator record={r} where={title} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate">{title}</span>
        <span className="text-subtle truncate text-[12px] font-medium">
          {[name, stateLabel(t, r), msg].filter(Boolean).join(' · ')}
        </span>
      </span>
    </span>
  );
}

/** A click on a title bar button leaves the keyboard in the terminal (see the title bar). */
function keepFocus(e: MouseEvent): void {
  if (e.button === 0) e.preventDefault();
}

/** The title bar's "Needs you" menu (desktop and tablet); shown while a terminal needs you. */
export function NeedsYouButton() {
  const { t } = useTranslation();
  const shown = useStatusShown();
  const items = useNeedsYou();
  const titles = useTitles(items);
  if (!shown || items.length === 0) return null;
  const blocked = items.some((i) => i.record.state === 'blocked');
  const label = t('programStatus.needsYou.open', { count: items.length });
  const entries: MenuItemDef[] = items.map((item, i) => ({
    label: (
      <span className="flex max-w-[min(24rem,80vw)] min-w-0 items-center">
        <ItemLine item={item} title={titles[i] ?? ''} />
      </span>
    ),
    // Two lines: the terminal, then the program and what it says.
    className: 'h-auto min-h-11 py-1.5',
    onSelect: () => showTerminal(item.tabId),
  }));
  return (
    <DropdownMenu
      items={entries}
      trigger={
        <button
          type="button"
          aria-label={label}
          title={label}
          data-needs-you
          onMouseDown={keepFocus}
          className={cn(
            // As the title bar's other buttons.
            'relative flex size-7 items-center justify-center rounded-[var(--radius-tab)] transition-colors [&>svg]:size-4',
            blocked
              ? 'bg-accent-soft text-accent-text hover:bg-accent/25'
              : 'text-muted hover:bg-text/[0.08] hover:text-text',
          )}
        >
          <Hand />
          <span
            aria-hidden
            className="bg-accent text-accent-fg absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] leading-none font-semibold tabular-nums"
          >
            {items.length}
          </span>
        </button>
      }
    />
  );
}

/** The phone layout's "Needs you" section, above the open connections. */
export function NeedsYouSection() {
  const { t } = useTranslation();
  const shown = useStatusShown();
  const items = useNeedsYou();
  const titles = useTitles(items);
  if (!shown || items.length === 0) return null;
  return (
    <section aria-labelledby="needs-you-heading" className="mb-5">
      <h2 id="needs-you-heading" className="text-subtle mb-2 px-1 text-[12px] font-medium">
        {t('programStatus.needsYou.title')}
      </h2>
      <div className="grid gap-2">
        {items.map((item, i) => (
          <button
            key={item.tabId}
            type="button"
            data-needs-you-item
            onClick={() => showTerminal(item.tabId)}
            className={cn(
              'bg-surface-2 border-border active:bg-text/[0.05] flex min-h-14 items-center rounded-[var(--radius-card)] border px-3 py-2.5 text-left text-[13.5px] font-medium',
              item.record.state === 'blocked' && 'border-accent/40',
            )}
          >
            <ItemLine item={item} title={titles[i] ?? ''} />
          </button>
        ))}
      </div>
    </section>
  );
}

/** Whether you are looking at the window (it has the keyboard and is not hidden). */
function windowInView(): boolean {
  return document.visibilityState === 'visible' && document.hasFocus();
}

/** Whether terminal `id` shows now: the active tab, or a pane of the active split. */
function terminalShown(tabs: readonly Tab[], activeTab: string, id: string): boolean {
  if (activeTab === id) return true;
  const ws = tabs.find((t) => t.id === activeTab);
  return ws?.kind === 'workspace' && ws.panes.includes(id);
}

/**
 * Marks the results of the terminal you are in as seen, notifies you of terminals that need you
 * while you are elsewhere (per the settings, rate-limited) and forgets closed terminals.
 */
export function useProgramStatusWatcher(): void {
  const { t } = useTranslation();
  const { settings } = useSettings<TerminalSettings>('terminal', DEFAULT_TERMINAL_SETTINGS);
  const settingsRef = useRef(settings);
  const tRef = useRef(t);
  useEffect(() => {
    settingsRef.current = settings;
    tRef.current = t;
  }, [settings, t]);

  useEffect(() => {
    // At most three notifications in five seconds, from all terminals together.
    const allow = rateLimiter(3, 5000);

    const markSeen = () => {
      const { tabs, activeTab } = useApp.getState();
      const id = terminalInView(tabs, activeTab);
      if (!id || !windowInView()) return;
      const store = useProgramStatus.getState();
      const st = store.byTab[id];
      if (!hasResults(st)) return;
      const token = st?.session ?? null;
      store.seen(id);
      const tab = tabs.find((x) => x.id === id);
      const sessionId = tab?.kind === 'terminal' ? tab.sessionId : null;
      if (!sessionId || !token) return;
      void commands
        .sessionStatusSeen(sessionId)
        .then((snap) => {
          useProgramStatus.getState().apply(id, token, snap.version, snap.records);
        })
        .catch(() => undefined);
    };

    const notify = (
      id: string,
      st: TerminalStatus | undefined,
      prev: TerminalStatus | undefined,
    ) => {
      const fresh = newlyNeedingUser(recordsOf(prev), recordsOf(st));
      if (fresh.length === 0) return;
      const { tabs, activeTab } = useApp.getState();
      if (windowInView() && terminalShown(tabs, activeTab, id)) return;
      const s = settingsRef.current;
      const tr = tRef.current;
      const where = terminalTitle(tabs, id);
      for (const r of fresh) {
        const wanted = r.state === 'blocked' ? s.notifyWhenBlocked : s.notifyWhenDone;
        if (!wanted || !allow(Date.now())) continue;
        const title = tr(`programStatus.notify.${r.state}`, { terminal: where });
        const description = describeRecord(tr, r);
        const action = { label: tr('terminal.block.show'), onClick: () => showTerminal(id) };
        if (r.state === 'error') toast.error(title, { description, action });
        else if (r.state === 'done') toast.success(title, { description, action });
        else toast(title, { description, action });
      }
    };

    const unStatus = useProgramStatus.subscribe((state, prev) => {
      if (state.byTab === prev.byTab) return;
      for (const [id, st] of Object.entries(state.byTab)) {
        const before = prev.byTab[id];
        if (st !== before) notify(id, st, before);
      }
      // After this change has reached every listener.
      queueMicrotask(markSeen);
    });
    const unApp = useApp.subscribe((state, prev) => {
      if (state.tabs !== prev.tabs) {
        const open = new Set(state.tabs.filter((x) => x.kind === 'terminal').map((x) => x.id));
        useProgramStatus.getState().prune(open);
      }
      if (state.activeTab !== prev.activeTab || state.tabs !== prev.tabs) markSeen();
    });
    window.addEventListener('focus', markSeen);
    document.addEventListener('visibilitychange', markSeen);
    return () => {
      unStatus();
      unApp();
      window.removeEventListener('focus', markSeen);
      document.removeEventListener('visibilitychange', markSeen);
    };
  }, []);
}
