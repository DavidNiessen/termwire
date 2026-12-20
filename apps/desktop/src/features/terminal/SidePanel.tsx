// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Terminal side panel: snippets, command history, themes, the local AI prompt and the ports
 * its programs listen on. It is laid out like the host inspector (same surface, header and
 * cards), so both side columns match.
 */
import { useQuery } from '@tanstack/react-query';
import { Code2, EthernetPort, History, Palette, Play, Sparkles, X } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/controls';
import { SearchInput, Textarea } from '@/components/ui/input';
import { Card } from '@/components/ui/misc';
import { cn } from '@/lib/cn';
import { EMPTY } from '@/lib/empty';
import { commands, errorMessage } from '@/lib/ipc';
import { useGroups, useHosts, useSaveHost, useSettings, useSnippets } from '@/lib/queries';
import { useApp, type SidePanelView, type TerminalTab } from '@/stores/app';

import { DEFAULT_AI_SETTINGS, type AiSettings } from '../ai/settings';
import { PortsPanel } from '../ports/PortsPanel';
import { portsReach } from '../ports/actions';
import { arrowFocus } from '../focus/arrowFocus';
import { inheritedTerminal } from '../hosts/model';
import { renderSnippet, snippetVariables } from '../snippets/SnippetsView';
import { setProfileTheme, tabProfile, useProfiles } from './profiles';
import { terminalRegistry, typeText } from './registry';
import { DEFAULT_TERMINAL_SETTINGS, type TerminalSettings } from './settings';
import { TERMINAL_THEMES, findTheme, themePreviewBackground } from './themes';

export function TerminalSidePanel({
  tabId,
  hostId: givenHostId,
  variant = 'column',
}: {
  tabId: string;
  hostId: string | null;
  /**
   * The content of a column beside the terminal (its width is the column's) or of a bottom
   * sheet (phones, tablets).
   */
  variant?: 'column' | 'sheet';
}) {
  const { t } = useTranslation();
  // The terminal itself (also a workspace's pane, whose host the caller does not know).
  const tab = useApp((s) =>
    s.tabs.find((x): x is TerminalTab => x.id === tabId && x.kind === 'terminal'),
  );
  const hostId = tab ? tab.hostId : givenHostId;
  const panel = useApp((s) => s.sidePanelView);
  const setPanel = useApp((s) => s.setSidePanelView);
  const setSidePanelOpen = useApp((s) => s.setSidePanelOpen);
  const { settings: ai } = useSettings<AiSettings>('ai', DEFAULT_AI_SETTINGS);
  const { settings: terminal } = useSettings<TerminalSettings>(
    'terminal',
    DEFAULT_TERMINAL_SETTINGS,
  );
  const reach = tab ? portsReach(tab) : null;
  const tabs: { id: SidePanelView; icon: ReactNode; label: string }[] = [
    { id: 'snippets', icon: <Code2 />, label: t('nav.snippets') },
    { id: 'history', icon: <History />, label: t('terminal.history.title') },
    { id: 'themes', icon: <Palette />, label: t('terminal.themes') },
    ...(ai.enabled ? [{ id: 'ai' as const, icon: <Sparkles />, label: t('ai.short') }] : []),
    ...(reach && terminal.detectPorts
      ? [{ id: 'ports' as const, icon: <EthernetPort />, label: t('ports.title') }]
      : []),
  ];
  const current = tabs.find((x) => x.id === panel) ?? tabs[0];
  return (
    <aside
      aria-label={t('terminal.sidePanel')}
      className={cn(
        'flex flex-col',
        variant === 'column'
          ? 'animate-slide-in-right min-w-0 flex-1'
          : 'h-[min(70dvh,640px)] w-full',
      )}
    >
      <div className="flex h-12 shrink-0 items-center justify-between px-4">
        <h2 className="text-[14px] font-semibold">{current?.label}</h2>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={t('common.close')}
          onClick={() => setSidePanelOpen(false)}
        >
          <X className="size-4" />
        </Button>
      </div>
      <div className="px-4 pb-3">
        {/* ←/→ move between the panel's views (Enter or Space shows one). */}
        {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions */}
        <div
          className="border-border flex gap-0.5 rounded-[var(--radius-control)] border p-0.5"
          role="group"
          aria-label={t('terminal.sidePanel')}
          onKeyDown={(e) => arrowFocus(e, e.currentTarget, 'button', 'horizontal')}
        >
          {tabs.map((x) => (
            <button
              key={x.id}
              type="button"
              aria-label={x.label}
              aria-pressed={current?.id === x.id}
              title={x.label}
              onClick={() => setPanel(x.id)}
              className={cn(
                'flex h-7 min-w-0 flex-1 items-center justify-center rounded-[6px] transition-colors pointer-coarse:h-10 [&>svg]:size-4',
                current?.id === x.id
                  ? 'bg-text/[0.08] text-accent-text'
                  : 'text-muted hover:bg-text/[0.05] hover:text-text',
              )}
            >
              {x.icon}
            </button>
          ))}
        </div>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-4 pb-4">
        {current?.id === 'snippets' && <SnippetList tabId={tabId} />}
        {current?.id === 'history' && <HistoryList tabId={tabId} hostId={hostId} />}
        {current?.id === 'themes' && <ThemeList tab={tab} hostId={hostId} />}
        {current?.id === 'ai' && <AiPrompt tabId={tabId} />}
        {current?.id === 'ports' && tab && reach ? (
          <PortsPanel tab={tab} reach={reach} settings={terminal} />
        ) : null}
      </div>
    </aside>
  );
}

function SnippetList({ tabId }: { tabId: string }) {
  const { t } = useTranslation();
  const snippets = useSnippets().data ?? EMPTY;
  const [q, setQ] = useState('');
  const run = (script: string, execute: boolean, all: boolean) => {
    if (snippetVariables(script).some((v) => !v.default)) {
      toast.error(t('snippets.needsVariables'));
      return;
    }
    const targets = all
      ? useApp
          .getState()
          .tabs.filter((x) => x.kind === 'terminal' && x.status === 'connected')
          .map((x) => x.id)
      : [tabId];
    typeText(targets, renderSnippet(script, {}), execute);
    terminalRegistry.get(tabId)?.focus();
  };
  return (
    <div className="grid gap-2">
      <SearchInput
        aria-label={t('common.search')}
        placeholder={t('snippets.search')}
        value={q}
        onValueChange={setQ}
      />
      {snippets
        .filter((s) => !q || `${s.label} ${s.script}`.toLowerCase().includes(q.toLowerCase()))
        .map((s) => (
          <section
            key={s.id}
            className="bg-surface-2 border-border rounded-[var(--radius-card)] border p-4"
            onDoubleClick={() => run(s.script, true, false)}
          >
            <h3 className="truncate text-[13.5px] font-semibold">{s.label}</h3>
            <pre className="bg-text/[0.05] text-muted mt-2 line-clamp-3 rounded-[6px] px-2.5 py-1.5 font-mono text-[11px] whitespace-pre-wrap">
              {s.script}
            </pre>
            <div className="mt-3 flex flex-wrap gap-1">
              <Button size="sm" variant="primary" onClick={() => run(s.script, true, false)}>
                <Play className="size-3" />
                {t('snippets.run')}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => run(s.script, false, false)}>
                {t('snippets.paste')}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => run(s.script, true, true)}>
                {t('snippets.runAll')}
              </Button>
            </div>
          </section>
        ))}
    </div>
  );
}

function HistoryList({ tabId, hostId }: { tabId: string; hostId: string | null }) {
  const { t } = useTranslation();
  const history =
    useQuery({ queryKey: ['history', hostId], queryFn: () => commands.historyList(hostId, 200) })
      .data ?? EMPTY;
  if (history.length === 0) {
    return (
      <Card className="p-4">
        <p className="text-subtle text-center text-[13px]">{t('terminal.noHistory')}</p>
      </Card>
    );
  }
  return (
    <section className="bg-surface-2 border-border grid gap-0.5 rounded-[var(--radius-card)] border p-1.5">
      {history.map((h, i) => (
        <button
          key={`${h.command}-${String(i)}`}
          type="button"
          className="hover:bg-text/[0.05] flex items-start gap-2 rounded-[var(--radius-tab)] px-2.5 py-1.5 text-left font-mono text-[12px]"
          onClick={() => typeText([tabId], h.command)}
          onDoubleClick={() => typeText([tabId], h.command, true)}
        >
          <span className="line-clamp-2 min-w-0 flex-1 break-all">{h.command}</span>
          {h.count > 1 ? <Badge className="shrink-0">{h.count}×</Badge> : null}
        </button>
      ))}
    </section>
  );
}

function ThemeList({ tab, hostId }: { tab: TerminalTab | undefined; hostId: string | null }) {
  const { t } = useTranslation();
  const hosts = useHosts().data ?? EMPTY;
  const groups = useGroups().data ?? EMPTY;
  const save = useSaveHost();
  const host = hosts.find((h) => h.id === hostId);
  // What the host's terminal shows: its own values or those of its groups.
  const inherited = host ? inheritedTerminal(host, groups) : null;
  const terminal = useSettings<TerminalSettings>('terminal', DEFAULT_TERMINAL_SETTINGS);
  const profiles = useProfiles();
  // A local shell takes its theme from its terminal profile (or, without one, the default).
  const local = !host && tab?.protocol === 'local';
  const profile = local ? tabProfile(profiles, tab) : undefined;
  const current = host
    ? (inherited?.theme ?? terminal.settings.theme)
    : local
      ? (profile?.theme ?? terminal.settings.theme)
      : null;
  const pick = (id: string) => {
    if (host) {
      save.mutate({
        ...host,
        config: { ...host.config, terminal: { ...host.config.terminal, theme: id } },
      });
    } else if (profile) {
      setProfileTheme(profile.id, id).catch((e: unknown) => toast.error(errorMessage(e)));
    } else if (local) {
      terminal.update({ theme: id });
    }
  };
  const canPick = Boolean(host) || local;
  return (
    <div className="grid gap-2">
      {!canPick ? (
        <Card className="p-4">
          <p className="text-muted text-[13px]">{t('terminal.themeQuickOnly')}</p>
        </Card>
      ) : null}
      {local ? (
        <Card className="flex items-center gap-2 p-4">
          <span className="text-muted min-w-0 flex-1 text-[13px]">
            {profile
              ? t('terminal.themeForProfile', { name: profile.name })
              : t('terminal.themeForLocal')}
          </span>
          {profile?.theme ? (
            <Button
              size="sm"
              variant="secondary"
              onClick={() =>
                setProfileTheme(profile.id, null).catch((e: unknown) =>
                  toast.error(errorMessage(e)),
                )
              }
            >
              {t('terminal.themeUseDefault')}
            </Button>
          ) : null}
        </Card>
      ) : null}
      {host ? (
        <Card className="flex items-center gap-2 p-4">
          <span className="text-muted flex-1 text-[13px]">{t('hosts.fontSize')}</span>
          {[-1, 1].map((d) => (
            <Button
              key={d}
              size="sm"
              variant="secondary"
              onClick={() =>
                save.mutate({
                  ...host,
                  config: {
                    ...host.config,
                    terminal: {
                      ...host.config.terminal,
                      fontSize: Math.min(
                        32,
                        Math.max(8, (inherited?.fontSize ?? terminal.settings.fontSize) + d),
                      ),
                    },
                  },
                })
              }
            >
              {d < 0 ? 'A−' : 'A+'}
            </Button>
          ))}
        </Card>
      ) : null}
      <Card className="grid grid-cols-2 gap-2 p-3">
        {TERMINAL_THEMES.map((th) => {
          const c = findTheme(th.id, 'dark').colors;
          return (
            <button
              key={th.id}
              type="button"
              disabled={!canPick}
              aria-pressed={current === th.id}
              onClick={() => pick(th.id)}
              className={cn(
                'hover:bg-text/[0.05] rounded-[var(--radius-control)] p-1.5 text-left ring-2 ring-transparent ring-inset disabled:opacity-50',
                current === th.id && 'ring-accent',
              )}
            >
              <div
                className="flex h-9 items-center gap-1 rounded-md px-2"
                style={{ background: themePreviewBackground(findTheme(th.id, 'dark')) }}
              >
                {[c.red, c.green, c.yellow, c.blue, c.magenta].map((col, i) => (
                  <span
                    key={String(i)}
                    className="h-1.5 flex-1 rounded-full"
                    style={{ background: col }}
                  />
                ))}
              </div>
              <div className="truncate px-0.5 pt-1.5 text-[12px] font-medium">{th.name}</div>
            </button>
          );
        })}
      </Card>
    </div>
  );
}

function AiPrompt({ tabId }: { tabId: string }) {
  const { t } = useTranslation();
  const { settings: terminal } = useSettings<TerminalSettings>(
    'terminal',
    DEFAULT_TERMINAL_SETTINGS,
  );
  const [prompt, setPrompt] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{
    command: string;
    explanation: string;
    risk: string;
  } | null>(null);
  const generate = async () => {
    setBusy(true);
    try {
      const handle = terminalRegistry.get(tabId);
      const selection = handle?.term.getSelection() ?? '';
      setResult(
        await commands.aiGenerateCommand(
          prompt,
          handle?.sessionId() ?? null,
          selection || null,
          null,
        ),
      );
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="grid gap-2">
      <Card className="grid gap-3 p-4">
        <Textarea
          aria-label={t('ai.prompt')}
          rows={3}
          placeholder={t('ai.promptPlaceholder')}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void generate();
            }
          }}
        />
        <Button
          variant="primary"
          loading={busy}
          disabled={!prompt.trim()}
          onClick={() => void generate()}
        >
          <Sparkles className="size-4" />
          {t('ai.generate')}
        </Button>
        {terminal.aiHashPrompt ? (
          <p className="text-subtle text-[11px]">
            {t('ai.hashTip')} <kbd className="font-mono">{t('ai.hashTipExample')}</kbd>
          </p>
        ) : null}
      </Card>
      {result ? (
        <Card className="grid gap-2 p-4">
          <code className="selectable bg-text/[0.05] rounded-[6px] px-2.5 py-1.5 font-mono text-[12px] break-all">
            {result.command}
          </code>
          <p className="text-muted text-xs">{result.explanation}</p>
          <Badge
            tone={
              result.risk === 'low' ? 'success' : result.risk === 'medium' ? 'warning' : 'danger'
            }
          >
            {t(`ai.risk.${result.risk}`)}
          </Badge>
          <Button size="sm" onClick={() => typeText([tabId], result.command)}>
            {t('ai.insert')}
          </Button>
          <p className="text-subtle text-[11px]">{t('ai.neverAutoRun')}</p>
        </Card>
      ) : null}
    </div>
  );
}
