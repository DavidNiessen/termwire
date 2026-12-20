// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Settings → Shortcuts: the quick terminal's system-wide shortcut, the leader key, and every key
 * binding, with recording (single keys and sequences) and conflicts.
 */
import { Plus, RotateCcw, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { NumberInput } from '@/components/ui/input';
import { Card, Row } from '@/components/ui/misc';
import { cn } from '@/lib/cn';
import { formatShortcut, usePlatform } from '@/lib/platform';
import { useSettings } from '@/lib/queries';
import { KeyCaps } from '@/features/palette/KeyCaps';
import {
  DEFAULT_LEADER,
  LEADER,
  LEADER_DOC,
  MAX_CHORDS,
  SEQUENCE_TIMEOUT,
  SHORTCUTS,
  SHORTCUTS_DOC,
  SHORTCUT_GROUPS,
  bindingChords,
  bindingFromEvent,
  canonicalBinding,
  defaultBindings,
  conflicts,
  expandLeader,
  intellijTakes,
  leaderSettings,
  sameBinding,
  useKeymap,
  usesLeader,
  validLeader,
  type LeaderSettings,
  type ShortcutId,
  type ShortcutOverrides,
} from '@/features/palette/shortcuts';
import { useEditorSettings } from '@/features/editor/settings';
import { QuickHotkeyCard } from '@/features/quick/QuickHotkey';
import { bindingIsShellKey } from '@/features/terminal/shellKeys';

/** How long recording waits for the next key of a sequence before it keeps what it has. */
const RECORD_PAUSE_MIN = 1000;

/**
 * Records the keys pressed while it has focus: one key combination, or with `sequence` up to
 * `MAX_CHORDS` of them one after the other (it keeps them once no key follows for a moment, at
 * the last one, or when the field loses focus; Esc cancels). The leader key, pressed first, records as `Leader`. With `accept`, keys it
 * rejects are not recorded and `rejected` explains why.
 */
function ShortcutRecorder({
  onRecord,
  onCancel,
  sequence = false,
  accept,
  rejected,
  label,
}: {
  onRecord: (binding: string) => void;
  onCancel: () => void;
  sequence?: boolean;
  accept?: (binding: string) => boolean;
  rejected?: string;
  label?: string;
}) {
  const { t } = useTranslation();
  const platform = usePlatform();
  const apple = useKeymap((s) => s.apple);
  const leader = useKeymap((s) => s.leader);
  const setKeymapRecording = useKeymap((s) => s.setRecording);
  /** Whether this field has app shortcuts paused (`useKeymap`'s `recording`) while it records. */
  const pausing = useRef(false);
  const setRecording = (on: boolean) => {
    pausing.current = on;
    setKeymapRecording(on);
  };
  const [chords, setChords] = useState<string[]>([]);
  const [error, setError] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const done = useRef(false);
  /** `chords`, for the handlers (set before the state is). */
  const recorded = useRef<string[]>([]);
  const stop = () => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  };
  // Taken away while recording (the vault locking, a closed dialog), the field gives the app
  // its shortcuts back: no blur comes then.
  useEffect(() => {
    if (pausing.current) setKeymapRecording(true);
    return () => {
      stop();
      if (pausing.current) setKeymapRecording(false);
    };
  }, [setKeymapRecording]);
  const finish = (list: string[]) => {
    stop();
    if (done.current) return;
    done.current = true;
    setRecording(false);
    // The leader alone is no `Leader …` binding: it is the key itself.
    onRecord(list.length === 1 && list[0] === LEADER ? leader.key : list.join(' '));
  };
  const shown = chords
    .map((c) => (c === LEADER ? t('shortcuts.leaderKey') : formatShortcut(platform, c)))
    .join(' › ');
  const prompt =
    label ?? (sequence ? t('settings.shortcutPressSequence') : t('settings.shortcutPress'));
  return (
    <span className="flex flex-col items-end gap-1">
      <input
        autoFocus
        readOnly
        aria-label={prompt}
        aria-invalid={error || undefined}
        placeholder={t('settings.shortcutPress')}
        title={prompt}
        value={shown}
        onFocus={() => setRecording(true)}
        onBlur={() => {
          // Leaving the field keeps the keys pressed so far (a click elsewhere, right after
          // pressing them), like the pause after the last one.
          if (recorded.current.length > 0) {
            finish(recorded.current);
            return;
          }
          stop();
          if (done.current) return;
          done.current = true;
          setRecording(false);
          onCancel();
        }}
        onKeyDown={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (e.repeat || done.current) return;
          if (e.key === 'Escape' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
            stop();
            done.current = true;
            setRecording(false);
            onCancel();
            return;
          }
          const binding = bindingFromEvent(e.nativeEvent, apple);
          if (!binding) return;
          if (accept && !accept(binding)) {
            setError(true);
            return;
          }
          setError(false);
          const chord =
            sequence &&
            recorded.current.length === 0 &&
            leader.key &&
            sameBinding(binding, leader.key, apple)
              ? LEADER
              : binding;
          const next = [...recorded.current, chord];
          if (!sequence || next.length >= MAX_CHORDS) {
            finish(next);
            return;
          }
          recorded.current = next;
          setChords(next);
          stop();
          timer.current = setTimeout(
            () => finish(next),
            Math.max(RECORD_PAUSE_MIN, leader.timeout),
          );
        }}
        className={cn(
          'bg-surface-3 text-text h-7 w-44 rounded-[var(--radius-tab)] border px-2 text-[12px] outline-none',
          error ? 'border-danger' : 'border-accent',
        )}
      />
      {error && rejected ? (
        <span role="alert" className="text-danger max-w-56 text-right text-[11.5px]">
          {rejected}
        </span>
      ) : null}
    </span>
  );
}

/** Settings → Shortcuts → Leader key: the key, and how long a sequence waits. */
function LeaderCard() {
  const { t } = useTranslation();
  const { settings, update } = useSettings<LeaderSettings>(LEADER_DOC, DEFAULT_LEADER);
  const leader = leaderSettings(settings);
  const [recording, setRecording] = useState(false);
  return (
    <Card title={t('settings.leaderTitle')}>
      <Row label={t('settings.leaderKey')} description={t('settings.leaderKeyHint')}>
        <span className="flex flex-wrap items-center justify-end gap-1.5" data-leader-key>
          {recording ? (
            <ShortcutRecorder
              label={t('settings.leaderPress')}
              accept={validLeader}
              rejected={t('settings.leaderInvalid')}
              onCancel={() => setRecording(false)}
              onRecord={(key) => {
                setRecording(false);
                update({ ...leader, key });
              }}
            />
          ) : leader.key ? (
            <>
              <KeyCaps binding={leader.key} />
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={t('settings.leaderOff')}
                title={t('settings.leaderOff')}
                onClick={() => update({ ...leader, key: '' })}
              >
                <X className="size-3.5" />
              </Button>
            </>
          ) : (
            <span className="text-subtle text-[12px]">{t('settings.leaderNone')}</span>
          )}
          {recording ? null : (
            <Button size="sm" variant="secondary" onClick={() => setRecording(true)}>
              {leader.key ? t('settings.leaderChange') : t('settings.leaderSet')}
            </Button>
          )}
        </span>
      </Row>
      <Row label={t('settings.sequenceTimeout')} description={t('settings.sequenceTimeoutHint')}>
        <span className="flex items-center gap-2">
          <NumberInput
            aria-label={t('settings.sequenceTimeout')}
            className="w-24"
            min={SEQUENCE_TIMEOUT.min}
            max={SEQUENCE_TIMEOUT.max}
            value={leader.timeout}
            onValue={(timeout) => update({ ...leader, timeout })}
          />
          <span className="text-subtle text-[13px]">{t('settings.milliseconds')}</span>
        </span>
      </Row>
    </Card>
  );
}

const NO_OVERRIDES: ShortcutOverrides = {};

const LABELS = new Map<ShortcutId, string>(SHORTCUTS.map((s) => [s.id, s.label]));

export function ShortcutsSection() {
  const { t } = useTranslation();
  const {
    settings: overrides,
    update,
    replace,
  } = useSettings<ShortcutOverrides>(SHORTCUTS_DOC, NO_OVERRIDES);
  const platform = usePlatform();
  const keymap = useKeymap((s) => s.keymap);
  const configured = useKeymap((s) => s.configured);
  const leader = useKeymap((s) => s.leader);
  const apple = useKeymap((s) => s.apple);
  const editorShortcuts = useKeymap((s) => s.editorShortcuts);
  // With IntelliJ's key bindings the code editor takes the keys IntelliJ uses (`editorKeeps`).
  const intellij = useEditorSettings().settings.keymap === 'intellij';
  const [recording, setRecording] = useState<ShortcutId | null>(null);
  // Conflicts between the bindings in effect (the leader key in place of `Leader`).
  const clashes = conflicts(keymap, apple, leader.key);
  const set = (id: ShortcutId, keys: string[]) => update({ ...overrides, [id]: keys });
  // Replaced, not merged: a merge would keep the override being removed.
  const reset = (id: ShortcutId) => {
    replace(Object.fromEntries(Object.entries(overrides).filter(([k]) => k !== id)));
  };
  const actionNames = (ids: ShortcutId[], self: ShortcutId) =>
    ids
      .filter((id) => id !== self)
      .map((id) => t(LABELS.get(id) ?? id))
      .join(', ');
  /** Binding `k` as read out (the leader key by name). */
  const spoken = (k: string) =>
    bindingChords(k)
      .map((c) => (c === LEADER ? t('shortcuts.leaderKey') : formatShortcut(platform, c)))
      .join(' ');
  return (
    <>
      <p className="text-muted mb-4 text-[13px]">{t('settings.shortcutsHint')}</p>
      {apple ? null : (
        <p className="text-muted -mt-2 mb-4 text-[13px]">{t('settings.shortcutsShellHint')}</p>
      )}
      {intellij ? (
        <p className="text-muted -mt-2 mb-4 text-[13px]">{t('settings.shortcutsIntelliJHint')}</p>
      ) : null}
      <QuickHotkeyCard />
      <LeaderCard />
      {SHORTCUT_GROUPS.map((group) => (
        <Card key={group} title={t(`settings.shortcutGroup.${group}`)}>
          {SHORTCUTS.filter((s) => s.group === group).map((s) => {
            const keys = configured[s.id];
            const custom = overrides[s.id] !== undefined;
            const defaults = defaultBindings(s, apple, editorShortcuts);
            const problems: string[] = [];
            return (
              <Row key={s.id} label={t(s.label)}>
                <span
                  className="flex flex-wrap items-center justify-end gap-1.5"
                  data-shortcut={s.id}
                >
                  {keys.length === 0 && recording !== s.id ? (
                    <span className="text-subtle text-[12px]">{t('settings.shortcutNone')}</span>
                  ) : null}
                  {keys.map((k) => {
                    const first = bindingChords(k)[0] ?? k;
                    const leaderKey = usesLeader(k);
                    // A `Leader …` binding while no leader key is set: it does nothing yet.
                    const active = expandLeader(k, leader.key);
                    // A key the shell takes in a terminal (Ctrl+W…): the app gets it elsewhere.
                    // (The leader key is the app's everywhere.)
                    const shellKey =
                      s.scope === 'global' && !leaderKey && bindingIsShellKey(first, apple);
                    // A key IntelliJ uses: the code editor takes it, the app gets it elsewhere.
                    const editorKey =
                      intellij &&
                      s.scope !== 'terminal' &&
                      !leaderKey &&
                      intellijTakes(first, apple);
                    const canonical = active ? canonicalBinding(active, apple) : null;
                    const clash = canonical ? clashes.get(canonical) : undefined;
                    const why = clash
                      ? [
                          clash.same.some((id) => id !== s.id)
                            ? t('settings.shortcutConflict', {
                                actions: actionNames(clash.same, s.id),
                              })
                            : '',
                          clash.prefix.length > 0
                            ? t('settings.shortcutPrefixConflict', {
                                actions: actionNames(clash.prefix, s.id),
                              })
                            : '',
                          clash.leader ? t('settings.shortcutLeaderConflict') : '',
                        ]
                          .filter(Boolean)
                          .join(' ')
                      : '';
                    if (why) problems.push(why);
                    return (
                      <span
                        key={k}
                        data-binding={k}
                        data-shell-key={shellKey || undefined}
                        data-editor-key={editorKey || undefined}
                        data-conflict={why ? true : undefined}
                        data-inactive={active === null || undefined}
                        className={cn(
                          'group/key flex items-center gap-0.5 rounded-md',
                          why
                            ? 'ring-warning ring-1'
                            : (shellKey || editorKey || active === null) && 'opacity-60',
                        )}
                        title={
                          why ||
                          (active === null
                            ? t('settings.shortcutNeedsLeader')
                            : shellKey
                              ? t('settings.shortcutShellKey')
                              : editorKey
                                ? t('settings.shortcutIntelliJKey')
                                : undefined)
                        }
                      >
                        <KeyCaps binding={k} />
                        <button
                          type="button"
                          aria-label={t('settings.shortcutRemove', { keys: k })}
                          onClick={() =>
                            set(
                              s.id,
                              keys.filter((x) => x !== k),
                            )
                          }
                          className="text-subtle hover:text-text hover:bg-text/[0.08] -my-0.5 flex size-6 items-center justify-center rounded-md opacity-0 group-hover/key:opacity-100 focus:opacity-100"
                        >
                          <X className="size-3" />
                        </button>
                      </span>
                    );
                  })}
                  {recording === s.id ? (
                    <ShortcutRecorder
                      sequence
                      onCancel={() => setRecording(null)}
                      onRecord={(k) => {
                        setRecording(null);
                        if (k && !keys.includes(k)) set(s.id, [...keys, k]);
                      }}
                    />
                  ) : (
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      aria-label={t('settings.shortcutAdd', { action: t(s.label) })}
                      title={t('settings.shortcutAdd', { action: t(s.label) })}
                      onClick={() => setRecording(s.id)}
                    >
                      <Plus className="size-3.5" />
                    </Button>
                  )}
                  {custom ? (
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      aria-label={t('settings.shortcutReset')}
                      title={`${t('settings.shortcutReset')}: ${defaults.map(spoken).join(', ') || t('settings.shortcutNone')}`}
                      onClick={() => reset(s.id)}
                    >
                      <RotateCcw className="size-3.5" />
                    </Button>
                  ) : null}
                  {/* Conflicts in words too: a tooltip does not show on touch screens. */}
                  {problems.length > 0 ? (
                    <span
                      data-conflict-text
                      className="text-warning basis-full text-right text-[11.5px]"
                    >
                      {problems.join(' ')}
                    </span>
                  ) : null}
                </span>
              </Row>
            );
          })}
        </Card>
      ))}
      <Card title={t('settings.shortcutGroup.fixed')}>
        <Row label={t('settings.shortcutGoTo')}>
          <KeyCaps binding="Mod+1" />
        </Row>
        <Row label={t('settings.shortcutProfileAt')}>
          <KeyCaps binding="Mod+Shift+1" />
        </Row>
        <Row label={t('settings.shortcutToPrompt')}>
          <KeyCaps binding="Esc" />
        </Row>
        {!apple && editorShortcuts ? (
          <>
            <Row label={t('settings.shortcutSelectAll')}>
              <KeyCaps binding="Ctrl+A" />
            </Row>
            <Row label={t('settings.shortcutWordJump')}>
              <span className="flex gap-2">
                <KeyCaps binding="Ctrl+←" />
                <KeyCaps binding="Ctrl+→" />
              </span>
            </Row>
            <Row label={t('settings.shortcutDeleteWord')}>
              <span className="flex gap-2">
                <KeyCaps binding="Ctrl+⌫" />
                <KeyCaps binding="Ctrl+Del" />
              </span>
            </Row>
          </>
        ) : null}
        {apple ? (
          <>
            <Row label={t('settings.shortcutLineStartEnd')}>
              <span className="flex gap-2">
                <KeyCaps binding="Mod+←" />
                <KeyCaps binding="Mod+→" />
              </span>
            </Row>
            <Row label={t('settings.shortcutWordJump')}>
              <span className="flex gap-2">
                <KeyCaps binding="Alt+←" />
                <KeyCaps binding="Alt+→" />
              </span>
            </Row>
            <Row label={t('settings.shortcutDeleteLine')}>
              <KeyCaps binding="Mod+⌫" />
            </Row>
          </>
        ) : null}
        <Row label={t('settings.shortcutAccept')}>
          <span className="flex gap-2">
            <KeyCaps binding="Tab" />
            <KeyCaps binding="→" />
          </span>
        </Row>
        {/* Keyboard navigation (docs/guide/keyboard-shortcuts.md#keyboard-navigation). */}
        <Row label={t('settings.shortcutArrows')}>
          <span className="flex gap-2">
            <KeyCaps binding="←" />
            <KeyCaps binding="→" />
            <KeyCaps binding="↑" />
            <KeyCaps binding="↓" />
          </span>
        </Row>
        <Row label={t('settings.shortcutCloseFocusedTab')}>
          <KeyCaps binding="Delete" />
        </Row>
        <Row label={t('settings.shortcutMenu')}>
          <KeyCaps binding="Shift+F10" />
        </Row>
        <Row label={t('settings.shortcutBackToPane')}>
          <KeyCaps binding="Esc" />
        </Row>
      </Card>
      {Object.keys(overrides).length > 0 ? (
        <Button variant="ghost" onClick={() => replace({})}>
          <RotateCcw className="size-4" />
          {t('settings.shortcutResetAll')}
        </Button>
      ) : null}
    </>
  );
}
