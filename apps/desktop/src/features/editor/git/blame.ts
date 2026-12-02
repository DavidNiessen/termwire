// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Inline blame for the current line (like GitLens): who last changed the line the cursor is
 * on, how long ago and why, faded after the end of the line. Only files of a repository; read
 * in blocks of lines around the cursor (debounced while the cursor moves) and kept per file
 * version and commit. In a document with unsaved changes, lines are matched with the saved
 * file; changed and new lines show nothing.
 */
import type { editor as MonacoEditor } from 'monaco-editor';
import { useEffect } from 'react';

import { commands, type GitBlameLine } from '@/lib/ipc';
import i18n from '@/lib/i18n';

import { docOfUri } from '../documents';
import { monacoIfLoaded } from '../monaco/loader';
import { useEditor } from '../store';
import { blameLabel, mapLine } from './format';
import { diffLines } from './lineDiff';
import { fileStatus, normPath, repoFor, useGit } from './status';

/** Space between a line's text and its blame note. */
const NOTE_GAP = '\u00a0'.repeat(6);

/** Lines read per request. */
const BLOCK = 200;
/** Wait after the cursor moves (milliseconds). */
const DEBOUNCE = 250;

interface FileBlame {
  /** What the blame depends on: the commit, the file's version and status. */
  sig: string;
  /** The saved file's lines when the blame was asked for. */
  base: string[];
  /** Blamed lines (1-based) by block; `null`: none (not tracked, failed), `pending`: asked. */
  blocks: Map<number, Map<number, GitBlameLine> | null | 'pending'>;
}

const cache = new Map<string, FileBlame>();

/** Forgets the blame of documents that are gone. */
export function pruneBlame(open: Set<string>): void {
  for (const id of [...cache.keys()]) if (!open.has(id)) cache.delete(id);
}

/** Shows the blame of the cursor's line in editor `ed` while `enabled`. */
export function useInlineBlame(
  ed: MonacoEditor.IStandaloneCodeEditor | null,
  enabled: boolean,
): void {
  // Status changes (a commit, staging) can change the blame.
  const repos = useGit((s) => s.repos);
  useEffect(() => {
    if (!ed || !enabled) return;
    const shown = ed.createDecorationsCollection();
    let timer: ReturnType<typeof setTimeout> | null = null;
    let alive = true;

    const show = (line: number, b: GitBlameLine) => {
      const model = ed.getModel();
      if (!model || line > model.getLineCount()) return;
      const column = model.getLineMaxColumn(line);
      const label = blameLabel(b, Date.now(), i18n.language, i18n.t('git.blameUncommitted'));
      shown.set([
        {
          range: {
            startLineNumber: line,
            startColumn: column,
            endLineNumber: line,
            endColumn: column,
          },
          options: {
            showIfCollapsed: true,
            after: {
              // The gap is part of the text, not a CSS margin: Monaco puts the cursor at the
              // start of the injected text, and a margin in front of it would push the cursor
              // that far right on a short or empty line.
              content: `${NOTE_GAP}${label}`,
              inlineClassName: 'tw-git-blame',
              // The cursor stays before the note (never after it, a tab's width further on).
              cursorStops: monacoIfLoaded()?.editor.InjectedTextCursorStops.Left,
            },
          },
        },
      ]);
    };

    const update = () => {
      if (!alive) return;
      const model = ed.getModel();
      const pos = ed.getPosition();
      const id = model ? docOfUri(model.uri) : null;
      const doc = id ? useEditor.getState().docs[id] : undefined;
      const repo = doc?.ref ? repoFor(doc.ref.source, doc.ref.path) : null;
      const f = repo && doc?.ref ? fileStatus(repo, doc.ref.path) : null;
      if (!model || !pos || !id || !doc?.ref || !repo || f?.unstaged === 'untracked') {
        shown.clear();
        return;
      }
      const sig = `${repo.status.commit ?? ''}:${doc.version ?? ''}:${f?.staged ?? ''}:${f?.unstaged ?? ''}`;
      let fb = cache.get(id);
      if (fb?.sig !== sig) {
        // The saved text is only known while there are no unsaved changes.
        if (doc.dirty) {
          shown.clear();
          return;
        }
        fb = { sig, base: model.getLinesContent(), blocks: new Map() };
        cache.set(id, fb);
      }
      const line = pos.lineNumber - 1;
      const at = doc.dirty ? mapLine(diffLines(fb.base, model.getLinesContent()), line) : line;
      if (at === null || at >= fb.base.length) {
        shown.clear();
        return;
      }
      const block = Math.floor(at / BLOCK);
      const known = fb.blocks.get(block);
      if (known === undefined) {
        shown.clear();
        fb.blocks.set(block, 'pending');
        const start = block * BLOCK + 1;
        const end = Math.min(start + BLOCK - 1, Math.max(start, fb.base.length));
        const root = normPath(repo.status.root);
        const rel = normPath(doc.ref.path).slice(root.length + 1);
        const asked = fb;
        commands
          .gitBlame(doc.ref.source, repo.status.root, rel, start, end)
          .then((lines) => {
            asked.blocks.set(block, lines ? new Map(lines.map((l) => [l.line, l])) : null);
          })
          .catch(() => {
            asked.blocks.set(block, null);
          })
          .finally(() => {
            if (cache.get(id) === asked) update();
          });
        return;
      }
      const b = known === 'pending' || known === null ? undefined : known.get(at + 1);
      if (b) show(pos.lineNumber, b);
      else shown.clear();
    };

    const schedule = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        update();
      }, DEBOUNCE);
    };
    const subs = [
      ed.onDidChangeCursorPosition(schedule),
      ed.onDidChangeModel(() => {
        shown.clear();
        schedule();
      }),
      ed.onDidChangeModelContent(() => {
        shown.clear();
        schedule();
      }),
    ];
    schedule();
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
      for (const s of subs) s.dispose();
      shown.clear();
    };
  }, [ed, enabled, repos]);
}
