// SPDX-License-Identifier: GPL-3.0-or-later
/** The panels of the editor's sidebar, in rail order. */
import { Files } from 'lucide-react';
import type { ReactNode } from 'react';

import type { EditorTab } from '@/stores/app';

import type { ShortcutId } from '../palette/shortcuts';
import type { EditorWorkspace, SidebarView } from './store';

export interface SidebarPanelDef {
  id: SidebarView;
  /** i18n key of the panel's name. */
  label: string;
  icon: ReactNode;
  shortcut?: ShortcutId;
  /** The panel's content (the explorer is rendered by the sidebar itself). */
  render: (tab: EditorTab, w: EditorWorkspace) => ReactNode;
}

export const SIDEBAR_PANELS: SidebarPanelDef[] = [
  {
    id: 'explorer',
    label: 'editor.explorer',
    icon: <Files />,
    shortcut: 'toggleSidebar',
    render: () => null,
  },
];
