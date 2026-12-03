// SPDX-License-Identifier: GPL-3.0-or-later
import { QueryClientProvider, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { Toaster, toast } from 'sonner';

import { Ambient } from '@/components/Ambient';
import { AppContextMenu } from '@/components/AppContextMenu';
import { AskHost } from '@/components/ask';
import { TooltipProvider } from '@/components/ui/controls';
import { Spinner } from '@/components/ui/controls';
import { autoSaveAll } from '@/features/editor/documents';
import { confirmUnsavedAll, guardWindowClose, resetEditorState } from '@/features/editor/lifecycle';
import { commands, errorMessage, onVaultLocked, type VaultStatus } from '@/lib/ipc';
import { useBreakpoint, useColorScheme, usePlatform } from '@/lib/platform';
import { queryClient, useSettings, useVaultEvents } from '@/lib/queries';
import { useApp } from '@/stores/app';

import { DEFAULT_SECURITY_SETTINGS, type SecuritySettings } from '../features/settings/security';
import {
  LockScreen,
  NewPasswordScreen,
  type LockScreenStart,
} from '../features/vault-lock/LockScreen';
import { useBlockBrowserShortcuts } from './browserKeys';
import { Shell } from './Shell';
import { WindowBar } from './TitleBar';

/** Applies theme, colour preset and platform attributes to the document root. */
function useDocumentTheme() {
  const theme = useApp((s) => s.theme);
  const preset = useApp((s) => s.preset);
  const animated = useApp((s) => s.animatedBackground);
  const scheme = useColorScheme(theme);
  const platform = usePlatform();
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = scheme;
    root.dataset.preset = preset;
    root.dataset.motion = animated ? 'on' : 'off';
    root.dataset.platform = platform.kind;
  }, [scheme, preset, animated, platform.kind]);
  return scheme;
}

/**
 * Locks the vault after inactivity and when the app goes to the background (mobile). Locking
 * on sleep and when the screen locks happens in the core (`sleep.rs`).
 */
function useAutoLock(enabled: boolean, lock: () => void) {
  const { settings } = useSettings<SecuritySettings>('security', DEFAULT_SECURITY_SETTINGS);
  const platform = usePlatform();
  const last = useRef(0);
  useEffect(() => {
    if (!enabled) return;
    last.current = Date.now();
    const bump = () => {
      last.current = Date.now();
    };
    const events = ['keydown', 'pointerdown', 'wheel', 'touchstart'] as const;
    events.forEach((e) => window.addEventListener(e, bump, { passive: true }));
    const timer = setInterval(() => {
      if (
        settings.autoLockMinutes > 0 &&
        Date.now() - last.current > settings.autoLockMinutes * 60_000
      )
        lock();
    }, 15_000);
    const onVisibility = () => {
      if (document.hidden && platform.mobile && settings.lockOnBackground) lock();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      events.forEach((e) => window.removeEventListener(e, bump));
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [enabled, lock, settings, platform.mobile]);
}

/** Plain toasts are frosted glass like the app's other floating layers. */
const TOAST_GLASS = {
  '--normal-bg': 'var(--glass-pop)',
  '--normal-border': 'var(--glass-border)',
  '--normal-text': 'var(--text)',
} as CSSProperties;

function Root() {
  const phone = useBreakpoint() === 'phone';
  const qc = useQueryClient();
  const scheme = useDocumentTheme();
  // Startup: the core opens the last vault by itself if it has auto-unlock (once per run).
  const initial = useQuery({ queryKey: ['vaultStatus'], queryFn: () => commands.vaultStartup() });
  const [status, setStatus] = useState<VaultStatus | null>(null);
  const current = status ?? initial.data ?? null;
  const unlocked = Boolean(current && !current.locked && current.active);
  useVaultEvents(unlocked);
  const sessionActive = useApp((s) => {
    const kind = s.tabs.find((t) => t.id === s.activeTab)?.kind;
    return kind === 'terminal' || kind === 'workspace' || kind === 'editor';
  });
  const [lockStart, setLockStart] = useState<LockScreenStart | null>(null);
  const shownVault = useRef<string | null>(null);

  const onStatus = useCallback(
    (s: VaultStatus) => {
      setStatus(s);
      // Locked, or another vault: nothing of the previous vault may stay in the UI.
      const switched = shownVault.current !== null && shownVault.current !== s.active;
      shownVault.current = s.locked ? null : s.active;
      if (s.locked || switched) {
        qc.removeQueries({
          predicate: (q) => q.queryKey[0] !== 'platform' && q.queryKey[0] !== 'vaultStatus',
        });
        useApp.setState({ tabs: [], activeTab: 'vault', selected: null, closedTabs: [] });
        resetEditorState();
      }
      if (!s.locked) void qc.invalidateQueries();
    },
    [qc],
  );
  // Locked by hand: auto-unlock stays off until another unlock method is used.
  // Locking by hand asks about unsaved files first; automatic locks do not wait.
  const lock = useCallback(() => {
    void confirmUnsavedAll().then((go) => {
      if (go) void commands.vaultLock('manual').then(onStatus);
    });
  }, [onStatus]);
  useEffect(() => guardWindowClose(), []);
  // Locked automatically (inactivity, background): auto-unlock reopens with one click. Auto
  // save gets a moment to save open files first; nothing else waits.
  const autoLock = useCallback(() => {
    void autoSaveAll('focus', 3000).then(() => commands.vaultLock('auto').then(onStatus));
  }, [onStatus]);
  const switchVault = useCallback(
    (name: string) => {
      void confirmUnsavedAll().then((go) => {
        if (!go) return;
        commands.vaultSelect(name).then(onStatus, (e: unknown) => toast.error(errorMessage(e)));
      });
    },
    [onStatus],
  );
  /** Locks the open vault, then shows the create, restore or pairing screen. */
  const startFlow = useCallback(
    (start: LockScreenStart) => {
      void confirmUnsavedAll().then((go) => {
        if (!go) return;
        void commands.vaultLock('auto').then((s) => {
          setLockStart(start);
          onStatus(s);
        });
      });
    },
    [onStatus],
  );
  const onLockScreen = useCallback(
    (s: VaultStatus) => {
      setLockStart(null);
      onStatus(s);
    },
    [onStatus],
  );
  useBlockBrowserShortcuts();
  useAutoLock(unlocked, autoLock);

  // The core locks the vault by itself when the computer wakes from sleep or the screen locks.
  useEffect(() => {
    if (!unlocked) return;
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    void onVaultLocked(() => {
      void commands.vaultStatus().then(onStatus);
    }).then((u) => {
      if (cancelled) u();
      else unlisten = u;
    });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [unlocked, onStatus]);

  // Blur the window content when it loses focus on mobile (app switcher privacy).
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    const on = () => setHidden(document.hidden);
    document.addEventListener('visibilitychange', on);
    return () => document.removeEventListener('visibilitychange', on);
  }, []);

  return (
    <>
      {/* Terminals sit on the full glow: the default Pulse terminal theme is see-through. */}
      <Ambient variant={unlocked && !sessionActive ? 'app' : 'full'} />
      <div className={hidden ? 'h-full blur-xl' : 'h-full'}>
        {current && unlocked && current.needsNewPassword ? (
          // Opened with a recovery code: a new master password comes first.
          <div className="flex h-full flex-col">
            <WindowBar />
            <div className="min-h-0 flex-1 overflow-y-auto">
              <NewPasswordScreen status={current} onChange={onStatus} />
            </div>
          </div>
        ) : current && unlocked ? (
          <Shell
            status={current}
            onStatus={onStatus}
            onLock={lock}
            onSwitchVault={switchVault}
            onVaultFlow={startFlow}
          />
        ) : (
          // Before unlock there is no Shell, but the window must still be movable and
          // closable (decorations are off), so the bare title bar is shown.
          <div className="flex h-full flex-col">
            <WindowBar />
            <div className="min-h-0 flex-1 overflow-y-auto">
              {current ? (
                <LockScreen
                  key={lockStart ?? 'lock'}
                  status={current}
                  onChange={onLockScreen}
                  start={lockStart}
                />
              ) : (
                <div className="flex h-full items-center justify-center">
                  <Spinner />
                </div>
              )}
            </div>
          </div>
        )}
      </div>
      <AskHost />
      <AppContextMenu />
      <Toaster
        theme={scheme}
        // Phones: at the top, clear of the floating tab bar and the on-screen keyboard.
        position={phone ? 'top-center' : 'bottom-right'}
        richColors
        closeButton
        style={TOAST_GLASS}
        toastOptions={{ className: 'font-sans glass rounded-[16px]!' }}
      />
    </>
  );
}

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <Root />
      </TooltipProvider>
    </QueryClientProvider>
  );
}
