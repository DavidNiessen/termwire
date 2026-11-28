// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The app's own right-click menu where no component offers one: Cut / Copy / Paste / Select all
 * in text fields, Copy for selected text, and nothing (instead of the browser's menu with
 * "Reload" and "Inspect") everywhere else. Components with their own menu (terminal, file
 * lists, tabs) handle the event first. In development builds Shift+right-click still opens the
 * browser's menu, for the developer tools.
 */
import { readText, writeText } from '@tauri-apps/plugin-clipboard-manager';
import { ClipboardPaste, Copy, Scissors, TextSelect } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { PointMenu, type MenuItemDef } from '@/components/ui/overlay';
import { isTauri } from '@/lib/ipc';

type Field = HTMLInputElement | HTMLTextAreaElement;

const TEXT_INPUTS = new Set(['text', 'search', 'url', 'email', 'tel', 'password', 'number', '']);

function fieldOf(target: EventTarget | null): Field | null {
  if (target instanceof HTMLTextAreaElement) return target;
  if (target instanceof HTMLInputElement && TEXT_INPUTS.has(target.type)) return target;
  return null;
}

function copy(text: string): Promise<void> {
  return isTauri() ? writeText(text) : navigator.clipboard.writeText(text);
}

function paste(): Promise<string> {
  return isTauri() ? readText() : navigator.clipboard.readText();
}

/** Replaces the field's selection with `text`, as typing would (React sees the change). */
function insert(field: Field, text: string) {
  const start = field.selectionStart ?? field.value.length;
  const end = field.selectionEnd ?? start;
  field.focus();
  field.setRangeText(text, start, end, 'end');
  field.dispatchEvent(new Event('input', { bubbles: true }));
}

export function AppContextMenu() {
  const { t } = useTranslation();
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItemDef[] } | null>(null);

  useEffect(() => {
    const onContextMenu = (e: MouseEvent) => {
      if (e.defaultPrevented) return;
      if (import.meta.env.DEV && e.shiftKey) return;
      e.preventDefault();
      const field = fieldOf(e.target);
      let items: MenuItemDef[] = [];
      if (field) {
        const start = field.selectionStart ?? 0;
        const end = field.selectionEnd ?? 0;
        const selected = field.value.slice(start, end);
        const secret = field instanceof HTMLInputElement && field.type === 'password';
        const editable = !field.readOnly && !field.disabled;
        items = [
          {
            label: t('menu.cut'),
            icon: <Scissors />,
            disabled: !selected || secret || !editable,
            onSelect: () =>
              void copy(selected).then(() => {
                insert(field, '');
              }),
          },
          {
            label: t('menu.copy'),
            icon: <Copy />,
            disabled: !selected || secret,
            onSelect: () => void copy(selected),
          },
          {
            label: t('menu.paste'),
            icon: <ClipboardPaste />,
            disabled: !editable,
            onSelect: () =>
              void paste().then((text) => {
                if (text) insert(field, text);
              }),
          },
          { separator: true },
          {
            label: t('menu.selectAll'),
            icon: <TextSelect />,
            disabled: !field.value,
            onSelect: () => {
              field.focus();
              field.select();
            },
          },
        ];
      } else {
        const selected = window.getSelection()?.toString() ?? '';
        if (selected.trim()) {
          items = [{ label: t('menu.copy'), icon: <Copy />, onSelect: () => void copy(selected) }];
        }
      }
      setMenu(items.length ? { x: e.clientX, y: e.clientY, items } : null);
    };
    document.addEventListener('contextmenu', onContextMenu);
    return () => document.removeEventListener('contextmenu', onContextMenu);
  }, [t]);

  if (!menu) return null;
  return <PointMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />;
}
