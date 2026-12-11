// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The quick terminal's window (`index.html?window=quick`, see `src-tauri/src/quick`): one local
 * shell with the terminal profile chosen in Settings → Terminal → Quick terminal, kept while the
 * window is hidden. The core shows, places and hides the window; this page slides its content in
 * from the window's screen edge as it shows (not with reduced motion).
 *
 * Like every terminal it needs the unlocked vault. While the vault is locked the page offers to
 * unlock in the main window, and locking closes its shell (the core closes every session) like
 * the main window's tabs. When the shell exits, the window hides and the next show starts a new
 * one.
 */
import { QueryClientProvider, useQuery, useQueryClient } from '@tanstack/react-query';
import { emit, listen } from '@tauri-apps/api/event';
import { Lock } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import { useTranslation } from 'react-i18next';
import { Toaster } from 'sonner';

import { AppContextMenu } from '@/components/AppContextMenu';
import { AskHost } from '@/components/ask';
import { Button } from '@/components/ui/button';
import { Spinner, TooltipProvider } from '@/components/ui/controls';
import { PANE } from '@/components/ui/frame';
import { EmptyState } from '@/components/ui/misc';
import { cn } from '@/lib/cn';
import { commands, newId, onVaultLocked, type VaultStatus } from '@/lib/ipc';
import { isApple, usePlatform } from '@/lib/platform';
import { queryClient, useSettings, useVaultEvents } from '@/lib/queries';
import { clearTabs, useApp, type TerminalTab } from '@/stores/app';

import { useBlockBrowserShortcuts } from '../../app/browserKeys';
import { useApplyTheme } from '../appearance/apply';
import { Backdrop } from '../appearance/background/Backdrop';
import { useAppearanceFollow } from '../appearance/sync';
import { SHORTCUTS_DOC, useKeymap, type ShortcutOverrides } from '../palette/shortcuts';
import { useProfiles } from '../terminal/profiles';
import { terminalRegistry } from '../terminal/registry';
import { DEFAULT_TERMINAL_SETTINGS, type TerminalSettings } from '../terminal/settings';
import { TerminalLayer, TerminalSlot } from '../terminal/TerminalLayer';
import {
  QUICK_ACTIVITY_EVENT,
  QUICK_HIDDEN_EVENT,
  QUICK_SHOWN_EVENT,
  useQuickTerminal,
} from './status';

type Edge = 'top' | 'bottom' | 'left' | 'right';

/** How far the content slides in from the edge, and for how long. */
const SLIDE_PX = 28;
const SLIDE_MS = 140;
/** Activity in this window keeps the vault from locking for inactivity at most this often. */
const ACTIVITY_EVERY = 10_000;

const TOAST_GLASS = {
  '--normal-bg': 'var(--glass-pop)',
  '--normal-border': 'var(--glass-border)',
  '--normal-text': 'var(--text)',
} as CSSProperties;

/** Slides `el` in from `edge` (a short ease-out; nothing with reduced motion). */
export function slideIn(el: HTMLElement | null, edge: Edge, reduced: boolean): void {
  if (!el || reduced || typeof el.animate !== 'function') return;
  const from = {
    top: `translateY(-${String(SLIDE_PX)}px)`,
    bottom: `translateY(${String(SLIDE_PX)}px)`,
    left: `translateX(-${String(SLIDE_PX)}px)`,
    right: `translateX(${String(SLIDE_PX)}px)`,
  }[edge];
  el.animate(
    [
      { transform: from, opacity: 0.35 },
      { transform: 'none', opacity: 1 },
    ],
    { duration: SLIDE_MS, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' },
  );
}

const reducedMotion = () =>
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Calls `cb` for each core event `name` while mounted. */
function useCoreEvent(name: string, cb: (payload: unknown) => void): void {
  const ref = useRef(cb);
  useLayoutEffect(() => {
    ref.current = cb;
  });
  useEffect(() => {
    let off: (() => void) | undefined;
    let gone = false;
    void listen(name, (e) => ref.current(e.payload)).then((u) => {
      if (gone) u();
      else off = u;
    });
    return () => {
      gone = true;
      off?.();
    };
  }, [name]);
}

/** Tells the main window this one is in use, so the vault does not lock for inactivity. */
function useActivityRelay(enabled: boolean) {
  useEffect(() => {
    if (!enabled) return;
    let last = 0;
    const bump = () => {
      const now = Date.now();
      if (now - last < ACTIVITY_EVERY) return;
      last = now;
      void emit(QUICK_ACTIVITY_EVENT).catch(() => undefined);
    };
    const events = ['keydown', 'pointerdown', 'wheel'] as const;
    events.forEach((e) => window.addEventListener(e, bump, { passive: true, capture: true }));
    return () => events.forEach((e) => window.removeEventListener(e, bump, { capture: true }));
  }, [enabled]);
}

/** The terminal's own shortcuts follow the user's key bindings (as in the main window). */
function useTerminalKeymap() {
  const platform = usePlatform();
  const { settings: overrides } = useSettings<ShortcutOverrides>(SHORTCUTS_DOC, {});
  const { settings: terminal } = useSettings<TerminalSettings>(
    'terminal',
    DEFAULT_TERMINAL_SETTINGS,
  );
  const apple = isApple(platform);
  useLayoutEffect(() => {
    useKeymap.getState().set(apple, overrides, terminal.editorShortcuts);
  }, [apple, overrides, terminal.editorShortcuts]);
}

function QuickRoot() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const theme = useApplyTheme();
  const platform = usePlatform();
  const status = useQuery({ queryKey: ['vaultStatus'], queryFn: () => commands.vaultStatus() });
  const current = status.data ?? null;
  const unlocked = Boolean(current && !current.locked && current.active);
  const [visible, setVisible] = useState(true);
  const contentRef = useRef<HTMLDivElement>(null);
  const shownVault = useRef<string | null>(null);
  useVaultEvents(unlocked);
  useBlockBrowserShortcuts();
  useActivityRelay(unlocked && visible);

  useEffect(() => {
    document.documentElement.dataset.platform = platform.kind;
    document.documentElement.dataset.window = 'quick';
  }, [platform.kind]);

  /** Nothing of a vault that locked, or of another one, stays. */
  const forget = useCallback(() => {
    clearTabs();
    qc.removeQueries({
      predicate: (q) =>
        q.queryKey[0] !== 'platform' &&
        q.queryKey[0] !== 'vaultStatus' &&
        q.queryKey[0] !== 'quickTerminal',
    });
  }, [qc]);
  useEffect(() => {
    if (!current) return;
    const next = current.locked ? null : current.active;
    if (shownVault.current !== null && shownVault.current !== next) forget();
    shownVault.current = next;
  }, [current, forget]);

  const refresh = useCallback(() => {
    void qc.invalidateQueries({ queryKey: ['vaultStatus'] });
  }, [qc]);
  useEffect(() => {
    let off: (() => void) | undefined;
    let gone = false;
    void onVaultLocked(() => {
      forget();
      refresh();
    }).then((u) => {
      if (gone) u();
      else off = u;
    });
    // Unlocked in the main window meanwhile: the window is shown or focused again.
    window.addEventListener('focus', refresh);
    return () => {
      gone = true;
      off?.();
      window.removeEventListener('focus', refresh);
    };
  }, [forget, refresh]);

  useCoreEvent(QUICK_SHOWN_EVENT, (payload) => {
    const edge = (payload as { edge?: Edge } | null)?.edge ?? 'top';
    setVisible(true);
    refresh();
    slideIn(contentRef.current, edge, reducedMotion());
  });
  useCoreEvent(QUICK_HIDDEN_EVENT, () => setVisible(false));

  return (
    <>
      <Backdrop theme={theme} variant="full" />
      <main
        ref={contentRef}
        // As in the main window: the terminal is a pane on the window's frame.
        className="relative h-full p-[var(--frame-gap)]"
        aria-label={t('quickTerminal.title')}
      >
        <h1 className="sr-only">{t('quickTerminal.title')}</h1>
        {unlocked && current ? (
          <QuickTerminal
            key={current.active ?? ''}
            visible={visible}
            onEnded={() => setVisible(false)}
          />
        ) : current ? (
          <QuickLocked />
        ) : (
          <div className={cn('flex h-full items-center justify-center', PANE)}>
            <Spinner />
          </div>
        )}
      </main>
      <AskHost />
      <AppContextMenu />
      <Toaster
        theme={theme.scheme}
        position="bottom-right"
        richColors
        closeButton
        style={TOAST_GLASS}
        toastOptions={{ className: 'font-sans glass rounded-[10px]! pr-10!' }}
      />
    </>
  );
}

/** The terminal: one local shell, started when the window shows without one. */
function QuickTerminal({ visible, onEnded }: { visible: boolean; onEnded: () => void }) {
  const quick = useQuickTerminal();
  const profiles = useProfiles();
  useAppearanceFollow();
  useTerminalKeymap();
  const tab = useApp((s) => s.tabs.find((x): x is TerminalTab => x.kind === 'terminal'));
  const profileId = quick.data?.settings.profileId ?? undefined;
  const ready = quick.isSuccess;

  // A shell when the window shows: the first time, and after the last one exited.
  useEffect(() => {
    if (!ready || !visible || tab) return;
    const profile = profileId ? profiles.profiles.find((p) => p.id === profileId) : undefined;
    const next: TerminalTab = {
      id: newId(),
      kind: 'terminal',
      title: profile?.name.trim() ? profile.name : 'Local',
      hostId: null,
      protocol: 'local',
      sessionId: null,
      status: 'connecting',
      unread: false,
      // The core falls back to the default profile if this one is gone.
      profileId,
    };
    useApp.getState().openTab(next);
  }, [ready, visible, tab, profileId, profiles]);

  // The shell exited: the window hides, and the next show starts another. (Not when the vault
  // locked: that ends it too, and the window then shows the lock.)
  const status = tab?.status;
  const tabId = tab?.id;
  const ended = useRef(onEnded);
  useLayoutEffect(() => {
    ended.current = onEnded;
  });
  useEffect(() => {
    if (status !== 'disconnected' || !tabId) return;
    let gone = false;
    void commands.vaultStatus().then((s: VaultStatus) => {
      if (gone || s.locked || !s.active) return;
      // Hidden from here on: no new shell until the window shows again.
      ended.current();
      useApp.getState().closeTab(tabId);
      void commands.quickTerminalHide().catch(() => undefined);
    });
    return () => {
      gone = true;
    };
  }, [status, tabId]);

  // The keyboard goes to the terminal as the window shows.
  useEffect(() => {
    if (!visible || !tabId) return;
    const frame = requestAnimationFrame(() => terminalRegistry.get(tabId)?.focus());
    return () => cancelAnimationFrame(frame);
  }, [visible, tabId]);

  return (
    <div className={cn('relative h-full', PANE)} data-quick-terminal>
      {tab ? <TerminalSlot id={tab.id} visible className="h-full" /> : null}
      <TerminalLayer />
    </div>
  );
}

/** The vault is locked: unlocking happens in the main window. */
function QuickLocked() {
  const { t } = useTranslation();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') void commands.quickTerminalHide().catch(() => undefined);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return (
    <div className={cn('flex h-full items-center justify-center overflow-y-auto', PANE)}>
      <EmptyState
        icon={<Lock />}
        title={t('quickTerminal.lockedTitle')}
        description={t('quickTerminal.locked')}
        action={
          <div className="flex gap-2">
            <Button
              variant="accent"
              autoFocus
              onClick={() => void commands.quickTerminalOpenMain().catch(() => undefined)}
            >
              {t('quickTerminal.unlock')}
            </Button>
            <Button
              variant="ghost"
              onClick={() => void commands.quickTerminalHide().catch(() => undefined)}
            >
              {t('quickTerminal.hide')}
            </Button>
          </div>
        }
      />
    </div>
  );
}

export function QuickApp() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <QuickRoot />
      </TooltipProvider>
    </QueryClientProvider>
  );
}
