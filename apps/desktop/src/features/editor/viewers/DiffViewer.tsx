// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Two versions side by side or inline (always inline on narrow screens); the right side can be
 * edited. Jump between changes, and ignore changes in whitespace if wanted.
 */
import { ArrowDown, ArrowUp, Columns2, Rows2, Space } from 'lucide-react';
import type { editor as MonacoEditor } from 'monaco-editor';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Spinner } from '@/components/ui/controls';
import { useBreakpoint } from '@/lib/platform';
import { useSettings } from '@/lib/queries';

import { DEFAULT_TERMINAL_SETTINGS, type TerminalSettings } from '../../terminal/settings';
import { AgentProposalBar } from '../AgentProposalBar';
import { editorOptions } from '../CodeEditor';
import { followSize } from '../followSize';
import { modelOf } from '../documents';
import { loadMonaco } from '../monaco/loader';
import { THEME_NAME } from '../monaco/theme';
import { useEditorSettings } from '../settings';
import { useEditor, type EditorDoc } from '../store';
import { BarText, Gap, ToolButton, ViewerBar } from './common';
import { trackDiffEditor } from './diffEditors';

export function DiffViewer({ doc }: { doc: EditorDoc }) {
  const { t } = useTranslation();
  const host = useRef<HTMLDivElement>(null);
  const [ed, setEd] = useState<MonacoEditor.IStandaloneDiffEditor | null>(null);
  const { settings } = useEditorSettings();
  const { settings: terminal } = useSettings<TerminalSettings>(
    'terminal',
    DEFAULT_TERMINAL_SETTINGS,
  );
  const compact = useBreakpoint() === 'phone';
  const [inline, setInline] = useState(false);
  const [ignoreSpace, setIgnoreSpace] = useState(false);
  const [changes, setChanges] = useState<number | null>(null);
  const sideBySide = !compact && !inline;
  const diff = doc.diff;
  const docs = useEditor((s) => s.docs);
  const left = diff?.original.kind === 'doc' ? docs[diff.original.docId] : undefined;
  const right = diff ? docs[diff.modified] : undefined;
  const ready =
    right?.state === 'ready' && (diff?.original.kind === 'text' || left?.state === 'ready');
  /** The model made for fixed text on the left, disposed once it is no longer shown. */
  const [temp] = useState<{ model: MonacoEditor.ITextModel | null }>(() => ({ model: null }));

  useEffect(() => {
    let disposed = false;
    let instance: MonacoEditor.IStandaloneDiffEditor | null = null;
    let untrack: (() => void) | null = null;
    let unfollow: (() => void) | null = null;
    void loadMonaco().then((m) => {
      if (disposed || !host.current) return;
      instance = m.editor.createDiffEditor(host.current, {
        ...editorOptions(settings, terminal.fontFamily, compact),
        theme: THEME_NAME,
        renderSideBySide: !compact,
        originalEditable: false,
        renderSideBySideInlineBreakpoint: 0,
        ignoreTrimWhitespace: false,
      });
      untrack = trackDiffEditor(instance);
      unfollow = followSize(instance, host.current);
      setEd(instance);
    });
    return () => {
      disposed = true;
      untrack?.();
      unfollow?.();
      instance?.dispose();
      temp.model?.dispose();
      temp.model = null;
    };
    // Created once; options follow below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const readOnly = right?.readOnly ?? false;
  useEffect(() => {
    ed?.updateOptions({
      ...editorOptions(settings, terminal.fontFamily, compact),
      renderSideBySide: sideBySide,
      ignoreTrimWhitespace: ignoreSpace,
      readOnly,
    });
  }, [ed, settings, terminal.fontFamily, compact, sideBySide, ignoreSpace, readOnly]);

  // How many changes there are (after each new comparison).
  useEffect(() => {
    if (!ed) return;
    const sub = ed.onDidUpdateDiff(() => setChanges(ed.getLineChanges()?.length ?? 0));
    return () => sub.dispose();
  }, [ed]);

  // Another comparison replaces the models in place: setting no model in between, or
  // disposing models the editor still shows, breaks a diff that is being computed.
  useEffect(() => {
    if (!ed || !diff || !ready) return;
    let cancelled = false;
    void loadMonaco().then((m) => {
      if (cancelled) return;
      const modified = modelOf(diff.modified);
      let original = diff.original.kind === 'doc' ? modelOf(diff.original.docId) : null;
      let made: MonacoEditor.ITextModel | null = null;
      if (diff.original.kind === 'text') {
        made = m.editor.createModel(
          diff.original.text,
          modified?.getLanguageId() ?? diff.original.language,
        );
        original = made;
      }
      if (!original || !modified) {
        made?.dispose();
        return;
      }
      ed.setModel({ original, modified });
      temp.model?.dispose();
      temp.model = made;
    });
    return () => {
      cancelled = true;
    };
  }, [ed, diff, ready, temp]);

  const leftLabel =
    diff?.original.kind === 'text' ? diff.original.label : (left?.ref?.path ?? left?.name ?? '');
  const rightLabel = `${right?.ref?.path ?? right?.name ?? ''}${right?.dirty ? ` · ${t('editor.unsaved')}` : ''}`;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <AgentProposalBar diffId={doc.id} />
      <ViewerBar>
        <ToolButton
          label={t('diff.previous')}
          disabled={!changes}
          onClick={() => ed?.goToDiff('previous')}
        >
          <ArrowUp />
        </ToolButton>
        <ToolButton label={t('diff.next')} disabled={!changes} onClick={() => ed?.goToDiff('next')}>
          <ArrowDown />
        </ToolButton>
        {changes !== null ? (
          <BarText>
            {changes === 0 ? t('diff.identical') : t('diff.changes', { count: changes })}
          </BarText>
        ) : null}
        <Gap />
        <ToolButton
          label={t('diff.ignoreWhitespace')}
          pressed={ignoreSpace}
          onClick={() => setIgnoreSpace(!ignoreSpace)}
        >
          <Space />
        </ToolButton>
        {!compact ? (
          <ToolButton
            label={inline ? t('diff.sideBySide') : t('diff.inline')}
            onClick={() => setInline(!inline)}
          >
            {inline ? <Columns2 /> : <Rows2 />}
          </ToolButton>
        ) : null}
      </ViewerBar>
      {sideBySide ? (
        <div className="text-subtle grid shrink-0 grid-cols-2 border-b border-[var(--border)] text-[11.5px] font-semibold">
          <span className="truncate px-3 py-1">{leftLabel}</span>
          <span className="truncate px-3 py-1">{rightLabel}</span>
        </div>
      ) : (
        <div className="text-subtle shrink-0 truncate border-b border-[var(--border)] px-3 py-1 text-[11.5px] font-semibold">
          {leftLabel} ↔ {rightLabel}
        </div>
      )}
      <div className="relative min-h-0 flex-1">
        <div ref={host} className="absolute inset-0 overflow-hidden" />
        {!ready ? (
          <div className="absolute inset-0 flex items-center justify-center">
            <Spinner />
          </div>
        ) : null}
      </div>
    </div>
  );
}
