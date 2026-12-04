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
  KeyRound,
  Laptop,
  Lock,
  QrCode,
  Search,
  Server,
  ShieldCheck,
  Smartphone,
  Square,
  StickyNote,
  Wifi,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { Logo } from '@/components/Logo';
import { cn } from '@/lib/cn';

import type { GuideChapter } from './store';

/** A little window with a title bar, as terminals and editors look in the app. */
function Window({
  title,
  children,
  className,
}: {
  title?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'bg-surface-1 border-border relative flex min-w-0 flex-col overflow-hidden rounded-xl border shadow-[var(--shadow)]',
        className,
      )}
    >
      <div className="border-border flex h-6 items-center gap-1.5 border-b px-2.5">
        <span className="bg-text/15 size-2 rounded-full" />
        <span className="bg-text/15 size-2 rounded-full" />
        <span className="bg-text/15 size-2 rounded-full" />
        {title ? <span className="text-subtle ml-1.5 truncate text-[10px]">{title}</span> : null}
      </div>
      <div className="flex flex-1 flex-col gap-1 p-2.5 font-mono text-[11px] leading-relaxed">
        {children}
      </div>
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
        'bg-accent-soft text-accent-text flex size-12 items-center justify-center rounded-2xl [&>svg]:size-6',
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
          <span key={l} className="bg-text/[0.07] rounded-full px-3 py-1 text-xs font-bold">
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
    <div className="bg-surface-1 border-border w-56 rounded-2xl border p-3 shadow-[var(--shadow)]">
      <div className="mb-2 flex items-center gap-2 text-[13px] font-extrabold">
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
      <div className="bg-surface-1 border-border-input flex h-9 items-center gap-2 rounded-full border px-3 text-[12px] shadow-[var(--shadow)]">
        <Search className="text-subtle size-3.5" />
        <span className="font-mono">ssh alice@example.com</span>
        <span className="bg-accent h-4 w-px animate-pulse" />
      </div>
      <div className="text-muted pl-3 text-[11px]">
        {t('guide.art.pressEnter', { target: 'alice@example.com' })}
      </div>
    </div>
  );
}

function Device({ icon, label }: { icon: ReactNode; label: string }) {
  return (
    <div className="flex flex-col items-center gap-1.5">
      <Bubble>{icon}</Bubble>
      <span className="text-muted text-[11px] font-bold">{label}</span>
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
        <span className="font-mono text-[11px] font-bold tracking-wider">K7QM-2XPA</span>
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
      <span className="bg-primary text-primary-fg rounded-full px-3.5 py-1 text-xs font-bold">
        {t('sync.syncNow')}
      </span>
    </div>
  );
}

function Files() {
  return (
    <div className="flex w-full max-w-sm gap-2">
      <Window title="server" className="flex-1">
        <Prompt>tw notes.txt</Prompt>
        <Prompt>
          <span className="bg-accent inline-block h-3 w-1.5 align-middle" />
        </Prompt>
      </Window>
      <Window title="notes.txt" className="flex-1">
        <div className="text-subtle flex items-center gap-1">
          <FileText className="size-3" />
          notes.txt
        </div>
        <Out className="text-text">Buy milk</Out>
        <Out>Renew certificate</Out>
        <Out>Back up photos</Out>
      </Window>
    </div>
  );
}

function Background() {
  const { t } = useTranslation();
  return (
    <Window title="server" className="w-full max-w-sm">
      <div className="absolute top-8 right-2 flex items-center gap-1.5 rounded-full border border-[var(--glass-border)] bg-[var(--glass-pop)] py-0.5 pr-1 pl-2 font-sans text-[10px] shadow-[var(--shadow)]">
        <span className="bg-success size-1.5 animate-pulse rounded-full" />
        <span className="font-mono">./backup.sh</span>
        <span className="text-subtle">2:14</span>
        <ChevronDown className="text-subtle size-3" />
        <span
          className="bg-text/[0.08] flex size-4 items-center justify-center rounded-full"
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
    </Window>
  );
}

function Blocks() {
  return (
    <div className="flex w-full max-w-xs flex-col gap-1.5 font-mono text-[11px]">
      <div className="bg-surface-1 border-border rounded-lg border px-2.5 py-1.5">
        <Prompt>ls</Prompt>
        <Out>notes.txt photos</Out>
      </div>
      <div className="bg-danger-soft border-danger rounded-lg border border-l-4 px-2.5 py-1.5">
        <Prompt>cat todo.txt</Prompt>
        <Out className="text-danger">No such file or directory</Out>
      </div>
      <div className="px-2.5 py-1">
        <Prompt>
          <span className="bg-accent inline-block h-3 w-1.5 align-middle" />
        </Prompt>
      </div>
    </div>
  );
}

function Shortcuts() {
  const { t } = useTranslation();
  return (
    <div className="bg-surface-1 border-border w-full max-w-xs rounded-2xl border p-2 shadow-[var(--shadow)]">
      <div className="border-border flex items-center gap-2 border-b px-1.5 pb-2 text-[12px]">
        <Command className="text-subtle size-3.5" />
        <span className="text-subtle">{t('guide.art.paletteSearch')}</span>
      </div>
      {[t('hosts.newHost'), t('nav.settings'), t('lock.lockNow')].map((l, i) => (
        <div
          key={l}
          className={cn(
            'mt-1 rounded-lg px-2 py-1 text-[12px] font-bold',
            i === 0 && 'bg-text/[0.08]',
          )}
        >
          {l}
        </div>
      ))}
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
  shortcuts: Shortcuts,
};

/** The drawing for `chapter`, on a soft panel. */
export function GuideIllustration({ chapter }: { chapter: GuideChapter }) {
  const Art = ART[chapter];
  return (
    <div
      aria-hidden
      className="bg-text/[0.04] border-border flex min-h-44 items-center justify-center rounded-2xl border px-4 py-6 select-none"
    >
      <Art />
    </div>
  );
}
