// SPDX-License-Identifier: GPL-3.0-or-later
/** The icon of each docs section, shared by the sidebar and the page header. */
import {
  Code2,
  Compass,
  Database,
  FileCode2,
  GraduationCap,
  LifeBuoy,
  Network,
  Palette,
  ShieldCheck,
  Sparkles,
  SquareTerminal,
} from '@lucide/vue';
import type { Component } from 'vue';

export const SECTION_ICONS: Record<string, Component> = {
  'Get started': Compass,
  'The basics': GraduationCap,
  Terminal: SquareTerminal,
  'Files & editor': FileCode2,
  Connections: Network,
  'Your data': Database,
  Customize: Palette,
  'AI (optional)': Sparkles,
  Help: LifeBuoy,
  Security: ShieldCheck,
  Development: Code2,
};
