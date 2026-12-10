// SPDX-License-Identifier: GPL-3.0-or-later
import {
  ArchiveRestore,
  ArrowRightLeft,
  Check,
  ChevronsUpDown,
  Code2,
  Fingerprint,
  History,
  KeyRound,
  ListChecks,
  Lock,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Server,
  Smartphone,
  Trash2,
  Vault,
} from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { Logo } from '@/components/Logo';
import { Tooltip } from '@/components/ui/controls';
import { DropdownMenu, type MenuItemDef } from '@/components/ui/overlay';
import { cn } from '@/lib/cn';
import {
  useForwards,
  useHosts,
  useKeys,
  useKnownHosts,
  useRunbooks,
  useSnippets,
} from '@/lib/queries';
import type { VaultStatus } from '@/lib/ipc';
import { useApp, type VaultSection } from '@/stores/app';

import { arrowFocus } from '../features/focus/arrowFocus';
import { DeleteVaultDialog } from '../features/vault-lock/DeleteVaultDialog';
import type { LockScreenStart } from '../features/vault-lock/LockScreen';

export const SECTIONS: { id: VaultSection; icon: ReactNode; key: string }[] = [
  { id: 'hosts', icon: <Server />, key: 'nav.hosts' },
  { id: 'keychain', icon: <KeyRound />, key: 'nav.keychain' },
  { id: 'forwarding', icon: <ArrowRightLeft />, key: 'nav.forwarding' },
  { id: 'snippets', icon: <Code2 />, key: 'nav.snippets' },
  { id: 'runbooks', icon: <ListChecks />, key: 'nav.runbooks' },
  { id: 'knownHosts', icon: <Fingerprint />, key: 'nav.knownHosts' },
  { id: 'logs', icon: <History />, key: 'nav.logs' },
];

/** Item counts shown next to each section, from the already-cached vault lists. */
function useSectionCounts(): Partial<Record<VaultSection, number>> {
  const hosts = useHosts().data?.length;
  const keys = useKeys().data?.length;
  const forwards = useForwards().data?.length;
  const snippets = useSnippets().data?.length;
  const runbooks = useRunbooks().data?.length;
  const knownHosts = useKnownHosts().data?.length;
  return { hosts, keychain: keys, forwarding: forwards, snippets, runbooks, knownHosts };
}

/**
 * The vault this window has open, with a reminder that it is unlocked. Opens the vault
 * switcher: the vaults on this device, create / restore / pair, and lock. Used in the sidebar
 * and in the phone layout's top bar.
 */
export function VaultBadge({
  status,
  compact,
  className,
  onLock,
  onSwitchVault,
  onVaultFlow,
  onStatus,
}: {
  status: VaultStatus;
  compact: boolean;
  /** Extra classes for the full (not compact) trigger, e.g. to drop its bottom margin. */
  className?: string;
  onLock: () => void;
  onSwitchVault: (name: string) => void;
  onVaultFlow: (start: LockScreenStart) => void;
  onStatus: (s: VaultStatus) => void;
}) {
  const { t } = useTranslation();
  const [deleting, setDeleting] = useState(false);
  const name = status.active ?? '';
  const items: MenuItemDef[] = [
    ...status.vaults.map((v) => ({
      label: (
        <span className="flex items-center justify-between gap-3">
          <span className="truncate">{v}</span>
          <span className="text-subtle text-[11px] font-semibold">
            {v === name ? t('nav.unlocked') : t('vaults.locked')}
          </span>
        </span>
      ),
      icon: v === name ? <Check /> : <Vault />,
      onSelect: v === name ? undefined : () => onSwitchVault(v),
    })),
    { separator: true },
    { label: t('vaults.create'), icon: <Plus />, onSelect: () => onVaultFlow('create') },
    { label: t('lock.restore'), icon: <ArchiveRestore />, onSelect: () => onVaultFlow('restore') },
    { label: t('lock.pairDevice'), icon: <Smartphone />, onSelect: () => onVaultFlow('pair') },
    { separator: true },
    { label: t('lock.lockNow'), icon: <Lock />, onSelect: onLock },
    { label: t('vaults.deleteMenu'), icon: <Trash2 />, onSelect: () => setDeleting(true) },
  ];
  // Starts with what it shows (the vault and that it is unlocked), as a voice command names it.
  const switcher = t('vaults.switcher', { name, status: t('nav.unlocked') });
  const trigger = compact ? (
    <button type="button" aria-label={switcher} className="relative mb-3 rounded-full">
      <Logo title={name} className="size-8" />
      <span
        className="bg-success ring-sidebar absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full ring-2"
        aria-hidden
      />
    </button>
  ) : (
    <button
      type="button"
      aria-label={switcher}
      className={cn(
        'bg-text/[0.06] hover:bg-text/[0.09] glass-edge border-border mb-5 flex w-full items-center gap-2.5 rounded-[16px] border p-2.5 text-left transition-colors',
        className,
      )}
    >
      <Logo className="size-8" />
      <div className="min-w-0 flex-1">
        <div className="truncate text-[14px] leading-tight font-extrabold">{name}</div>
        {/* The space before "Unlocked" (which a flex box does not draw) makes the badge's text
            read "personal Unlocked", as its name starts, and not "personalUnlocked". */}
        <div className="text-muted mt-0.5 flex items-center gap-1.5 text-[11.5px] leading-tight font-semibold">
          <span className="bg-success size-1.5 rounded-full" aria-hidden /> {t('nav.unlocked')}
        </div>
      </div>
      <ChevronsUpDown className="text-subtle size-4 shrink-0" />
    </button>
  );
  return (
    <>
      <DropdownMenu trigger={trigger} items={items} align="start" />
      {deleting ? (
        <DeleteVaultDialog status={status} onStatus={onStatus} onClose={() => setDeleting(false)} />
      ) : null}
    </>
  );
}

/**
 * Left navigation of the Vault tab: labelled on desktop (collapsible to the icon rail), icon
 * rail on tablets.
 */
export function VaultNav({
  compact: narrow,
  status,
  onLock,
  onSwitchVault,
  onVaultFlow,
  onStatus,
}: {
  compact: boolean;
  status: VaultStatus;
  onLock: () => void;
  onSwitchVault: (name: string) => void;
  onVaultFlow: (start: LockScreenStart) => void;
  onStatus: (s: VaultStatus) => void;
}) {
  const { t } = useTranslation();
  const section = useApp((s) => s.section);
  const setSection = useApp((s) => s.setSection);
  const collapsed = useApp((s) => s.navCollapsed);
  const setCollapsed = useApp((s) => s.setNavCollapsed);
  // Tablets always get the rail; on desktop it is the user's choice.
  const compact = narrow || collapsed;
  const counts = useSectionCounts();
  const itemClass = (active: boolean) =>
    cn(
      'group relative flex h-9 items-center gap-3 rounded-[10px] text-[14px] font-bold transition-colors duration-150 pointer-coarse:h-11 [&>svg]:size-[18px] [&>svg]:shrink-0',
      compact ? 'w-10 justify-center pointer-coarse:w-11' : 'px-3',
      active
        ? 'bg-text/[0.09] text-text glass-edge [&>svg]:text-accent-text'
        : 'text-text/80 hover:bg-text/[0.05] hover:text-text',
    );
  const item = (id: VaultSection, icon: ReactNode, label: string) => {
    const active = section === id;
    const count = counts[id];
    const btn = (
      <button
        key={id}
        type="button"
        aria-current={active ? 'page' : undefined}
        aria-label={compact ? label : undefined}
        onClick={() => setSection(id)}
        className={itemClass(active)}
      >
        {icon}
        {compact ? null : (
          <>
            <span className="min-w-0 flex-1 truncate text-left">{label}</span>
            {count ? (
              <span className="text-subtle text-[12px] font-bold tabular-nums" aria-hidden>
                {count}
              </span>
            ) : null}
          </>
        )}
      </button>
    );
    return compact ? (
      <Tooltip key={id} content={label} side="right">
        {btn}
      </Tooltip>
    ) : (
      btn
    );
  };
  const lock = (
    <button
      type="button"
      onClick={onLock}
      aria-label={compact ? t('lock.lockNow') : undefined}
      className={itemClass(false)}
    >
      <Lock />
      {compact ? null : <span className="flex-1 text-left">{t('lock.lockNow')}</span>}
    </button>
  );
  const toggleLabel = collapsed ? t('nav.expand') : t('nav.collapse');
  const toggleButton = (
    <button
      type="button"
      onClick={() => setCollapsed(!collapsed)}
      aria-label={toggleLabel}
      aria-expanded={!collapsed}
      className={itemClass(false)}
    >
      {collapsed ? <PanelLeftOpen /> : <PanelLeftClose />}
      {compact ? null : <span className="flex-1 text-left">{toggleLabel}</span>}
    </button>
  );
  const collapseToggle = compact ? (
    <Tooltip content={toggleLabel} side="right">
      {toggleButton}
    </Tooltip>
  ) : (
    toggleButton
  );
  return (
    // The arrow keys move between its buttons; F6 comes here (`data-region`, features/focus).
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- arrow keys only
    <nav
      aria-label={t('nav.label')}
      data-region="nav"
      data-region-target='[aria-current="page"]'
      onKeyDown={(e) => arrowFocus(e, e.currentTarget, 'button', 'vertical')}
      className={cn(
        'border-border bg-sidebar glass flex shrink-0 flex-col gap-1 border-r pt-3 pb-3',
        compact ? 'w-[64px] items-center' : 'w-60 px-3',
      )}
    >
      <VaultBadge
        status={status}
        compact={compact}
        onLock={onLock}
        onSwitchVault={onSwitchVault}
        onVaultFlow={onVaultFlow}
        onStatus={onStatus}
      />
      {!compact ? (
        <div className="text-subtle mb-1 px-3 text-[11px] font-extrabold tracking-[0.1em] uppercase">
          {t('nav.vault')}
        </div>
      ) : null}
      {SECTIONS.map((s) => item(s.id, s.icon, t(s.key)))}
      <div className="flex-1" />
      <div
        className={cn(
          'border-border mt-2 flex flex-col gap-0.5 border-t pt-2',
          compact && 'items-center',
        )}
      >
        {narrow ? null : collapseToggle}
        {compact ? (
          <Tooltip content={t('lock.lockNow')} side="right">
            {lock}
          </Tooltip>
        ) : (
          lock
        )}
      </div>
    </nav>
  );
}
