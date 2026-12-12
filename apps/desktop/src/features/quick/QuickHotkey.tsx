// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The quick terminal's system-wide shortcut: Settings → Shortcuts → Quick terminal records it
 * and resets it to the platform's default; the guide's quick terminal chapter offers the same
 * rows. The settings are the core's (device-local, outside the vault: the shortcut works before
 * unlocking); see `src-tauri/src/quick`.
 */
import { useQueryClient } from '@tanstack/react-query';
import { writeText } from '@tauri-apps/plugin-clipboard-manager';
import { Copy, RotateCcw, X } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Kbd } from '@/components/ui/controls';
import { Card, Row } from '@/components/ui/misc';
import { commands, errorMessage } from '@/lib/ipc';
import type { HotkeyChoice, HotkeyProblem } from '@/lib/ipc/bindings';
import { usePlatform } from '@/lib/platform';

import { useKeymap } from '../palette/shortcuts';
import { checkHotkey, hotkeyCaps, hotkeyFromEvent, shadowedShortcuts } from './hotkey';
import {
  QUICK_STATUS_KEY,
  useQuickAvailable,
  useQuickTerminal,
  type QuickTerminalSettings,
  type QuickTerminalStatus,
} from './status';

/** The `Card` id of Settings → Shortcuts → Quick terminal (see `openSettings`). */
export const QUICK_HOTKEY_CARD = 'quick-terminal-shortcut';

export type DesktopKind = 'macos' | 'windows' | 'linux';

export function desktopKind(kind: string): DesktopKind {
  return kind === 'macos' || kind === 'windows' ? kind : 'linux';
}

/** The name of the ⌘ / Windows / Super key on `kind`. */
function superName(kind: DesktopKind): string {
  return kind === 'macos' ? '⌘' : kind === 'windows' ? 'Win' : 'Super';
}

/** A hotkey as read out and shown in text: `⌃⇧Space`, `Ctrl+Space`. */
export function hotkeyWords(hotkey: string, kind: DesktopKind): string {
  return hotkeyCaps(hotkey, kind).join(kind === 'macos' ? '' : '+');
}

/**
 * Saves quick terminal settings: a change shows at once and the core's answer replaces it.
 * `rejected` is the shortcut the core refused on the last save, if any.
 */
export function useQuickSave(data: QuickTerminalStatus | undefined) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [rejected, setRejected] = useState<QuickTerminalStatus['rejected']>(null);
  const save = (patch: Partial<QuickTerminalSettings>) => {
    const current = qc.getQueryData<QuickTerminalStatus>(QUICK_STATUS_KEY) ?? data;
    if (!current) return;
    const next = { ...current.settings, ...patch };
    // Until the core answers, show the keys the choice stands for.
    const hotkey =
      next.hotkey.kind === 'default'
        ? current.defaultHotkey
        : next.hotkey.kind === 'custom'
          ? next.hotkey.keys
          : null;
    qc.setQueryData<QuickTerminalStatus>(QUICK_STATUS_KEY, { ...current, settings: next, hotkey });
    setRejected(null);
    commands
      .quickTerminalSave(next)
      .then((s) => {
        qc.setQueryData(QUICK_STATUS_KEY, s);
        setRejected(s.rejected);
      })
      .catch((e: unknown) => {
        toast.error(t('quickTerminal.failed', { error: errorMessage(e) }));
        void qc.invalidateQueries({ queryKey: QUICK_STATUS_KEY });
      });
  };
  return { save, rejected };
}

/**
 * Settings → Shortcuts → Quick terminal: the shortcut that shows and hides it, with recording
 * and reset to default (or, on Wayland, how to bind it in the desktop's settings).
 */
export function QuickHotkeyCard() {
  const { t } = useTranslation();
  const platform = usePlatform();
  const available = useQuickAvailable();
  const status = useQuickTerminal(available);
  const { save, rejected } = useQuickSave(status.data);
  if (!available || !status.data?.supported) return null;
  const data = status.data;
  return (
    <Card id={QUICK_HOTKEY_CARD} title={t('quickTerminal.title')}>
      <QuickHotkeyEditor
        data={data}
        kind={desktopKind(platform.kind)}
        save={save}
        rejected={rejected}
      />
      {data.settings.enabled ? null : (
        <p className="text-muted mb-1 flex flex-wrap items-center gap-x-2 text-[13px]">
          {t('quickTerminal.offHere')}
          <Button size="sm" variant="ghost" onClick={() => save({ enabled: true })}>
            {t('quickTerminal.turnOn')}
          </Button>
        </p>
      )}
    </Card>
  );
}

/** The shortcut's rows: its recorder, or on Wayland the command to bind in the desktop. */
export function QuickHotkeyEditor({
  data,
  kind,
  save,
  rejected,
}: {
  data: QuickTerminalStatus;
  kind: DesktopKind;
  save: (patch: Partial<QuickTerminalSettings>) => void;
  rejected: QuickTerminalStatus['rejected'];
}) {
  return data.hotkeys === 'wayland' ? (
    <WaylandHelp command={data.toggleCommand} />
  ) : (
    <HotkeyRow
      kind={kind}
      data={data}
      rejected={rejected}
      onChange={(hotkey) => save({ hotkey })}
    />
  );
}

/** Why the shortcut does not work, in words; `null` when it does (or there is none). */
export function useHotkeyProblem(
  data: QuickTerminalStatus,
  kind: DesktopKind,
  extra: { hotkey: string; problem: HotkeyProblem } | null = null,
): string | null {
  const { t } = useTranslation();
  const shown =
    extra ??
    (data.settings.enabled && data.hotkey && data.problem
      ? { hotkey: data.hotkey, problem: data.problem }
      : null);
  return shown
    ? t(`quickTerminal.problem.${shown.problem}`, {
        hotkey: hotkeyWords(shown.hotkey, kind),
        super: superName(kind),
      })
    : null;
}

/** The shortcut's key caps, or "Not set". */
export function HotkeyKeys({ hotkey, kind }: { hotkey: string | null; kind: DesktopKind }) {
  const { t } = useTranslation();
  return hotkey ? (
    <span
      className="flex gap-1"
      data-quick-hotkey={hotkey}
      aria-label={t('quickTerminal.hotkeyIs', { keys: hotkeyCaps(hotkey, kind).join(' ') })}
    >
      {hotkeyCaps(hotkey, kind).map((k, i) => (
        <Kbd key={`${k}-${String(i)}`}>{k}</Kbd>
      ))}
    </span>
  ) : (
    <span className="text-subtle text-[12px]" data-quick-hotkey="">
      {t('quickTerminal.notSet')}
    </span>
  );
}

/** The hotkey and its recorder, with what keeps it from working. */
function HotkeyRow({
  kind,
  data,
  rejected,
  onChange,
}: {
  kind: DesktopKind;
  data: QuickTerminalStatus;
  rejected: QuickTerminalStatus['rejected'];
  onChange: (hotkey: HotkeyChoice) => void;
}) {
  const { t } = useTranslation();
  const apple = kind === 'macos';
  const hotkey = data.hotkey;
  const isDefault = data.settings.hotkey.kind === 'default';
  const [recording, setRecording] = useState(false);
  /** A key press that cannot be the hotkey (checked here, before saving). */
  const [refused, setRefused] = useState<{ hotkey: string; problem: HotkeyProblem } | null>(null);
  const keymap = useKeymap((s) => s.keymap);
  const errorId = useId();
  const recordRef = useRef<HTMLButtonElement>(null);
  const shadowed = hotkey && data.registered ? shadowedShortcuts(hotkey, keymap, apple) : [];
  const message = useHotkeyProblem(data, kind, refused ?? rejected);
  const resetTitle = t('quickTerminal.resetTo', { keys: hotkeyWords(data.defaultHotkey, kind) });
  return (
    <>
      <Row
        label={t('quickTerminal.hotkey')}
        description={t('quickTerminal.hotkeyHint', { super: superName(kind) })}
      >
        <span className="flex flex-wrap items-center justify-end gap-1.5">
          {recording ? (
            <HotkeyRecorder
              describedBy={message ? errorId : undefined}
              onCancel={() => {
                setRecording(false);
                // Back to the button the recording started from.
                setTimeout(() => recordRef.current?.focus());
              }}
              onRecord={(text) => {
                setRecording(false);
                setTimeout(() => recordRef.current?.focus());
                const why = checkHotkey(text, apple);
                if (why) {
                  setRefused({ hotkey: text, problem: why });
                  return;
                }
                setRefused(null);
                if (text !== hotkey) onChange({ kind: 'custom', keys: text });
              }}
            />
          ) : (
            <HotkeyKeys hotkey={hotkey} kind={kind} />
          )}
          {recording ? null : (
            <Button
              ref={recordRef}
              size="sm"
              onClick={() => {
                setRefused(null);
                setRecording(true);
              }}
            >
              {hotkey ? t('quickTerminal.change') : t('quickTerminal.record')}
            </Button>
          )}
          {hotkey && !recording ? (
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={t('quickTerminal.clear')}
              title={t('quickTerminal.clear')}
              onClick={() => {
                setRefused(null);
                onChange({ kind: 'none' });
              }}
            >
              <X className="size-3.5" />
            </Button>
          ) : null}
          {isDefault || recording ? null : (
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={resetTitle}
              title={resetTitle}
              data-quick-reset
              onClick={() => {
                setRefused(null);
                onChange({ kind: 'default' });
              }}
            >
              <RotateCcw className="size-3.5" />
            </Button>
          )}
        </span>
      </Row>
      {message ? (
        <p id={errorId} role="alert" className="text-danger mb-2 text-[13px]">
          {message}
        </p>
      ) : null}
      {shadowed.length > 0 ? (
        <p className="text-warning mb-2 text-[13px]">
          {t('quickTerminal.shadowed', {
            actions: shadowed.map((id) => t(`shortcuts.${id}`)).join(', '),
          })}
        </p>
      ) : null}
    </>
  );
}

/** Records the next key combination pressed while it has the focus. */
function HotkeyRecorder({
  onRecord,
  onCancel,
  describedBy,
}: {
  onRecord: (hotkey: string) => void;
  onCancel: () => void;
  describedBy: string | undefined;
}) {
  const { t } = useTranslation();
  const setKeymapRecording = useKeymap((s) => s.setRecording);
  // The app's own shortcuts stay quiet while keys are recorded.
  useEffect(() => () => setKeymapRecording(false), [setKeymapRecording]);
  return (
    <input
      autoFocus
      readOnly
      aria-label={t('quickTerminal.recording')}
      aria-describedby={describedBy}
      placeholder={t('quickTerminal.press')}
      onFocus={() => setKeymapRecording(true)}
      onBlur={() => {
        setKeymapRecording(false);
        onCancel();
      }}
      onKeyDown={(e) => {
        e.preventDefault();
        e.stopPropagation();
        const bare = !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey;
        if (e.key === 'Escape' && bare) {
          onCancel();
          return;
        }
        // Tab alone leaves the field, as everywhere else.
        if (e.key === 'Tab' && bare) {
          onCancel();
          return;
        }
        const hotkey = hotkeyFromEvent(e.nativeEvent);
        if (hotkey) onRecord(hotkey);
      }}
      className="bg-surface-3 border-accent text-text h-8 w-44 rounded-[var(--radius-tab)] border px-2 text-[12px] outline-none"
    />
  );
}

/** Wayland: the desktop's own shortcut settings run `termwire --toggle-quick`. */
function WaylandHelp({ command }: { command: string }) {
  const { t } = useTranslation();
  return (
    <div className="border-border my-2 rounded-[var(--radius-card)] border p-3" data-quick-wayland>
      <p className="text-[13px] font-medium">{t('quickTerminal.waylandTitle')}</p>
      <p className="text-muted mt-1 mb-2 text-[13px]">{t('quickTerminal.wayland')}</p>
      <div className="relative">
        <pre className="bg-surface-1 overflow-x-auto rounded-[var(--radius-control)] p-3 pr-11 font-mono text-xs whitespace-pre select-text">
          {command}
        </pre>
        <Button
          size="icon"
          variant="ghost"
          className="absolute top-1.5 right-1.5"
          aria-label={t('quickTerminal.copy')}
          title={t('quickTerminal.copy')}
          onClick={() => {
            writeText(command)
              .then(() => toast.success(t('quickTerminal.copied')))
              .catch((e: unknown) => toast.error(errorMessage(e)));
          }}
        >
          <Copy className="size-4" />
        </Button>
      </div>
    </div>
  );
}
