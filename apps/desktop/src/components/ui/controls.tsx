// SPDX-License-Identifier: GPL-3.0-or-later
import * as SwitchPrimitive from '@radix-ui/react-switch';
import * as TooltipPrimitive from '@radix-ui/react-tooltip';
import { ChevronDown, X } from 'lucide-react';
import {
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
  type SelectHTMLAttributes,
  forwardRef,
  useState,
} from 'react';

import { cn } from '@/lib/cn';

import { ScrollStrip } from './ScrollStrip';

export const Switch = forwardRef<
  HTMLButtonElement,
  SwitchPrimitive.SwitchProps & { label?: string }
>(function Switch({ className, label, ...props }, ref) {
  return (
    <SwitchPrimitive.Root
      ref={ref}
      aria-label={label}
      className={cn(
        'data-[state=checked]:bg-accent bg-surface-4 border-border-strong relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border transition-colors duration-150 disabled:cursor-default disabled:opacity-50 data-[state=checked]:border-transparent',
        // Touch: a 44px hit area around the 24px track.
        "pointer-coarse:before:absolute pointer-coarse:before:-inset-x-1 pointer-coarse:before:-inset-y-2.5 pointer-coarse:before:content-['']",
        className,
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb className="data-[state=checked]:bg-accent-fg pointer-events-none block size-[18px] translate-x-[2px] rounded-full bg-white shadow-[0_1px_3px_rgb(0_0_0/0.35)] transition-transform duration-150 data-[state=checked]:translate-x-[21px]" />
    </SwitchPrimitive.Root>
  );
});

export const Select = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement>>(
  function Select({ className, children, ...props }, ref) {
    return (
      <div className="relative">
        <select
          ref={ref}
          className={cn(
            'bg-surface-2 text-text border-border-input hover:border-border-strong focus:border-accent focus:ring-accent-soft h-8 w-full cursor-pointer appearance-none rounded-[var(--radius-control)] border pr-8 pl-2.5 text-[13px] transition-[border-color,box-shadow] duration-150 focus:ring-2 focus:outline-none pointer-coarse:h-11',
            className,
          )}
          {...props}
        >
          {children}
        </select>
        <ChevronDown className="text-subtle pointer-events-none absolute top-1/2 right-2.5 size-4 -translate-y-1/2" />
      </div>
    );
  },
);

interface SegmentedProps<T extends string> {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: ReactNode; icon?: ReactNode }[];
  className?: string;
  ariaLabel: string;
}

/**
 * The keyboard of a radio group (`Segmented`, `IconSegmented`, the default terminal profile): one
 * tab stop, the chosen option (or the first), and the arrow keys, Home and End move to another
 * option and choose it.
 */
export function radioKeys<T extends string>(values: T[], value: T, onChange: (v: T) => void) {
  const current = Math.max(0, values.indexOf(value));
  return {
    tabIndex: (v: T) => (values.indexOf(v) === current ? 0 : -1),
    onKeyDown: (e: KeyboardEvent<HTMLElement>) => {
      const n = values.length;
      const to =
        e.key === 'ArrowRight' || e.key === 'ArrowDown'
          ? (current + 1) % n
          : e.key === 'ArrowLeft' || e.key === 'ArrowUp'
            ? (current - 1 + n) % n
            : e.key === 'Home'
              ? 0
              : e.key === 'End'
                ? n - 1
                : null;
      const next = to === null ? undefined : values[to];
      if (next === undefined) return;
      // The key is the group's: nothing around it (a list, a tab strip) moves as well.
      e.preventDefault();
      e.stopPropagation();
      onChange(next);
      e.currentTarget
        .closest('[role="radiogroup"]')
        ?.querySelectorAll<HTMLElement>('[role="radio"]')
        [to ?? 0]?.focus();
    },
  };
}

export function Segmented<T extends string>({
  value,
  onChange,
  options,
  className,
  ariaLabel,
}: SegmentedProps<T>) {
  const keys = radioKeys(
    options.map((o) => o.value),
    value,
    onChange,
  );
  return (
    <ScrollStrip
      role="radiogroup"
      aria-label={ariaLabel}
      // Where it does not fit, it scrolls (see `ScrollStrip`) rather than wrap or squeeze.
      className={cn(
        'bg-text/[0.06] inline-flex max-w-full items-center rounded-[var(--radius-control)] p-0.5',
        className,
      )}
    >
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          tabIndex={keys.tabIndex(o.value)}
          onKeyDown={keys.onKeyDown}
          onClick={() => onChange(o.value)}
          className={cn(
            'rounded-segment flex h-7 shrink-0 items-center justify-center gap-1.5 px-3 text-[12.5px] font-medium whitespace-nowrap transition-colors duration-150 pointer-coarse:h-10 [&>svg]:size-3.5',
            value === o.value ? 'bg-accent text-accent-fg' : 'text-muted hover:text-text',
          )}
        >
          {o.icon}
          {o.label}
        </button>
      ))}
    </ScrollStrip>
  );
}

/**
 * A `Segmented` that shows only the icons, for toolbars short of room (an editor's view
 * switcher): each option's label names it for screen readers and shows on hover.
 */
export function IconSegmented<T extends string>({
  value,
  onChange,
  options,
  className,
  ariaLabel,
}: Omit<SegmentedProps<T>, 'options'> & {
  options: { value: T; label: string; icon: ReactNode }[];
}) {
  const keys = radioKeys(
    options.map((o) => o.value),
    value,
    onChange,
  );
  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      className={cn(
        'bg-text/[0.06] inline-flex items-center rounded-[var(--radius-control)] p-0.5',
        className,
      )}
    >
      {options.map((o) => (
        <Tooltip key={o.value} content={o.label}>
          <button
            type="button"
            role="radio"
            aria-checked={value === o.value}
            aria-label={o.label}
            tabIndex={keys.tabIndex(o.value)}
            onKeyDown={keys.onKeyDown}
            onClick={() => onChange(o.value)}
            className={cn(
              'rounded-segment flex h-6 w-7 items-center justify-center transition-colors duration-150 pointer-coarse:h-10 pointer-coarse:w-11 [&>svg]:size-3.5',
              value === o.value ? 'bg-accent text-accent-fg' : 'text-muted hover:text-text',
            )}
          >
            {o.icon}
          </button>
        </Tooltip>
      ))}
    </div>
  );
}

export function Badge({
  children,
  tone = 'neutral',
  className,
}: {
  children: ReactNode;
  tone?: 'neutral' | 'accent' | 'success' | 'warning' | 'danger' | 'info';
  className?: string;
}) {
  const tones = {
    neutral: 'bg-text/[0.08] text-muted border-transparent',
    accent: 'bg-accent-soft text-accent-text border-transparent',
    success: 'bg-success-soft text-success border-transparent',
    warning: 'bg-warning-soft text-warning border-transparent',
    danger: 'bg-danger-soft text-danger border-transparent',
    info: 'bg-info-soft text-info border-transparent',
  } as const;
  return (
    <span
      className={cn(
        'inline-flex h-[18px] items-center gap-1 rounded-[5px] border px-1.5 text-[10.5px] font-medium whitespace-nowrap',
        tones[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="border-border-strong bg-surface-2 text-muted inline-flex h-5 min-w-5 items-center justify-center rounded-[5px] border border-b-2 px-1 font-sans text-[11px] leading-none">
      {children}
    </kbd>
  );
}

/**
 * Whether the last press was a touch (and no key has been pressed since). A tap focuses what it
 * taps, and a tooltip opens on focus: on a touch screen it would then stay over what is next to
 * it until something else takes the keyboard. Tooltips name buttons for a mouse or a keyboard.
 */
let touched = false;
if (typeof window !== 'undefined') {
  window.addEventListener(
    'pointerdown',
    (e) => {
      touched = e.pointerType === 'touch';
    },
    { capture: true, passive: true },
  );
  window.addEventListener(
    'keydown',
    () => {
      touched = false;
    },
    { capture: true, passive: true },
  );
}

export function Tooltip({
  content,
  children,
  side = 'bottom',
}: {
  content: ReactNode;
  children: ReactElement;
  side?: 'top' | 'bottom' | 'left' | 'right';
}) {
  const [open, setOpen] = useState(false);
  return (
    <TooltipPrimitive.Root
      delayDuration={400}
      open={open}
      onOpenChange={(o) => setOpen(o && !touched)}
    >
      <TooltipPrimitive.Trigger asChild>{children}</TooltipPrimitive.Trigger>
      <TooltipPrimitive.Portal>
        <TooltipPrimitive.Content
          side={side}
          sideOffset={6}
          className="glass-pop text-text animate-fade-in z-50 rounded-[6px] border px-2 py-1 text-xs font-medium"
        >
          {content}
        </TooltipPrimitive.Content>
      </TooltipPrimitive.Portal>
    </TooltipPrimitive.Root>
  );
}

export const TooltipProvider = TooltipPrimitive.Provider;

/** Chip-style tag editor. Enter/comma adds, Backspace on empty input removes the last tag. */
export function TagInput({
  value,
  onChange,
  placeholder,
  suggestions = [],
  ariaLabel,
}: {
  value: string[];
  onChange: (tags: string[]) => void;
  placeholder?: string;
  suggestions?: string[];
  ariaLabel: string;
}) {
  const [draft, setDraft] = useState('');
  const add = (raw: string) => {
    const tag = raw.trim().replace(/,/g, '');
    if (!tag || value.some((t) => t.toLowerCase() === tag.toLowerCase())) return;
    onChange([...value, tag]);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
      add(draft);
      setDraft('');
    } else if (e.key === 'Backspace' && draft === '' && value.length > 0) {
      onChange(value.slice(0, -1));
    }
  };
  const listId = `tags-${ariaLabel.replace(/\s/g, '-')}`;
  return (
    <div className="bg-surface-2 border-border-input focus-within:border-accent focus-within:ring-accent-soft flex min-h-8 flex-wrap items-center gap-1.5 rounded-[var(--radius-control)] border px-1.5 py-1 transition-[border-color,box-shadow] duration-150 focus-within:ring-2">
      {value.map((t) => (
        <span
          key={t}
          className="bg-text/[0.08] text-text inline-flex h-6 items-center gap-1 rounded-[5px] pr-1 pl-2 text-xs font-medium"
        >
          {t}
          <button
            type="button"
            className="text-subtle hover:text-danger rounded-full"
            onClick={() => onChange(value.filter((x) => x !== t))}
            aria-label={`Remove ${t}`}
          >
            <X className="size-3.5" />
          </button>
        </span>
      ))}
      <input
        className="text-text placeholder:text-subtle min-w-16 flex-1 bg-transparent text-sm outline-none"
        value={draft}
        aria-label={ariaLabel}
        placeholder={value.length === 0 ? placeholder : undefined}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={onKeyDown}
        onBlur={() => {
          if (draft) {
            add(draft);
            setDraft('');
          }
        }}
        list={suggestions.length ? listId : undefined}
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
      />
      {suggestions.length > 0 && (
        <datalist id={listId}>
          {suggestions
            .filter((s) => !value.includes(s))
            .map((s) => (
              <option key={s} value={s} />
            ))}
        </datalist>
      )}
    </div>
  );
}

export function Spinner({ className }: { className?: string }) {
  return (
    <span
      role="status"
      aria-label="Loading"
      className={cn(
        'border-surface-4 border-t-accent inline-block size-5 animate-spin rounded-full border-2',
        className,
      )}
    />
  );
}
