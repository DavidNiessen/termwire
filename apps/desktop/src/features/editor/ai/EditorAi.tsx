// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The local AI's panel in a code editor (see `session.ts`): the Ask AI prompt, the spinner
 * while the model works, the proposal with Accept / Discard, or an explanation. It sits in a
 * view zone between the lines of code, so it moves with the text and covers nothing; the
 * panel itself is drawn over the zone, outside Monaco's DOM, and the zone takes its height.
 */
import { Check, Copy, Sparkles, X } from 'lucide-react';
import type { editor as MonacoEditor } from 'monaco-editor';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Kbd, Spinner } from '@/components/ui/controls';
import { cn } from '@/lib/cn';

import { copyText } from '../../files/actions';
import type { MonacoApi } from '../monaco/loader';
import {
  acceptAi,
  cancelAi,
  endAiSession,
  submitAi,
  useEditorAi,
  type AiPhase,
  type AiSession,
} from './session';

/** Reserves `height` pixels under line `afterLine`; returns where that space is (or null). */
function useViewZone(
  ed: MonacoEditor.IStandaloneCodeEditor,
  afterLine: number,
  height: number,
): number | null {
  const [top, setTop] = useState<number | null>(null);
  const zone = useRef<{ id: string; spec: MonacoEditor.IViewZone } | null>(null);
  const heightRef = useRef(height);
  useEffect(() => {
    heightRef.current = height;
  });

  useEffect(() => {
    const spec: MonacoEditor.IViewZone = {
      afterLineNumber: afterLine,
      heightInPx: heightRef.current,
      domNode: document.createElement('div'),
      suppressMouseDown: true,
      onDomNodeTop: (t) => setTop(t),
    };
    let id = '';
    ed.changeViewZones((acc) => {
      id = acc.addZone(spec);
    });
    zone.current = { id, spec };
    return () => {
      zone.current = null;
      try {
        ed.changeViewZones((acc) => acc.removeZone(id));
      } catch {
        // The editor is gone already.
      }
    };
  }, [ed, afterLine]);

  useEffect(() => {
    const z = zone.current;
    if (!z || z.spec.heightInPx === height) return;
    z.spec.heightInPx = height;
    ed.changeViewZones((acc) => acc.layoutZone(z.id));
  }, [ed, height]);

  return top;
}

/** Where the editor's text area is, for placing the panel over the zone. */
function useLayout(ed: MonacoEditor.IStandaloneCodeEditor): MonacoEditor.EditorLayoutInfo {
  const [layout, setLayout] = useState(() => ed.getLayoutInfo());
  useEffect(() => {
    const sub = ed.onDidLayoutChange(setLayout);
    return () => sub.dispose();
  }, [ed]);
  return layout;
}

function Prompt({
  groupId,
  session,
  phase,
}: {
  groupId: string;
  session: AiSession;
  phase: Extract<AiPhase, { kind: 'prompt' }>;
}) {
  const { t } = useTranslation();
  const [text, setText] = useState(session.instruction);
  const input = useRef<HTMLInputElement>(null);
  // The prompt opens for typing (without scrolling the panel's clipping layer).
  useEffect(() => input.current?.focus({ preventScroll: true }), []);
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submitAi(groupId, text);
    }
  };
  return (
    <div className="grid gap-1">
      <div className="flex items-center gap-2">
        <Sparkles className="text-accent-text size-4 shrink-0" />
        <input
          ref={input}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
          aria-label={t('editorAi.instruction')}
          placeholder={t('editorAi.placeholder')}
          className="text-text placeholder:text-subtle min-w-0 flex-1 bg-transparent text-[13px] outline-none"
        />
        <span className="text-subtle hidden shrink-0 items-center gap-1 text-[11.5px] sm:flex">
          <Kbd>↵</Kbd> {t('editorAi.generate')} <Kbd>esc</Kbd> {t('common.close')}
        </span>
      </div>
      {phase.error ? (
        <p role="alert" className="text-danger pl-6 text-[12px]">
          {phase.error}
        </p>
      ) : null}
    </div>
  );
}

function Busy({ session, groupId }: { session: AiSession; groupId: string }) {
  const { t } = useTranslation();
  return (
    <div className="flex items-center gap-2 text-[13px]" data-testid="editor-ai-busy">
      <Spinner className="size-4" />
      <span className="text-muted shrink-0">
        {t(
          session.mode === 'explain'
            ? 'editorAi.explaining'
            : session.mode === 'fix'
              ? 'editorAi.fixing'
              : 'editorAi.thinking',
        )}
      </span>
      {session.instruction ? (
        <span className="text-subtle min-w-0 flex-1 truncate">{session.instruction}</span>
      ) : (
        <span className="flex-1" />
      )}
      <Button size="sm" variant="ghost" onClick={() => cancelAi(groupId)}>
        {t('common.cancel')} <Kbd>esc</Kbd>
      </Button>
    </div>
  );
}

function Review({
  ed,
  monaco,
  groupId,
  phase,
}: {
  ed: MonacoEditor.IStandaloneCodeEditor;
  monaco: MonacoApi;
  groupId: string;
  phase: Extract<AiPhase, { kind: 'review' }>;
}) {
  const { t } = useTranslation();
  const font = ed.getOption(monaco.editor.EditorOption.fontInfo) as MonacoEditor.BareFontInfo;
  const tabSize = ed.getModel()?.getOptions().tabSize ?? 4;
  const added = new Set(phase.added);
  const lines = phase.code.replace(/\r?\n$/, '').split(/\r?\n/);
  return (
    <div className="grid gap-1.5" data-testid="editor-ai-review">
      <div className="flex items-center gap-2">
        <Sparkles className="text-accent-text size-4 shrink-0" />
        <span className="text-muted min-w-0 flex-1 truncate text-[12.5px]">
          {phase.explanation || t('editorAi.proposal')}
        </span>
        <Button size="sm" variant="accent" onClick={() => acceptAi(groupId)}>
          <Check className="size-3.5" />
          {t('editorAi.accept')}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => endAiSession(groupId, true)}>
          <X className="size-3.5" />
          {t('editorAi.discard')}
        </Button>
      </div>
      <pre
        aria-label={t('editorAi.proposal')}
        className="overflow-x-auto rounded-md"
        style={{
          fontFamily: font.fontFamily,
          fontSize: font.fontSize,
          lineHeight: `${String(font.lineHeight)}px`,
          tabSize,
        }}
      >
        {lines.map((line, i) => (
          <div
            // Lines of a fixed proposal: the index is their identity.
            key={i}
            className={cn(
              'min-w-max pr-3 pl-2 whitespace-pre',
              added.has(i) ? 'bg-success-soft text-text' : 'text-muted',
            )}
          >
            {line || ' '}
          </div>
        ))}
      </pre>
    </div>
  );
}

function Explanation({
  groupId,
  phase,
}: {
  groupId: string;
  phase: Extract<AiPhase, { kind: 'explain' }>;
}) {
  const { t } = useTranslation();
  return (
    <div className="grid gap-1.5" data-testid="editor-ai-explanation">
      <div className="flex items-center gap-2">
        <Sparkles className="text-accent-text size-4 shrink-0" />
        <span className="text-text flex-1 text-[12.5px] font-semibold">
          {t('editorAi.explanation')}
        </span>
        {phase.text ? (
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={t('editorAi.copy')}
            title={t('editorAi.copy')}
            onClick={() => void copyText(phase.text)}
          >
            <Copy className="size-3.5" />
          </Button>
        ) : null}
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={t('common.close')}
          title={t('common.close')}
          onClick={() => endAiSession(groupId, true)}
        >
          <X className="size-3.5" />
        </Button>
      </div>
      {phase.error ? (
        <p role="alert" className="text-danger pl-6 text-[12.5px]">
          {phase.error}
        </p>
      ) : (
        <p className="text-text max-h-64 overflow-y-auto pl-6 text-[13px] whitespace-pre-wrap select-text">
          {phase.text}
        </p>
      )}
    </div>
  );
}

function Panel({
  ed,
  monaco,
  groupId,
  session,
}: {
  ed: MonacoEditor.IStandaloneCodeEditor;
  monaco: MonacoApi;
  groupId: string;
  session: AiSession;
}) {
  const { t } = useTranslation();
  const box = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(44);
  const top = useViewZone(ed, session.afterLine, height);
  const layout = useLayout(ed);
  const { phase } = session;

  // The zone is as tall as the panel.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const observer = new ResizeObserver(() => setHeight(Math.ceil(el.offsetHeight) + 8));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Without a text field to type in, the panel takes the keys (Esc).
  const focusable = phase.kind !== 'prompt';
  useEffect(() => {
    if (focusable) box.current?.focus({ preventScroll: true });
  }, [focusable, phase.kind]);

  // Esc cancels the request or closes the panel; scrolling over it scrolls the code.
  const busy = phase.kind === 'busy';
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing) return;
      e.preventDefault();
      e.stopPropagation();
      if (busy) cancelAi(groupId);
      else endAiSession(groupId, true);
    };
    const onWheel = (e: globalThis.WheelEvent) => {
      if (e.shiftKey || Math.abs(e.deltaY) < Math.abs(e.deltaX)) return;
      ed.setScrollTop(ed.getScrollTop() + e.deltaY);
    };
    el.addEventListener('keydown', onKey);
    el.addEventListener('wheel', onWheel, { passive: true });
    return () => {
      el.removeEventListener('keydown', onKey);
      el.removeEventListener('wheel', onWheel);
    };
  }, [busy, ed, groupId]);

  const hidden = top === null || top < -height || top > layout.height;
  return (
    <div
      ref={box}
      role="dialog"
      aria-label={t('editorAi.title')}
      tabIndex={-1}
      data-testid="editor-ai"
      className={cn(
        'glass-pop border-border-strong pointer-events-auto absolute rounded-lg border px-2.5 py-1.5 shadow-md outline-none',
        hidden && 'pointer-events-none opacity-0',
      )}
      style={{
        top: (top ?? 0) + 4,
        left: layout.contentLeft,
        width: Math.max(160, layout.contentWidth - layout.verticalScrollbarWidth - 16),
      }}
    >
      {phase.kind === 'prompt' ? (
        <Prompt key={session.id} groupId={groupId} session={session} phase={phase} />
      ) : phase.kind === 'busy' ? (
        <Busy session={session} groupId={groupId} />
      ) : phase.kind === 'review' ? (
        <Review ed={ed} monaco={monaco} groupId={groupId} phase={phase} />
      ) : (
        <Explanation groupId={groupId} phase={phase} />
      )}
    </div>
  );
}

/** The AI panel of the editor of group `groupId`, while it has a session. */
export function EditorAi({
  ed,
  monaco,
  groupId,
}: {
  ed: MonacoEditor.IStandaloneCodeEditor;
  monaco: MonacoApi;
  groupId: string;
}) {
  const session = useEditorAi((s) => s.sessions[groupId]);
  // The panel closes with the editor.
  useEffect(() => () => endAiSession(groupId), [groupId]);
  if (!session) return null;
  return (
    <div className="pointer-events-none absolute inset-0 z-10 overflow-hidden">
      <Panel key={session.id} ed={ed} monaco={monaco} groupId={groupId} session={session} />
    </div>
  );
}
