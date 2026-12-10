// SPDX-License-Identifier: GPL-3.0-or-later
import { createContext, useContext, type ReactNode } from 'react';

import { cn } from '@/lib/cn';

/**
 * The settings search query (lower case). Inside a provider with a query, a [`Row`] whose label
 * and description do not contain it is hidden, and a [`Card`] whose title contains it shows all
 * of its rows; CSS (`[data-settings-search]` in index.css) hides cards and sections left
 * without a match.
 */
const SettingsQuery = createContext('');
export const SettingsQueryProvider = SettingsQuery.Provider;

/** `true` when the settings search is empty or one of `parts` contains it. */
export function useSettingsMatch(...parts: ReactNode[]): boolean {
  const query = useContext(SettingsQuery);
  return query === '' || textMatches(query, ...parts);
}

function textMatches(query: string, ...parts: ReactNode[]): boolean {
  return parts.some((p) => typeof p === 'string' && p.toLowerCase().includes(query));
}

/**
 * The level of the headings of what is shown here: 2 on a page (its sections, under its title
 * of level 1), one more inside a section with a heading of its own (see [`SubHeadings`]), so a
 * card's title follows the heading it is under, whatever shows the card.
 */
const HeadingLevel = createContext(2);

/** What is inside has its headings one level below those here. */
export function SubHeadings({ children, level }: { children: ReactNode; level?: number }) {
  const here = useContext(HeadingLevel);
  return (
    <HeadingLevel.Provider value={Math.min(level ?? here + 1, 6)}>{children}</HeadingLevel.Provider>
  );
}

/** A heading at the level of where it is (see [`SubHeadings`]). */
export function Heading({
  children,
  className,
  id,
}: {
  children: ReactNode;
  className?: string;
  id?: string;
}) {
  const Tag = `h${String(useContext(HeadingLevel))}` as 'h2';
  return (
    <Tag id={id} className={className}>
      {children}
    </Tag>
  );
}

export function Card({
  children,
  className,
  title,
  actions,
  id,
}: {
  children: ReactNode;
  className?: string;
  title?: ReactNode;
  actions?: ReactNode;
  /** Lets other places point at the card (see `openSettings`). */
  id?: string;
}) {
  const query = useContext(SettingsQuery);
  const here = useContext(HeadingLevel);
  const titleMatch = query !== '' && textMatches(query, title);
  return (
    <section
      id={id}
      data-settings-card
      data-title-match={titleMatch || undefined}
      className={cn(
        'bg-surface-2 border-border glass-edge rounded-[var(--radius-card)] border p-5',
        className,
      )}
    >
      {title ? (
        <header className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <Heading className="text-[15px] font-extrabold">{title}</Heading>
          {actions}
        </header>
      ) : null}
      {/* Headings inside are under its title, where it has one. */}
      <SubHeadings level={title ? undefined : here}>
        {titleMatch ? (
          <SettingsQuery.Provider value="">{children}</SettingsQuery.Provider>
        ) : (
          children
        )}
      </SubHeadings>
    </section>
  );
}

export function EmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center gap-4 px-6 py-16 text-center">
      <div className="bg-accent-soft text-accent-text relative flex size-14 items-center justify-center rounded-full [&>svg]:size-6">
        {icon}
      </div>
      <div>
        <p className="text-[16px] font-extrabold">{title}</p>
        {description ? (
          <p className="text-muted mx-auto mt-1 max-w-sm text-[13px] text-pretty">{description}</p>
        ) : null}
      </div>
      {action}
    </div>
  );
}

export function SectionHeader({ children, actions }: { children: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mt-7 mb-3 flex items-center justify-between first:mt-0">
      <h2 className="text-subtle on-backdrop text-[11px] font-extrabold tracking-[0.1em] uppercase">
        {children}
      </h2>
      {actions}
    </div>
  );
}

/**
 * A label/control row used in settings and inspectors. Where the control leaves the label less
 * than about 12rem (a phone, a narrow window, a wide select or segmented control), the control
 * moves under the label instead of squeezing its description into a column of single words.
 */
export function Row({
  label,
  description,
  children,
}: {
  label: ReactNode;
  description?: ReactNode;
  children: ReactNode;
}) {
  const query = useContext(SettingsQuery);
  const hidden = query !== '' && !textMatches(query, label, description);
  return (
    <div
      data-setting
      hidden={hidden}
      className="flex min-h-11 flex-wrap items-center justify-between gap-x-4 gap-y-2 py-1.5"
    >
      <div className="min-w-0 flex-[1_1_12rem]">
        <div className="text-[13.5px] font-bold">{label}</div>
        {description ? <div className="text-muted mt-0.5 text-xs">{description}</div> : null}
      </div>
      <div className="max-w-full shrink-0">{children}</div>
    </div>
  );
}

/**
 * What a card is about, at its top: an icon and a short text, set apart from the rows under it.
 */
export function CardIntro({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <div className="border-border mb-2 flex gap-3 border-b pb-4">
      <div className="bg-accent-soft text-accent-text flex size-10 shrink-0 items-center justify-center rounded-xl [&_svg]:size-5">
        {icon}
      </div>
      <p className="text-muted text-[13px]">{children}</p>
    </div>
  );
}

/** Title row at the top of a vault section: heading, optional description and actions. */
export function PageHeader({
  title,
  description,
  actions,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <header className={cn('flex flex-wrap items-end justify-between gap-x-4 gap-y-3', className)}>
      <div className="on-backdrop min-w-0">
        <h1 className="font-display text-[30px] leading-tight">{title}</h1>
        {description ? <p className="text-muted mt-1 text-[13px]">{description}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </header>
  );
}
