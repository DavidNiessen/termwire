// SPDX-License-Identifier: GPL-3.0-or-later
/** The panels of the editor's sidebar, in rail order. */
import { CircleAlert, Files, GitBranch, ListTree, Search } from 'lucide-react';
import type { ReactNode } from 'react';

import type { EditorTab } from '@/stores/app';

import type { ShortcutId } from '../palette/shortcuts';
import { GitPanel } from './git/GitPanel';
import { OutlinePanel } from './OutlinePanel';
import { ProblemsPanel } from './ProblemsPanel';
import { SearchPanel } from './SearchPanel';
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
  {
    id: 'search',
    label: 'editor.search',
    icon: <Search />,
    shortcut: 'findInFiles',
    render: (tab) => <SearchPanel tab={tab} />,
  },
  {
    id: 'git',
    label: 'git.changes',
    icon: <GitBranch />,
    shortcut: 'sourceControl',
    render: (tab) => <GitPanel tab={tab} />,
  },
  {
    id: 'outline',
    label: 'editor.outline',
    icon: <ListTree />,
    render: (tab) => <OutlinePanel tab={tab} />,
  },
  {
    id: 'problems',
    label: 'editor.problems',
    icon: <CircleAlert />,
    shortcut: 'problems',
    render: (tab) => <ProblemsPanel tab={tab} />,
  },
];
