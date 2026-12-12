// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Small drawings of the app for the guide's chapters, made of the app's own colours so they
 * follow the theme. They are decorative: the chapter's text says everything they show.
 */
import {
  ArrowLeftRight,
  ChevronDown,
  Cloud,
  Command,
  FileText,
  FolderSync,
  GripHorizontal,
  KeyRound,
  Laptop,
  Lock,
  QrCode,
  Search,
  Server,
  ShieldCheck,
  Smartphone,
  Square,
  SquareTerminal,
  StickyNote,
  Wifi,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { Logo } from '@/components/Logo';
import { Kbd } from '@/components/ui/controls';
import { cn } from '@/lib/cn';
import { usePlatform } from '@/lib/platform';

import { hotkeyCaps } from '../quick/hotkey';
import { useQuickAvailable, useQuickTerminal } from '../quick/status';

import type { GuideChapter } from './store';

/**
 * A little frame of the app, as it looks: its title bar with compact tabs (the first one active),
 * and under it its panes, rounded cards with small gaps between them.
 */
function Frame({
  tabs,
  children,
  className,
}: {
  tabs: string[];
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'bg-bg border-border relative flex min-w-0 flex-col gap-1 rounded-[var(--radius-card)] border p-1 shadow-[var(--shadow)]',
        className,
      )}
    >
      <div className="flex h-5 items-center gap-1 px-0.5">
        {tabs.map((tab, i) => (
          <span
            key={tab}
            className={cn(
              'flex h-4 min-w-0 items-center gap-1 rounded-[4px] px-1.5 text-[9.5px] font-medium',
              i === 0 ? 'bg-text/[0.08] text-text' : 'text-subtle',
            )}
          >
            <SquareTerminal className="size-2.5 shrink-0" />
            <span className="truncate">{tab}</span>
          </span>
        ))}
      </div>
      <div className="flex min-h-0 flex-1 gap-1">{children}</div>
    </div>
  );
}

/** A pane of a [`Frame`]: a terminal or an editor. */
function Pane({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={cn(
        'bg-surface-1 flex min-w-0 flex-1 flex-col gap-1 rounded-[6px] p-2 font-mono text-[11px] leading-relaxed',
        className,
      )}
    >
      {children}
    </div>
  );
}

function Prompt({ children }: { children: ReactNode }) {
  return (
    <div className="truncate">
      <span className="text-accent-text">❯ </span>
      {children}
    </div>
  );
}

function Out({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('text-muted truncate', className)}>{children}</div>;
}

function Bubble({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <span
      className={cn(
        'bg-accent-soft text-accent-text flex size-11 items-center justify-center rounded-[var(--radius-card)] [&>svg]:size-5',
        className,
      )}
    >
      {children}
    </span>
  );
}

function Welcome() {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col items-center gap-4">
      <Logo className="size-16" />
      <div className="flex flex-wrap justify-center gap-2">
        {[t('guide.art.terminal'), t('guide.art.editor'), t('guide.art.vault')].map((l) => (
          <span key={l} className="bg-text/[0.07] rounded-[6px] px-2.5 py-1 text-xs font-medium">
            {l}
          </span>
        ))}
      </div>
    </div>
  );
}

function Vault() {
  const { t } = useTranslation();
  const rows = [
    { icon: <Server />, label: t('nav.hosts') },
    { icon: <KeyRound />, label: t('nav.keychain') },
    { icon: <StickyNote />, label: t('nav.snippets') },
  ];
  return (
    <div className="bg-surface-1 border-border w-56 rounded-[var(--radius-card)] border p-3 shadow-[var(--shadow)]">
      <div className="mb-2 flex items-center gap-2 text-[13px] font-semibold">
        <ShieldCheck className="text-accent-text size-4" />
        {t('nav.vault')}
      </div>
      {rows.map((r) => (
        <div
          key={r.label}
          className="border-border flex items-center gap-2 border-t py-1.5 text-xs [&>svg]:size-3.5"
        >
          {r.icon}
          <span className="flex-1">{r.label}</span>
          <Lock className="text-subtle" />
        </div>
      ))}
    </div>
  );
}

function Connect() {
  const { t } = useTranslation();
  return (
    <div className="flex w-full max-w-xs flex-col gap-2">
      <div className="bg-surface-2 border-border-input flex h-8 items-center gap-2 rounded-[var(--radius-control)] border px-2.5 text-[12px] shadow-[var(--shadow)]">
        <Search className="text-subtle size-3.5" />
        <span className="font-mono">ssh alice@example.com</span>
        <span className="bg-accent h-4 w-px animate-pulse" />
      </div>
      <div className="text-muted pl-2.5 text-[11px]">
        {t('guide.art.pressEnter', { target: 'alice@example.com' })}
      </div>
    </div>
  );
}

function Device({ icon, label }: { icon: ReactNode; label: string }) {
  return (
    <div className="flex flex-col items-center gap-1.5">
      <Bubble>{icon}</Bubble>
      <span className="text-muted text-[11px] font-medium">{label}</span>
    </div>
  );
}

function Devices() {
  const { t } = useTranslation();
  return (
    <div className="flex items-center gap-4">
      <Device icon={<Laptop />} label={t('guide.art.hasVault')} />
      <div className="flex flex-col items-center gap-1">
        <QrCode className="size-9" />
        <span className="font-mono text-[11px] font-semibold tracking-wider">K7QM-2XPA</span>
        <span className="text-subtle flex items-center gap-1 text-[10px]">
          <Wifi className="size-3" />
          {t('guide.art.sameWifi')}
        </span>
      </div>
      <Device icon={<Smartphone />} label={t('guide.art.newDevice')} />
    </div>
  );
}

function Sync() {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col items-center gap-3">
      <div className="flex items-center gap-3">
        <Bubble>
          <Laptop />
        </Bubble>
        <ArrowLeftRight className="text-subtle size-4" />
        <div className="flex flex-col items-center gap-1">
          <Bubble className="bg-text/[0.07] text-text">
            <FolderSync />
          </Bubble>
          <span className="text-subtle flex items-center gap-1 text-[10px]">
            <Cloud className="size-3" />
            {t('guide.art.yourStorage')}
          </span>
        </div>
        <ArrowLeftRight className="text-subtle size-4" />
        <Bubble>
          <Smartphone />
        </Bubble>
      </div>
      <span className="bg-primary text-primary-fg flex h-7 items-center rounded-[var(--radius-control)] px-3 text-[12.5px] font-medium">
        {t('sync.syncNow')}
      </span>
    </div>
  );
}

function Files() {
  return (
    <Frame tabs={['server']} className="h-36 w-full max-w-sm">
      <Pane>
        <Prompt>tw notes.txt</Prompt>
        <Prompt>
          <span className="bg-accent inline-block h-3 w-1.5 align-middle" />
        </Prompt>
      </Pane>
      <Pane>
        <div className="text-subtle flex items-center gap-1">
          <FileText className="size-3" />
          notes.txt
        </div>
        <Out className="text-text">Buy milk</Out>
        <Out>Renew certificate</Out>
        <Out>Back up photos</Out>
      </Pane>
    </Frame>
  );
}

function Background() {
  const { t } = useTranslation();
  return (
    <Frame tabs={['server']} className="w-full max-w-sm">
      <Pane>
        <div className="glass-pop absolute top-8 right-2.5 flex items-center gap-1.5 rounded-[6px] border py-0.5 pr-0.5 pl-1.5 font-sans text-[10px] shadow-[var(--shadow)]">
          <span className="bg-success size-1.5 animate-pulse rounded-full" />
          <span className="font-mono">./backup.sh</span>
          <span className="text-subtle">2:14</span>
          <ChevronDown className="text-subtle size-3" />
          <span
            className="bg-text/[0.08] flex size-4 items-center justify-center rounded-[4px]"
            title={t('guide.art.stop')}
          >
            <Square className="size-2" />
          </span>
        </div>
        <Prompt>./backup.sh &amp;</Prompt>
        <Out>[1] 4127</Out>
        <Prompt>ls</Prompt>
        <Out>notes.txt photos</Out>
        <Prompt>
          <span className="bg-accent inline-block h-3 w-1.5 align-middle" />
        </Prompt>
      </Pane>
    </Frame>
  );
}

function Blocks() {
  return (
    <Frame tabs={['server']} className="w-full max-w-xs">
      {/* Blocks are set apart by lines; a failed one is tinted, with a bar at its start. */}
      <Pane className="divide-border gap-0 divide-y overflow-hidden p-0">
        <div className="px-2.5 py-1.5">
          <Prompt>ls</Prompt>
          <Out>notes.txt photos</Out>
        </div>
        <div className="bg-danger-soft relative px-2.5 py-1.5">
          <span className="bg-danger absolute inset-y-0 left-0 w-0.5" />
          <Prompt>cat todo.txt</Prompt>
          <Out className="text-danger">No such file or directory</Out>
        </div>
        <div className="px-2.5 py-1.5">
          <Prompt>
            <span className="bg-accent inline-block h-3 w-1.5 align-middle" />
          </Prompt>
        </div>
      </Pane>
    </Frame>
  );
}

function Shortcuts() {
  const { t } = useTranslation();
  return (
    <div className="glass-pop w-full max-w-xs rounded-[14px] border p-1.5 shadow-[var(--shadow)]">
      <div className="bg-surface-2 border-border-input mb-1 flex h-7 items-center gap-2 rounded-[var(--radius-control)] border px-2 text-[12px]">
        <Command className="text-subtle size-3.5" />
        <span className="text-subtle">{t('guide.art.paletteSearch')}</span>
      </div>
      {[t('hosts.newHost'), t('nav.settings'), t('lock.lockNow')].map((l, i) => (
        <div
          key={l}
          className={cn(
            'flex h-7 items-center rounded-[var(--radius-tab)] px-2 text-[12px]',
            i === 0 && 'bg-text/[0.08]',
          )}
        >
          {l}
        </div>
      ))}
    </div>
  );
}

/** The shortcut the quick terminal has, or one it could have, as key caps. */
function useQuickCaps(): string[] {
  const platform = usePlatform();
  const quick = useQuickTerminal(useQuickAvailable());
  const kind = platform.kind === 'macos' || platform.kind === 'windows' ? platform.kind : 'linux';
  const fallback = kind === 'windows' ? 'Ctrl+Space' : 'Ctrl+Shift+Space';
  return hotkeyCaps(quick.data?.hotkey ?? quick.data?.defaultHotkey ?? fallback, kind);
}

/** Another app's window, and the quick terminal over it with its grab bar, on a shortcut. */
function Quick() {
  const caps = useQuickCaps();
  return (
    <div className="flex w-full max-w-sm flex-col items-center gap-3">
      <div className="relative h-36 w-full">
        {/* Whatever app is in front: a plain window, faded. */}
        <div className="bg-surface-1 border-border absolute inset-0 flex flex-col gap-1.5 rounded-[var(--radius-card)] border p-2.5 opacity-60">
          <div className="flex gap-1">
            {[0, 1, 2].map((i) => (
              <span key={i} className="bg-text/15 size-1.5 rounded-full" />
            ))}
          </div>
          <span className="bg-text/10 h-1.5 w-2/3 rounded-[2px]" />
          <span className="bg-text/10 h-1.5 w-1/2 rounded-[2px]" />
          <span className="bg-text/10 h-1.5 w-3/5 rounded-[2px]" />
          <span className="bg-text/10 h-1.5 w-2/5 rounded-[2px]" />
        </div>
        <div className="bg-bg border-border absolute inset-x-8 top-4 bottom-3 flex flex-col rounded-[var(--radius-card)] border px-1 pb-1 shadow-[var(--shadow)]">
          <div className="text-subtle flex h-4 items-center justify-center">
            <GripHorizontal className="size-3" />
          </div>
          <Pane>
            <Prompt>git status</Prompt>
            <Out>nothing to commit, working tree clean</Out>
            <Prompt>
              <span className="bg-accent inline-block h-3 w-1.5 align-middle" />
            </Prompt>
          </Pane>
        </div>
      </div>
      <span className="flex gap-1">
        {caps.map((k, i) => (
          <Kbd key={`${k}-${String(i)}`}>{k}</Kbd>
        ))}
      </span>
    </div>
  );
}

const ART: Record<GuideChapter, () => ReactNode> = {
  welcome: Welcome,
  vault: Vault,
  connect: Connect,
  devices: Devices,
  sync: Sync,
  files: Files,
  background: Background,
  blocks: Blocks,
  quick: Quick,
  shortcuts: Shortcuts,
};

/** The drawing for `chapter`, on a soft panel. */
export function GuideIllustration({ chapter }: { chapter: GuideChapter }) {
  const Art = ART[chapter];
  return (
    <div
      aria-hidden
      className="bg-text/[0.04] border-border flex min-h-44 items-center justify-center rounded-[var(--radius-card)] border px-4 py-6 select-none"
    >
      <Art />
    </div>
  );
}
