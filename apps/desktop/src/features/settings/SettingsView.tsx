// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Settings: a sidebar of sections in groups (personalize, workspace, general, intelligence,
 * data) and the open section, or every section filtered while searching. Each section lives
 * in its own file (sections/, and the appearance editor in features/appearance/settings/).
 */
import {
  BookOpen,
  Bot,
  Brain,
  Code2,
  Cloud,
  Info,
  Keyboard,
  Lock,
  Palette,
  Settings2,
  Shield,
  SquareTerminal,
} from 'lucide-react';
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { useEdgeFadeOf } from '@/components/ui/edgeFade';
import { SearchInput } from '@/components/ui/input';
import { PageHeader, SettingsQueryProvider, SubHeadings } from '@/components/ui/misc';
import { ResizablePanel } from '@/components/ui/ResizablePanel';
import { cn } from '@/lib/cn';
import type { VaultStatus } from '@/lib/ipc';
import { useBreakpoint, usePlatform } from '@/lib/platform';
import { PANEL_LIMITS, usePanelWidth, usePanelWidths } from '@/stores/panelWidths';
import { isBusy } from '@/features/appearance/model';
import { useActiveTheme } from '@/features/appearance/resolve';
import { AppearanceSettings } from '@/features/appearance/settings/AppearanceSettings';

import { AgentSettingsCard } from '../agents/AgentSettings';
import { AiSettingsCard } from '../ai/AiSettingsCard';
import { EditorSettingsCards } from '../editor/EditorSettings';
import { FileAssociationsCard } from '../editor/FileAssociationsCard';
import { LspSettingsCard } from '../editor/lsp/LspSettings';
import { arrowFocus } from '../focus/arrowFocus';
import { DefaultTerminalCard } from '../launch/DefaultTerminalCard';
import { QuickTerminalCard } from '../quick/QuickTerminalCard';
import { GuideSection } from '../guide/GuideSection';
import { SyncSettings } from '../sync/SyncSettings';
import type { LockScreenStart } from '../vault-lock/LockScreen';
import { useSettingsTarget, type SettingsSection } from './open';
import { AboutSection } from './sections/AboutSection';
import { GeneralSection } from './sections/GeneralSection';
import { SecuritySection } from './sections/SecuritySection';
import { ShortcutsSection } from './sections/ShortcutsSection';
import { TerminalSection } from './sections/TerminalSection';

type Section = SettingsSection;

/** The headings the sections are grouped under (in this order). */
type Group = 'personalize' | 'workspace' | 'general' | 'intelligence' | 'data' | 'about';

/** The width of the settings view below which its sections are a strip (see `strip`). */
const STRIP_BELOW = 720;

export function SettingsView({
  status,
  onStatus,
  onVaultFlow,
}: {
  status: VaultStatus;
  onStatus: (s: VaultStatus) => void;
  /** Locks the vault and opens the create, restore or pairing screen. */
  onVaultFlow: (start: LockScreenStart) => void;
}) {
  const { t } = useTranslation();
  const bp = useBreakpoint();
  // The sections are a strip above the settings, rather than a column beside them, on a phone
  // and wherever the view is too narrow for both side by side (a small window, side panels).
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    if (!root) return;
    const sizes = new ResizeObserver(([entry]) => {
      if (entry) setNarrow(entry.contentRect.width < STRIP_BELOW);
    });
    sizes.observe(root);
    return () => sizes.disconnect();
  }, [root]);
  const strip = bp === 'phone' || narrow;
  const [nav, setNav] = useState<HTMLElement | null>(null);
  const navFade = useEdgeFadeOf(strip ? nav : null);
  const platform = usePlatform();
  // Over an effect or a picture the list sits on a panel, like the cards beside it. Its corners
  // are as round as the pills inside (18px) plus its padding (8px), so they nest evenly.
  const busy = isBusy(useActiveTheme());
  const navWidth = usePanelWidth('settingsNav');
  const setNavWidth = usePanelWidths((s) => s.setWidth);
  const [section, setSection] = useState<Section>(
    () => useSettingsTarget.getState().target?.section ?? 'appearance',
  );
  // The open section in view in the strip, also when it was opened from elsewhere.
  useEffect(() => {
    if (!strip) return;
    nav
      ?.querySelector(`[data-settings-section="${section}"]`)
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [strip, nav, section]);
  const [query, setQuery] = useState('');
  const content = useRef<HTMLDivElement>(null);
  // Asked to show a section (and card) from elsewhere (`openSettings`): go there, then forget
  // the request. One made before this view showed set the first section above.
  useEffect(() => {
    const scrollTo = (card?: string) => {
      if (!card) return;
      // Once the section has rendered.
      setTimeout(() => {
        document.getElementById(card)?.scrollIntoView({ block: 'start', behavior: 'smooth' });
      }, 50);
    };
    const first = useSettingsTarget.getState().target;
    if (first) {
      useSettingsTarget.setState({ target: null });
      scrollTo(first.card);
    }
    return useSettingsTarget.subscribe(({ target }) => {
      if (!target) return;
      useSettingsTarget.setState({ target: null });
      setQuery('');
      setSection(target.section);
      scrollTo(target.card);
    });
  }, []);
  const q = query.trim().toLowerCase();
  // Another section, or other search results, start at their top rather than where the last
  // one was scrolled to. A card asked for (`openSettings`) is scrolled to once this has run.
  useLayoutEffect(() => {
    content.current?.scrollTo({ top: 0 });
  }, [section, q]);
  const items: { id: Section; group: Group; icon: ReactNode; label: string }[] = [
    { id: 'appearance', group: 'personalize', icon: <Palette />, label: t('settings.appearance') },
    { id: 'terminal', group: 'workspace', icon: <SquareTerminal />, label: t('settings.terminal') },
    { id: 'editor', group: 'workspace', icon: <Code2 />, label: t('settings.editor.title') },
    { id: 'general', group: 'general', icon: <Settings2 />, label: t('settings.general') },
    { id: 'shortcuts', group: 'general', icon: <Keyboard />, label: t('settings.shortcuts') },
    { id: 'ai', group: 'intelligence', icon: <Brain />, label: t('settings.ai') },
    { id: 'agents', group: 'intelligence', icon: <Bot />, label: t('settings.agents') },
    { id: 'security', group: 'data', icon: <Shield />, label: t('settings.security') },
    { id: 'sync', group: 'data', icon: <Cloud />, label: t('settings.sync') },
    { id: 'guide', group: 'about', icon: <BookOpen />, label: t('guide.settingsLabel') },
    { id: 'about', group: 'about', icon: <Info />, label: t('settings.about') },
  ];
  const groupLabel: Record<Group, string | null> = {
    personalize: t('settings.groupPersonalize'),
    workspace: t('settings.groupWorkspace'),
    general: t('settings.groupGeneral'),
    intelligence: t('settings.groupIntelligence'),
    data: t('settings.groupData'),
    about: null,
  };
  const sectionContent = (id: Section) => {
    switch (id) {
      case 'appearance':
        return <AppearanceSettings />;
      case 'terminal':
        return (
          <>
            <TerminalSection />
            <QuickTerminalCard />
            <DefaultTerminalCard />
          </>
        );
      case 'editor':
        return (
          <EditorSettingsCards
            extra={
              platform.mobile ? null : (
                <>
                  <FileAssociationsCard />
                  <LspSettingsCard />
                </>
              )
            }
          />
        );
      case 'security':
        return <SecuritySection status={status} onStatus={onStatus} />;
      case 'sync':
        return <SyncSettings status={status} onRestore={() => onVaultFlow('restore')} />;
      case 'ai':
        return <AiSettingsCard />;
      case 'agents':
        return <AgentSettingsCard />;
      case 'general':
        return <GeneralSection />;
      case 'shortcuts':
        return <ShortcutsSection />;
      case 'guide':
        return <GuideSection />;
      case 'about':
        return <AboutSection />;
    }
  };
  const sectionsNav = (
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
    <nav
      ref={setNav}
      // As a strip, the sections scroll sideways (see `ScrollStrip`).
      style={navFade}
      aria-label={t('nav.settings')}
      onKeyDown={(e) => arrowFocus(e, e.currentTarget, '[data-settings-section]', 'both')}
      className={cn(
        'on-backdrop',
        strip
          ? 'flex shrink-0 [scrollbar-width:none] gap-1 overflow-x-auto px-4 pt-4 sm:px-6'
          : // A column of its own (as wide as the column around it, which the user can
            // resize) that scrolls when the window is too short for every section, on a
            // panel (as tall as its sections) or not.
            [
              'flex min-h-0 flex-col gap-1 overflow-y-auto',
              busy
                ? 'bg-surface-2 border-border glass mt-5 ml-4 max-h-[calc(100%-2.5rem)] rounded-[var(--radius-card)] border p-1.5 sm:ml-6'
                : 'flex-1 pt-5 pr-2 pb-6 pl-4 sm:pl-6',
            ],
      )}
    >
      <SearchInput
        compact
        className={strip ? 'w-44 shrink-0' : 'mb-2'}
        aria-label={t('settings.search')}
        placeholder={t('settings.search')}
        value={query}
        onValueChange={setQuery}
      />
      {items.map((i, n) => (
        <Fragment key={i.id}>
          {!strip && i.group !== items[n - 1]?.group ? (
            <div
              aria-hidden
              className={cn(
                'text-subtle px-2.5 text-[11.5px] font-medium',
                n === 0 ? 'pt-1 pb-1' : 'pt-3 pb-1',
                groupLabel[i.group] ? null : 'h-2 p-0',
              )}
            >
              {groupLabel[i.group]}
            </div>
          ) : null}
          <button
            type="button"
            data-settings-section={i.id}
            aria-current={!q && section === i.id ? 'page' : undefined}
            onClick={() => {
              setQuery('');
              setSection(i.id);
            }}
            className={cn(
              'flex h-8 shrink-0 items-center gap-2.5 rounded-[var(--radius-tab)] px-2.5 text-[13px] font-medium transition-colors duration-150 pointer-coarse:h-11 [&>svg]:size-4',
              !q && section === i.id
                ? 'bg-text/[0.08] text-text [&>svg]:text-accent-text'
                : 'text-muted hover:bg-text/[0.05] hover:text-text',
            )}
          >
            {i.icon}
            {/* Cut short (rather than spilling out) in a narrow column. */}
            <span className="truncate">{i.label}</span>
          </button>
        </Fragment>
      ))}
    </nav>
  );
  return (
    <div ref={setRoot} className="flex h-full min-h-0 flex-col">
      {bp === 'phone' ? null : (
        <PageHeader
          title={t('nav.settings')}
          description={t('settings.intro')}
          className="px-4 pt-4 sm:px-6 sm:pt-5"
        />
      )}
      <div className={cn('flex min-h-0 flex-1', strip ? 'flex-col' : 'flex-row')}>
        {/* The arrow keys move between the sections (Enter or Space opens one). */}
        {strip ? (
          sectionsNav
        ) : (
          <ResizablePanel
            side="right"
            width={navWidth}
            limits={PANEL_LIMITS.settingsNav}
            onWidth={(w) => setNavWidth('settingsNav', w)}
            label={t('panels.settingsNav')}
            className="flex min-h-0 flex-col"
          >
            {sectionsNav}
          </ResizablePanel>
        )}
        <div
          ref={content}
          data-settings-content
          className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 pt-5 pb-8 sm:px-6"
        >
          <div className="mx-auto flex w-full max-w-3xl flex-col gap-3">
            {q ? (
              // Searching: every section, each row and card filtered (see SettingsQueryProvider).
              <SettingsQueryProvider value={q}>
                <div data-settings-search className="flex flex-col gap-3">
                  {items.map((i) => (
                    <div key={i.id} data-settings-group className="flex flex-col gap-3">
                      <h2 className="text-subtle flex items-center gap-2 pt-2 text-[12px] font-medium [&>svg]:size-3.5">
                        {i.icon}
                        {i.label}
                      </h2>
                      <SubHeadings level={3}>{sectionContent(i.id)}</SubHeadings>
                    </div>
                  ))}
                  <p data-settings-empty className="text-muted py-8 text-center text-[13px]">
                    {t('settings.searchNone', { query: query.trim() })}
                  </p>
                </div>
              </SettingsQueryProvider>
            ) : (
              sectionContent(section)
            )}
            <p className="text-subtle flex items-center gap-1.5 pt-2 text-xs">
              <Lock aria-hidden className="size-3.5 shrink-0" />
              {t('settings.storedEncrypted')}
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
