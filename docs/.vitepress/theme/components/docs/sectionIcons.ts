// SPDX-License-Identifier: GPL-3.0-or-later
/** The icon of each docs section, shared by the sidebar and the page header. */
import { BookOpen, Code2, Compass, LifeBuoy, Lightbulb, ShieldCheck } from '@lucide/vue';
import type { Component } from 'vue';

export const SECTION_ICONS: Record<string, Component> = {
  'Getting started': Compass,
  Concepts: Lightbulb,
  Guides: BookOpen,
  Security: ShieldCheck,
  Development: Code2,
  Help: LifeBuoy,
};
