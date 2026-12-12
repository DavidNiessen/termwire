// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Settings → Terminal → Quick terminal: switch it on, record its system-wide hotkey and choose
 * the screen it appears on. Where on that screen, and how large, the user sets on the window
 * itself (its grab bar and edges); this card can only forget that again. The settings are the core's (device-local, outside the vault: the hotkey
 * works before unlocking); see `src-tauri/src/quick`.
 */
import { useQueryClient } from '@tanstack/react-query';
import { writeText } from '@tauri-apps/plugin-clipboard-manager';
import { openUrl } from '@tauri-apps/plugin-opener';
import { Copy, X } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Kbd, Select, Switch } from '@/components/ui/controls';
import { Card, Row } from '@/components/ui/misc';
import { commands, errorMessage } from '@/lib/ipc';
import type { HotkeyProblem, QuickTerminalScreen } from '@/lib/ipc/bindings';
import { usePlatform } from '@/lib/platform';

import { useKeymap } from '../palette/shortcuts';
import { useProfiles, visibleProfiles } from '../terminal/profiles';
import { checkHotkey, hotkeyCaps, hotkeyFromEvent, shadowedShortcuts } from './hotkey';
import {
  QUICK_STATUS_KEY,
  useQuickAvailable,
  useQuickTerminal,
  type QuickTerminalSettings,
  type QuickTerminalStatus,
} from './status';

const GUIDE_URL = 'https://termwire.niessen.dev/guide/quick-terminal';
const SCREENS: QuickTerminalScreen[] = ['last', 'cursor', 'primary'];

type DesktopKind = 'macos' | 'windows' | 'linux';

/** The name of the ⌘ / Windows / Super key on `kind`. */
function superName(kind: DesktopKind): string {
  return kind === 'macos' ? '⌘' : kind === 'windows' ? 'Win' : 'Super';
}

/**
 * Saves quick terminal settings: a change shows at once and the core's answer replaces it.
 * `rejected` is the shortcut the core refused on the last save, if any.
 */
function useQuickSave(data: QuickTerminalStatus | undefined) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [rejected, setRejected] = useState<QuickTerminalStatus['rejected']>(null);
  const save = (patch: Partial<QuickTerminalSettings>) => {
    const current = qc.getQueryData<QuickTerminalStatus>(QUICK_STATUS_KEY) ?? data;
    if (!current) return;
    const next = { ...current.settings, ...patch };
    qc.setQueryData<QuickTerminalStatus>(QUICK_STATUS_KEY, { ...current, settings: next });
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

function desktopKind(kind: string): DesktopKind {
  return kind === 'macos' || kind === 'windows' ? kind : 'linux';
}

export function QuickTerminalCard() {
  const { t } = useTranslation();
  const platform = usePlatform();
  const available = useQuickAvailable();
  const status = useQuickTerminal(available);
  const { save, rejected } = useQuickSave(status.data);
  if (!available || !status.data?.supported) return null;
  const data = status.data;
  const settings = data.settings;

  return (
    <Card
      id="quick-terminal"
      title={t('quickTerminal.title')}
      actions={
        <Button size="sm" variant="ghost" onClick={() => void openUrl(GUIDE_URL)}>
          {t('quickTerminal.learnMore')}
        </Button>
      }
    >
      <p className="text-muted mb-2 text-[13px]">{t('quickTerminal.intro')}</p>
      <SetupRows data={data} kind={desktopKind(platform.kind)} save={save} rejected={rejected} />
      {settings.enabled ? (
        <>
          <Row
            label={t('quickTerminal.screen')}
            description={data.compositorPlaces ? t('quickTerminal.screenWayland') : undefined}
          >
            {data.compositorPlaces ? null : (
              <Select
                aria-label={t('quickTerminal.screen')}
                value={settings.screen}
                onChange={(e) => save({ screen: e.target.value as QuickTerminalScreen })}
                className="w-64"
              >
                {SCREENS.map((s) => (
                  <option key={s} value={s}>
                    {t(`quickTerminal.screens.${s}`)}
                  </option>
                ))}
              </Select>
            )}
          </Row>
          <PlaceRow placed={data.placed} wayland={data.compositorPlaces} />
          <Row
            label={t('quickTerminal.hideOnBlur')}
            description={t('quickTerminal.hideOnBlurHint')}
          >
            <Switch
              label={t('quickTerminal.hideOnBlur')}
              checked={settings.hideOnBlur}
              onCheckedChange={(hideOnBlur) => save({ hideOnBlur })}
            />
          </Row>
          <ProfileRow
            profileId={settings.profileId}
            onChange={(profileId) => save({ profileId })}
          />
        </>
      ) : null}
    </Card>
  );
}

/**
 * Turning the quick terminal on and giving it a shortcut: the first rows of the settings card,
 * and what the guide's quick terminal chapter offers.
 */
export function QuickTerminalSetup() {
  const platform = usePlatform();
  const available = useQuickAvailable();
  const status = useQuickTerminal(available);
  const { save, rejected } = useQuickSave(status.data);
  if (!available || !status.data?.supported) return null;
  return (
    <SetupRows
      data={status.data}
      kind={desktopKind(platform.kind)}
      save={save}
      rejected={rejected}
    />
  );
}

/** The switch, and once it is on, the shortcut (or how to set one on Wayland). */
function SetupRows({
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
  const { t } = useTranslation();
  const settings = data.settings;
  return (
    <>
      <Row label={t('quickTerminal.enable')} description={t('quickTerminal.enableHint')}>
        <Switch
          label={t('quickTerminal.enable')}
          checked={settings.enabled}
          onCheckedChange={(enabled) => save({ enabled })}
        />
      </Row>
      {settings.enabled ? (
        data.hotkeys === 'wayland' ? (
          <WaylandHelp command={data.toggleCommand} />
        ) : (
          <HotkeyRow
            kind={kind}
            hotkey={settings.hotkey}
            registered={data.registered}
            problem={data.problem}
            rejected={rejected}
            onChange={(hotkey) => save({ hotkey })}
          />
        )
      ) : null}
    </>
  );
}

/** The hotkey and its recorder, with what keeps it from working. */
function HotkeyRow({
  kind,
  hotkey,
  registered,
  problem,
  rejected,
  onChange,
}: {
  kind: DesktopKind;
  hotkey: string | null;
  registered: boolean;
  problem: HotkeyProblem | null;
  rejected: QuickTerminalStatus['rejected'];
  onChange: (hotkey: string | null) => void;
}) {
  const { t } = useTranslation();
  const apple = kind === 'macos';
  const [recording, setRecording] = useState(false);
  /** A key press that cannot be the hotkey (checked here, before saving). */
  const [refused, setRefused] = useState<{ hotkey: string; problem: HotkeyProblem } | null>(null);
  const keymap = useKeymap((s) => s.keymap);
  const errorId = useId();
  const recordRef = useRef<HTMLButtonElement>(null);
  const shadowed = hotkey && registered ? shadowedShortcuts(hotkey, keymap, apple) : [];
  const shownProblem = refused ?? rejected ?? (hotkey && problem ? { hotkey, problem } : null);
  const message = shownProblem
    ? t(`quickTerminal.problem.${shownProblem.problem}`, {
        hotkey: hotkeyCaps(shownProblem.hotkey, kind).join(apple ? '' : '+'),
        super: superName(kind),
      })
    : null;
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
                if (text !== hotkey) onChange(text);
              }}
            />
          ) : hotkey ? (
            <span
              className="flex gap-1"
              data-quick-hotkey={hotkey}
              aria-label={t('quickTerminal.hotkeyIs', {
                keys: hotkeyCaps(hotkey, kind).join(' '),
              })}
            >
              {hotkeyCaps(hotkey, kind).map((k, i) => (
                <Kbd key={`${k}-${String(i)}`}>{k}</Kbd>
              ))}
            </span>
          ) : (
            <span className="text-subtle text-[12px]">{t('quickTerminal.notSet')}</span>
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
                onChange(null);
              }}
            >
              <X className="size-3.5" />
            </Button>
          ) : null}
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

/** Moving and resizing happen on the window; this only says so, and can start over. */
function PlaceRow({ placed, wayland }: { placed: boolean; wayland: boolean }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  return (
    <Row
      label={t('quickTerminal.place')}
      description={wayland ? t('quickTerminal.placeHintWayland') : t('quickTerminal.placeHint')}
    >
      <Button
        size="sm"
        variant="ghost"
        disabled={!placed}
        onClick={() => {
          commands
            .quickTerminalResetPlacement()
            .then(() => qc.invalidateQueries({ queryKey: QUICK_STATUS_KEY }))
            .catch((e: unknown) =>
              toast.error(t('quickTerminal.failed', { error: errorMessage(e) })),
            );
        }}
      >
        {t('quickTerminal.resetPlace')}
      </Button>
    </Row>
  );
}

/** The terminal profile the quick terminal's shell starts with. */
function ProfileRow({
  profileId,
  onChange,
}: {
  profileId: string | null;
  onChange: (id: string | null) => void;
}) {
  const { t } = useTranslation();
  const profiles = visibleProfiles(useProfiles());
  const known = profileId !== null && profiles.some((p) => p.id === profileId);
  return (
    <Row label={t('quickTerminal.profile')} description={t('quickTerminal.profileHint')}>
      <Select
        aria-label={t('quickTerminal.profile')}
        value={known ? profileId : ''}
        onChange={(e) => onChange(e.target.value || null)}
        className="w-64"
      >
        <option value="">{t('quickTerminal.defaultProfile')}</option>
        {profiles.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </Select>
    </Row>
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
