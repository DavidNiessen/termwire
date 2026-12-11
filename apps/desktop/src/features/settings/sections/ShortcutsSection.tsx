// SPDX-License-Identifier: GPL-3.0-or-later
/** Settings → Shortcuts: every key binding, with recording and conflicts. */
import { Plus, RotateCcw, X } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Kbd } from '@/components/ui/controls';
import { Card, Row } from '@/components/ui/misc';
import { cn } from '@/lib/cn';
import { formatShortcut, usePlatform } from '@/lib/platform';
import { useSettings } from '@/lib/queries';
import {
  SHORTCUTS,
  SHORTCUTS_DOC,
  SHORTCUT_GROUPS,
  bindingFromEvent,
  defaultBindings,
  conflicts,
  intellijTakes,
  useKeymap,
  type ShortcutId,
  type ShortcutOverrides,
} from '@/features/palette/shortcuts';
import { useEditorSettings } from '@/features/editor/settings';
import { bindingIsShellKey } from '@/features/terminal/shellKeys';

function KeyCaps({ binding }: { binding: string }) {
  const platform = usePlatform();
  return (
    <span className="flex gap-1">
      {formatShortcut(platform, binding)
        .split(/(?<=.)\+|(?=[⌘⌥⇧⌃])/)
        .filter(Boolean)
        .map((k, i) => (
          <Kbd key={`${k}-${String(i)}`}>{k}</Kbd>
        ))}
    </span>
  );
}

/** Records the next key combination pressed while it has focus. */
function ShortcutRecorder({
  onRecord,
  onCancel,
}: {
  onRecord: (binding: string) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const apple = useKeymap((s) => s.apple);
  const setRecording = useKeymap((s) => s.setRecording);
  return (
    <input
      autoFocus
      readOnly
      aria-label={t('settings.shortcutPress')}
      placeholder={t('settings.shortcutPress')}
      onFocus={() => setRecording(true)}
      onBlur={() => {
        setRecording(false);
        onCancel();
      }}
      onKeyDown={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (e.key === 'Escape' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
          onCancel();
          return;
        }
        const binding = bindingFromEvent(e.nativeEvent, apple);
        if (binding) {
          setRecording(false);
          onRecord(binding);
        }
      }}
      className="bg-surface-3 border-accent text-text h-7 w-40 rounded-[var(--radius-tab)] border px-2 text-[12px] outline-none"
    />
  );
}

const NO_OVERRIDES: ShortcutOverrides = {};

export function ShortcutsSection() {
  const { t } = useTranslation();
  const {
    settings: overrides,
    update,
    replace,
  } = useSettings<ShortcutOverrides>(SHORTCUTS_DOC, NO_OVERRIDES);
  const keymap = useKeymap((s) => s.keymap);
  const apple = useKeymap((s) => s.apple);
  const editorShortcuts = useKeymap((s) => s.editorShortcuts);
  // With IntelliJ's key bindings the code editor takes the keys IntelliJ uses (`editorKeeps`).
  const intellij = useEditorSettings().settings.keymap === 'intellij';
  const [recording, setRecording] = useState<ShortcutId | null>(null);
  const clashes = conflicts(keymap);
  const set = (id: ShortcutId, keys: string[]) => update({ ...overrides, [id]: keys });
  // Replaced, not merged: a merge would keep the override being removed.
  const reset = (id: ShortcutId) => {
    replace(Object.fromEntries(Object.entries(overrides).filter(([k]) => k !== id)));
  };
  return (
    <>
      <p className="text-muted mb-4 text-[13px]">{t('settings.shortcutsHint')}</p>
      {apple ? null : (
        <p className="text-muted -mt-2 mb-4 text-[13px]">{t('settings.shortcutsShellHint')}</p>
      )}
      {intellij ? (
        <p className="text-muted -mt-2 mb-4 text-[13px]">{t('settings.shortcutsIntelliJHint')}</p>
      ) : null}
      {SHORTCUT_GROUPS.map((group) => (
        <Card key={group} title={t(`settings.shortcutGroup.${group}`)}>
          {SHORTCUTS.filter((s) => s.group === group).map((s) => {
            const keys = keymap[s.id];
            const custom = overrides[s.id] !== undefined;
            const defaults = defaultBindings(s, apple, editorShortcuts);
            return (
              <Row key={s.id} label={t(s.label)}>
                <span className="flex flex-wrap items-center justify-end gap-1.5">
                  {keys.length === 0 && recording !== s.id ? (
                    <span className="text-subtle text-[12px]">{t('settings.shortcutNone')}</span>
                  ) : null}
                  {keys.map((k) => {
                    // A key the shell takes in a terminal (Ctrl+W…): the app gets it elsewhere.
                    const shellKey = s.scope === 'global' && bindingIsShellKey(k, apple);
                    // A key IntelliJ uses: the code editor takes it, the app gets it elsewhere.
                    const editorKey = intellij && s.scope !== 'terminal' && intellijTakes(k, apple);
                    const clash = clashes.has(k.toLowerCase());
                    return (
                      <span
                        key={k}
                        data-shell-key={shellKey || undefined}
                        data-editor-key={editorKey || undefined}
                        className={cn(
                          'group/key flex items-center gap-0.5 rounded-md',
                          clash ? 'ring-warning ring-1' : (shellKey || editorKey) && 'opacity-70',
                        )}
                        title={
                          clash
                            ? t('settings.shortcutConflict', {
                                actions: (clashes.get(k.toLowerCase()) ?? [])
                                  .filter((id) => id !== s.id)
                                  .map((id) => t(`shortcuts.${id}`))
                                  .join(', '),
                              })
                            : shellKey
                              ? t('settings.shortcutShellKey')
                              : editorKey
                                ? t('settings.shortcutIntelliJKey')
                                : undefined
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
                      onCancel={() => setRecording(null)}
                      onRecord={(k) => {
                        setRecording(null);
                        if (!keys.includes(k)) set(s.id, [...keys, k]);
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
                      title={`${t('settings.shortcutReset')}: ${defaults.join(', ') || t('settings.shortcutNone')}`}
                      onClick={() => reset(s.id)}
                    >
                      <RotateCcw className="size-3.5" />
                    </Button>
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
