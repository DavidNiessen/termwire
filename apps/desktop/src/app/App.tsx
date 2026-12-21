// SPDX-License-Identifier: GPL-3.0-or-later
import { QueryClientProvider, useQuery, useQueryClient } from '@tanstack/react-query';
import { listen } from '@tauri-apps/api/event';
import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { Toaster, toast } from 'sonner';

import { AppContextMenu } from '@/components/AppContextMenu';
import { AskHost } from '@/components/ask';
import { TooltipProvider } from '@/components/ui/controls';
import { Spinner } from '@/components/ui/controls';
import { commands, errorMessage, onVaultLocked, type VaultStatus } from '@/lib/ipc';
import { useApplyTheme } from '@/features/appearance/apply';
import { Backdrop } from '@/features/appearance/background/Backdrop';
import { useBreakpoint, usePlatform } from '@/lib/platform';
import { queryClient, useSettings, useVaultEvents } from '@/lib/queries';
import { clearTabs, useApp } from '@/stores/app';

import { QUICK_ACTIVITY_EVENT } from '../features/quick/status';
import { DEFAULT_SECURITY_SETTINGS, type SecuritySettings } from '../features/settings/security';
import {
  LockScreen,
  NewPasswordScreen,
  type LockScreenStart,
} from '../features/vault-lock/LockScreen';
import { useBlockBrowserShortcuts } from './browserKeys';
import type * as EditorHooksModule from './editorHooks';
import type * as ShellModuleNs from './Shell';
import { WindowBar } from './WindowControls';

type EditorHooks = typeof EditorHooksModule;
type ShellModule = typeof ShellModuleNs;

/** The editor's hooks, once the unlocked app has loaded (no file can be open before). */
let editor: EditorHooks | null = null;
let loading: Promise<ShellModule> | null = null;
/** The unlocked app, once loaded. */
let shellModule: ShellModule | null = null;

/**
 * Loads the unlocked app: the shell with its views, terminals and editor. It is a chunk of its
 * own, so the first screen (the lock screen, or a spinner while the vault opens) does not wait
 * for all of it; it starts loading as soon as that screen is up.
 */
function loadShell(): Promise<ShellModule> {
  loading ??= Promise.all([
    import('./Shell'),
    import('./editorHooks').then((m) => {
      editor = m;
    }),
  ]).then(([m]) => (shellModule = m));
  return loading;
}

/** Applies the theme and platform attributes to the document root; returns the scheme. */
function useDocumentTheme() {
  const theme = useApplyTheme();
  const platform = usePlatform();
  useEffect(() => {
    document.documentElement.dataset.platform = platform.kind;
  }, [platform.kind]);
  return theme;
}

/**
 * Locks the vault after inactivity and when the app goes to the background (mobile). Locking
 * on sleep and when the screen locks happens in the core (`sleep.rs`). Use of the quick
 * terminal's window counts as activity.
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
    // Typing in the quick terminal's window is activity too.
    let offQuick: (() => void) | undefined;
    let gone = false;
    if (!platform.mobile) {
      void listen(QUICK_ACTIVITY_EVENT, bump).then((u) => {
        if (gone) u();
        else offQuick = u;
      });
    }
    return () => {
      gone = true;
      offQuick?.();
      events.forEach((e) => window.removeEventListener(e, bump));
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [enabled, lock, settings, platform.mobile]);
}

/** Saves the terminals' output that changed since it was saved (before locking, closing). */
function saveTerminalLogs(): Promise<void> {
  return editor?.flushTerminalLogs() ?? Promise.resolve();
}

/**
 * Asks about unsaved files (resolves `true` to go on, once the terminals' output is saved
 * too).
 */
function confirmUnsaved(): Promise<boolean> {
  return (editor?.confirmUnsavedAll() ?? Promise.resolve(true)).then((go) =>
    go ? saveTerminalLogs().then(() => true) : false,
  );
}

/**
 * Plain toasts are frosted glass like the app's other floating layers; success, info, warning
 * and error ones are the same glass with a touch of the theme's status colour, in which their
 * text is set (the theme keeps it readable on such a tint).
 */
const statusToast = (kind: 'success' | 'info' | 'warning' | 'error', token: string) => ({
  [`--${kind}-bg`]: `color-mix(in oklab, var(--glass-pop), var(${token}) 8%)`,
  [`--${kind}-border`]: `color-mix(in oklab, var(${token}) 35%, transparent)`,
  [`--${kind}-text`]: `var(${token})`,
});

const TOAST_GLASS = {
  '--normal-bg': 'var(--glass-pop)',
  '--normal-bg-hover': 'var(--surface-4)',
  '--normal-border': 'var(--glass-border)',
  '--normal-border-hover': 'var(--border-strong)',
  '--normal-text': 'var(--text)',
  ...statusToast('success', '--success'),
  ...statusToast('info', '--info'),
  ...statusToast('warning', '--warning'),
  ...statusToast('error', '--danger'),
  // The close button inside the toast, at the end of its first line, rather than over its
  // rounded corner, half outside it, at the start.
  '--toast-close-button-start': 'unset',
  '--toast-close-button-end': '10px',
  '--toast-close-button-transform': 'translateY(16px)',
} as CSSProperties;

function Root() {
  const phone = useBreakpoint() === 'phone';
  const qc = useQueryClient();
  const theme = useDocumentTheme();
  const scheme = theme.scheme;
  // Startup: the core opens the last vault by itself if it has auto-unlock (once per run).
  const initial = useQuery({ queryKey: ['vaultStatus'], queryFn: () => commands.vaultStartup() });
  const [status, setStatus] = useState<VaultStatus | null>(null);
  const [shell, setShell] = useState(shellModule);
  const current = status ?? initial.data ?? null;
  const unlocked = Boolean(current && !current.locked && current.active);
  useVaultEvents(unlocked);
  const sessionActive = useApp((s) => {
    const kind = s.tabs.find((t) => t.id === s.activeTab)?.kind;
    return kind === 'terminal' || kind === 'workspace' || kind === 'editor';
  });
  const [lockStart, setLockStart] = useState<LockScreenStart | null>(null);
  // The vault whose content the UI shows (`null` while locked). It follows every status shown,
  // the startup one too (auto-unlock), so that a later switch to another vault is noticed.
  const shownVault = useRef<string | null>(null);
  useEffect(() => {
    if (current) shownVault.current = current.locked ? null : current.active;
  }, [current]);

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
        clearTabs();
        editor?.resetEditorState();
      }
      if (!s.locked) void qc.invalidateQueries();
    },
    [qc],
  );
  // Locked by hand: auto-unlock stays off until another unlock method is used.
  // Locking by hand asks about unsaved files first; automatic locks do not wait.
  const lock = useCallback(() => {
    void confirmUnsaved().then((go) => {
      if (go) {
        commands.vaultLock('manual').then(onStatus, (e: unknown) => toast.error(errorMessage(e)));
      }
    });
  }, [onStatus]);
  // Once the first screen is up: the unlocked app loads, and from then on closing the window
  // asks about unsaved files.
  useEffect(() => {
    let off: (() => void) | undefined;
    let gone = false;
    const timer = setTimeout(() => {
      void loadShell().then((m) => {
        if (gone) return;
        setShell(m);
        off = editor?.guardWindowClose(saveTerminalLogs);
      });
    });
    return () => {
      gone = true;
      clearTimeout(timer);
      off?.();
    };
  }, []);
  // Locked automatically (inactivity, background): auto-unlock reopens with one click. Auto
  // save gets a moment to save open files first, the terminals their output; nothing else
  // waits. A save that fails does not keep the vault open.
  const autoLock = useCallback(() => {
    void Promise.all([
      (editor?.autoSaveAll('focus', 3000) ?? Promise.resolve()).catch(() => undefined),
      saveTerminalLogs().catch(() => undefined),
    ])
      .then(() => commands.vaultLock('auto'))
      .then(onStatus, (e: unknown) => toast.error(errorMessage(e)));
  }, [onStatus]);
  const switchVault = useCallback(
    (name: string) => {
      void confirmUnsaved().then((go) => {
        if (!go) return;
        commands.vaultSelect(name).then(onStatus, (e: unknown) => toast.error(errorMessage(e)));
      });
    },
    [onStatus],
  );
  /** Locks the open vault, then shows the create, restore or pairing screen. */
  const startFlow = useCallback(
    (start: LockScreenStart) => {
      void confirmUnsaved().then((go) => {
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
      <Backdrop theme={theme} variant={unlocked && !sessionActive ? 'app' : 'full'} />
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
          shell ? (
            <shell.Shell
              status={current}
              onStatus={onStatus}
              onLock={lock}
              onSwitchVault={switchVault}
              onVaultFlow={startFlow}
            />
          ) : (
            <Loading />
          )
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
        // Room at the end for the close button.
        toastOptions={{ className: 'font-sans glass rounded-[10px]! pr-10!' }}
      />
    </>
  );
}

/** The bare title bar and a spinner (while the vault or the app loads). */
function Loading() {
  return (
    <div className="flex h-full flex-col">
      <WindowBar />
      <div className="flex min-h-0 flex-1 items-center justify-center">
        <Spinner />
      </div>
    </div>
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
