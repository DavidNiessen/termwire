// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * IntelliJ's mouse navigation in the code editor, in place of Monaco's own Ctrl/Cmd+click:
 *
 * - ⌘+click (Ctrl+click elsewhere), or a middle click: Declaration or Usages.
 * - ⌘⌥+click (Ctrl+Alt+click): Implementation(s).
 * - ⌘⇧+click (Ctrl+Shift+click): Type Declaration.
 * - Holding ⌘ (Ctrl) over a symbol underlines it when it leads somewhere, with a look at where.
 *
 * Monaco's own gesture can only show targets in files that are open (it fails for the others),
 * jumps nowhere while a server is still indexing and opens no library sources; `navigate.ts`
 * does all that. Monaco's is turned off in the editors this is installed in. When the editor
 * uses ⌘/Ctrl to add cursors (its multi-cursor modifier), Alt navigates instead, as in Monaco.
 */
import type { editor, IDisposable, IPosition } from 'monaco-editor';

import { useKeymap } from '../../palette/shortcuts';
import { clientFor } from '../lsp/manager';
import type { MonacoApi } from '../monaco/loader';
import { previewPlaces } from '../refactor/previews';
import i18n from '@/lib/i18n';

import { navigate, stopped, type NavigateOptions, type NavTarget } from './navigate';

type Modifier = 'metaKey' | 'ctrlKey' | 'altKey';

interface Mods {
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

/** The key that makes a click navigate in `ed` (as Monaco decides it). */
function triggerOf(m: MonacoApi, ed: editor.ICodeEditor): Modifier {
  const multi = ed.getOption(m.editor.EditorOption.multiCursorModifier);
  if (multi !== 'altKey') return 'altKey';
  return useKeymap.getState().apple ? 'metaKey' : 'ctrlKey';
}

/**
 * What a click with `mods` (and `trigger` held) goes to: the trigger alone → declaration, with
 * Alt (or, when Alt is the trigger, with ⌘/Ctrl) → implementation, with Shift → type.
 */
export function targetOfClick(mods: Mods, trigger: Modifier): NavTarget | null {
  if (!mods[trigger]) return null;
  const second = trigger === 'altKey' ? mods.metaKey || mods.ctrlKey : mods.altKey;
  if (second && mods.shiftKey) return null;
  if (second) return 'implementation';
  if (mods.shiftKey) return 'typeDeclaration';
  // Only the trigger: ⌘ and Ctrl together are not a navigation on Apple platforms.
  const others = (['metaKey', 'ctrlKey', 'altKey'] as const).filter((k) => k !== trigger);
  return others.some((k) => mods[k]) ? null : 'declaration';
}

/** How far the mouse may move between press and release for a click (pixels). */
const CLICK_SLOP = 4;

export function installNavigationGesture(
  m: MonacoApi,
  ed: editor.IStandaloneCodeEditor,
  opts: () => NavigateOptions = () => ({}),
): IDisposable {
  // Monaco's own Ctrl/Cmd+click (see above).
  ed.getContribution('editor.contrib.gotodefinitionatposition')?.dispose();
  const subs: IDisposable[] = [];
  // The editor's container: its own node is only there while it has a model.
  const dom = ed.getContainerDomNode();
  const link = ed.createDecorationsCollection();
  let hovered: { line: number; start: number; end: number } | null = null;
  let hoverAbort: AbortController | null = null;
  let lastMouse: { x: number; y: number; mods: Mods } | null = null;
  let pressed: { x: number; y: number; button: number; target: NavTarget; pos: IPosition } | null =
    null;

  const textAt = (x: number, y: number): IPosition | null => {
    const t = ed.getTargetAtClientPoint(x, y);
    if (t?.type !== m.editor.MouseTargetType.CONTENT_TEXT) return null;
    // Text the editor shows that is not in the file (inlay hints, blame).
    if ((t.detail as { injectedText?: unknown } | undefined)?.injectedText) return null;
    return t.position;
  };

  const clearLink = () => {
    hoverAbort?.abort();
    hoverAbort = null;
    hovered = null;
    link.clear();
  };

  /** Underlines the symbol at `pos` when it leads somewhere (the trigger key is held). */
  const underline = async (pos: IPosition) => {
    const model = ed.getModel();
    const word = model?.getWordAtPosition(pos);
    if (!model || !word) {
      clearLink();
      return;
    }
    if (
      hovered?.line === pos.lineNumber &&
      hovered.start === word.startColumn &&
      hovered.end === word.endColumn
    )
      return;
    clearLink();
    hovered = { line: pos.lineNumber, start: word.startColumn, end: word.endColumn };
    const wordRange = new m.Range(pos.lineNumber, word.startColumn, pos.lineNumber, word.endColumn);
    const show = (range: InstanceType<MonacoApi['Range']>, hover?: string) =>
      link.set([
        {
          range,
          options: {
            inlineClassName: 'goto-definition-link',
            ...(hover ? { hoverMessage: { value: hover } } : {}),
          },
        },
      ]);
    const client = clientFor(model);
    if (!client?.supports('definition')) {
      // The editor's own definitions (a language without a server): no look ahead.
      if (ed.getAction('editor.action.revealDefinition')?.isSupported()) show(wordRange);
      return;
    }
    const abort = new AbortController();
    hoverAbort = abort;
    try {
      const links = await client.locate('definition', model, pos, abort.signal);
      if (stopped(abort.signal)) return;
      const first = links[0];
      if (!first) {
        // Not ready yet: it may well lead somewhere, a click waits for it.
        if (client.busy)
          show(wordRange, i18n.t('navigation.hoverWaiting', { server: client.server.name }));
        return;
      }
      const o = first.originSelectionRange;
      const range = o
        ? new m.Range(o.start.line + 1, o.start.character + 1, o.end.line + 1, o.end.character + 1)
        : wordRange;
      if (links.length > 1) {
        show(range, i18n.t('navigation.hoverMany', { count: links.length }));
        return;
      }
      const [preview] = await previewPlaces([
        { uri: first.targetUri, range: first.targetSelectionRange },
      ]);
      if (stopped(abort.signal)) return;
      const line = preview ? `${preview.before}${preview.match}${preview.after}`.trim() : '';
      show(range, line ? `\`\`\`${model.getLanguageId()}\n${line}\n\`\`\`` : undefined);
    } catch {
      if (!stopped(abort.signal)) clearLink();
    }
  };

  const refreshLink = () => {
    const mouse = lastMouse;
    const trigger = triggerOf(m, ed);
    const pos = mouse ? textAt(mouse.x, mouse.y) : null;
    if (!mouse || !pos || targetOfClick(mouse.mods, trigger) !== 'declaration') clearLink();
    else void underline(pos);
  };

  const modsOf = (e: MouseEvent | KeyboardEvent): Mods => ({
    metaKey: e.metaKey,
    ctrlKey: e.ctrlKey,
    altKey: e.altKey,
    shiftKey: e.shiftKey,
  });

  const onPointerDown = (e: PointerEvent | MouseEvent) => {
    if (e.button !== 0 && e.button !== 1) return;
    const target = e.button === 1 ? 'declaration' : targetOfClick(modsOf(e), triggerOf(m, ed));
    if (!target) return;
    const pos = textAt(e.clientX, e.clientY);
    if (!pos) return;
    // Monaco would place a cursor or start a selection (and Linux paste on a middle click).
    e.preventDefault();
    e.stopPropagation();
    if (e.type === 'mousedown') return;
    pressed = { x: e.clientX, y: e.clientY, button: e.button, target, pos };
    ed.focus();
  };
  const onPointerUp = (e: PointerEvent) => {
    const p = pressed;
    pressed = null;
    if (p?.button !== e.button) return;
    e.preventDefault();
    e.stopPropagation();
    if (Math.abs(e.clientX - p.x) > CLICK_SLOP || Math.abs(e.clientY - p.y) > CLICK_SLOP) return;
    clearLink();
    void navigate(ed, p.target, {
      ...opts(),
      position: p.pos,
      point: { x: e.clientX, y: e.clientY },
    });
  };
  const swallow = (e: MouseEvent) => {
    if (e.button === 1 && e.target instanceof Node && dom.contains(e.target)) e.preventDefault();
  };
  const onMove = (e: MouseEvent) => {
    lastMouse = { x: e.clientX, y: e.clientY, mods: modsOf(e) };
    refreshLink();
  };
  const onKey = (e: KeyboardEvent) => {
    if (!lastMouse) return;
    lastMouse = { ...lastMouse, mods: modsOf(e) };
    refreshLink();
  };

  dom.addEventListener('pointerdown', onPointerDown, true);
  dom.addEventListener('mousedown', onPointerDown, true);
  dom.addEventListener('mousemove', onMove);
  window.addEventListener('pointerup', onPointerUp, true);
  window.addEventListener('auxclick', swallow, true);
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('keyup', onKey, true);
  const leave = () => {
    lastMouse = null;
    clearLink();
  };
  dom.addEventListener('mouseleave', leave);
  window.addEventListener('blur', leave);
  subs.push(
    ed.onDidChangeModel(leave),
    ed.onDidChangeModelContent(leave),
    ed.onDidScrollChange(() => refreshLink()),
  );
  const dispose = () => {
    for (const s of subs) s.dispose();
    clearLink();
    dom.removeEventListener('pointerdown', onPointerDown, true);
    dom.removeEventListener('mousedown', onPointerDown, true);
    dom.removeEventListener('mousemove', onMove);
    dom.removeEventListener('mouseleave', leave);
    window.removeEventListener('pointerup', onPointerUp, true);
    window.removeEventListener('auxclick', swallow, true);
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('keyup', onKey, true);
    window.removeEventListener('blur', leave);
  };
  ed.onDidDispose(dispose);
  return { dispose };
}
