// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * "Format JSON", "Minify JSON" and "Sort keys" on an open document, each one undoable edit.
 * JSON with comments is formatted by Monaco's own JSON formatter, which keeps them; minifying
 * and sorting write the JSON anew, without comments. Sorting YAML keeps its comments.
 */
import type { editor as MonacoEditor } from 'monaco-editor';
import { toast } from 'sonner';

import i18n from '@/lib/i18n';

import { modelOf } from './documents';
import type { DataFlavour } from './fileTypes';
import { transformData, type DataCommand } from './viewers/data';
import { hasJsonComments } from './viewers/dataTree';

export type { DataCommand };
export { dataCommandsFor } from './viewers/data';

/** The palette's label of each command. */
export const DATA_COMMAND_LABELS: Record<DataCommand, string> = {
  format: 'data.format',
  minify: 'data.minify',
  sortKeys: 'data.sortKeys',
};

function indentOf(model: MonacoEditor.ITextModel): string {
  const o = model.getOptions();
  return o.insertSpaces ? ' '.repeat(o.indentSize) : '\t';
}

/**
 * Runs `command` on document `docId`; `ed` is an editor showing it (JSON with comments is
 * formatted by Monaco's formatter there).
 */
export async function runDataCommand(
  docId: string,
  flavour: DataFlavour,
  command: DataCommand,
  ed: MonacoEditor.ICodeEditor | null,
): Promise<void> {
  const model = modelOf(docId);
  if (!model) return;
  const text = model.getValue();
  if (command === 'format' && ed?.getModel() === model && hasJsonComments(text)) {
    await ed.getAction('editor.action.formatDocument')?.run();
    return;
  }
  try {
    const next = await transformData(text, flavour, command, indentOf(model));
    if (next === text || model.isDisposed()) return;
    model.pushStackElement();
    model.pushEditOperations([], [{ range: model.getFullModelRange(), text: next }], () => null);
    model.pushStackElement();
  } catch (e) {
    const where = e as { line?: number; column?: number; message?: string };
    toast.error(
      i18n.t('data.commandFailed', {
        line: where.line ?? 1,
        column: where.column ?? 1,
        error: where.message ?? String(e),
      }),
    );
  }
}
