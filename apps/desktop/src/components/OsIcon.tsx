// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Rounded-square host tiles. We deliberately use monograms instead of distribution logos
 * (trademarks), but keep each OS recognisable by a tint of its color. Tiles are tinted rather
 * than solid so a long host list stays calm. The tint sits on the page background and the
 * monogram is mostly the text colour with a hint of the system's: the theme's strongest pair, so
 * the monogram reads at 4.5:1 or more on every theme, on a highlighted row too.
 */
import { Folder, Server } from 'lucide-react';

import { cn } from '@/lib/cn';
import type { OsKind } from '@/lib/ipc';

/** Each system's colour, monogram and name (shown when the pointer rests on the tile). */
const OS: Partial<Record<OsKind, { bg: string; label: string; name: string }>> = {
  ubuntu: { bg: '#E95420', label: 'Ub', name: 'Ubuntu' },
  debian: { bg: '#A80030', label: 'De', name: 'Debian' },
  raspbian: { bg: '#C51A4A', label: 'Pi', name: 'Raspberry Pi OS' },
  fedora: { bg: '#3C6EB4', label: 'Fe', name: 'Fedora' },
  rhel: { bg: '#CC0000', label: 'RH', name: 'Red Hat Enterprise Linux' },
  centos: { bg: '#932279', label: 'Ce', name: 'CentOS' },
  rocky: { bg: '#10B981', label: 'Ro', name: 'Rocky Linux' },
  alma: { bg: '#0F4266', label: 'Al', name: 'AlmaLinux' },
  arch: { bg: '#1793D1', label: 'Ar', name: 'Arch Linux' },
  alpine: { bg: '#0D597F', label: 'Ap', name: 'Alpine Linux' },
  amazon: { bg: '#FF9900', label: 'Am', name: 'Amazon Linux' },
  suse: { bg: '#30BA78', label: 'Su', name: 'SUSE' },
  nixos: { bg: '#5277C3', label: 'Nx', name: 'NixOS' },
  freebsd: { bg: '#AB2B28', label: 'Fb', name: 'FreeBSD' },
  openbsd: { bg: '#E6B800', label: 'Ob', name: 'OpenBSD' },
  netbsd: { bg: '#F26711', label: 'Nb', name: 'NetBSD' },
  macos: { bg: '#6B7280', label: 'Mc', name: 'macOS' },
  windows: { bg: '#0078D4', label: 'Wi', name: 'Windows' },
  cisco: { bg: '#1BA0D7', label: 'Ci', name: 'Cisco' },
  mikrotik: { bg: '#293239', label: 'Mt', name: 'MikroTik' },
  synology: { bg: '#4B4B4B', label: 'Sy', name: 'Synology' },
  truenas: { bg: '#0095D5', label: 'Tn', name: 'TrueNAS' },
  proxmox: { bg: '#E57000', label: 'Px', name: 'Proxmox' },
  openwrt: { bg: '#00B5E2', label: 'Ow', name: 'OpenWrt' },
  linux: { bg: '#334155', label: 'Lx', name: 'Linux' },
};

export function OsIcon({ os, size = 'md' }: { os: OsKind | undefined; size?: 'sm' | 'md' | 'lg' }) {
  const meta = os ? OS[os] : undefined;
  const dims =
    size === 'sm'
      ? 'size-7 text-[10px] rounded-[var(--radius-tab)]'
      : size === 'lg'
        ? 'size-12 text-[15px] rounded-[var(--radius-card)]'
        : 'size-9 text-[12px] rounded-[var(--radius-control)]';
  if (!meta) {
    return (
      <div
        className={cn(
          'bg-surface-3 border-border text-muted flex shrink-0 items-center justify-center border',
          dims,
        )}
        aria-hidden
      >
        <Server className={size === 'sm' ? 'size-3.5' : 'size-4'} />
      </div>
    );
  }
  return (
    <div
      className={cn(
        'flex shrink-0 items-center justify-center border font-semibold tracking-tight',
        dims,
      )}
      style={{
        backgroundColor: `color-mix(in oklab, ${meta.bg} 14%, var(--bg))`,
        borderColor: `color-mix(in oklab, ${meta.bg} 32%, transparent)`,
        color: `color-mix(in oklab, ${meta.bg} 22%, var(--text))`,
      }}
      title={meta.name}
      aria-hidden
    >
      {meta.label}
    </div>
  );
}

export function GroupIcon({ size = 'md' }: { size?: 'sm' | 'md' }) {
  return (
    <div
      className={cn(
        'bg-accent-soft text-accent-text border-accent/25 flex shrink-0 items-center justify-center border',
        size === 'sm'
          ? 'size-7 rounded-[var(--radius-tab)]'
          : 'size-9 rounded-[var(--radius-control)]',
      )}
      aria-hidden
    >
      <Folder className={size === 'sm' ? 'size-3.5' : 'size-4'} />
    </div>
  );
}
