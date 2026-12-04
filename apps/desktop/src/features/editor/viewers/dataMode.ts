// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * How each JSON or YAML document is shown (source, split or tree). Apart from the data view,
 * so the command palette can switch it without loading the view.
 */
import { create } from 'zustand';

import type { EditorDoc } from '../store';
import { rememberViewMode } from '../viewModes';

export type DataMode = 'editor' | 'split' | 'tree';

export const DATA_MODES: readonly DataMode[] = ['editor', 'split', 'tree'];

/** The mode of each data document (until it is closed). */
export const useModes = create<{ byDoc: Record<string, DataMode> }>()(() => ({ byDoc: {} }));

/** Shows `doc` as source, split or tree; files of its type open that way from now on. */
export function setDataMode(doc: Pick<EditorDoc, 'id' | 'name'>, mode: DataMode): void {
  useModes.setState((s) => ({ byDoc: { ...s.byDoc, [doc.id]: mode } }));
  void rememberViewMode('data', doc.name, mode);
}
