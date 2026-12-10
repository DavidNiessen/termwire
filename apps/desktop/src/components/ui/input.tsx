// SPDX-License-Identifier: GPL-3.0-or-later
import { Eye, EyeOff, Search, X } from 'lucide-react';
import {
  forwardRef,
  useId,
  useRef,
  useState,
  type InputHTMLAttributes,
  type ReactNode,
  type TextareaHTMLAttributes,
} from 'react';
import { useTranslation } from 'react-i18next';

import { cn } from '@/lib/cn';

const fieldBase =
  'w-full rounded-[12px] border border-border-input bg-surface-3 px-3.5 text-[13.5px] font-medium text-text placeholder:text-subtle transition-[border-color,box-shadow,background-color] duration-150 hover:border-border-strong focus:border-accent focus:bg-surface-2 focus:ring-3 focus:ring-accent-soft focus:outline-none disabled:opacity-50 aria-[invalid=true]:border-danger aria-[invalid=true]:ring-danger-soft pointer-coarse:text-[15px]';

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(
  function Input({ className, ...props }, ref) {
    return (
      <input
        ref={ref}
        className={cn(fieldBase, 'h-10 pointer-coarse:h-11', className)}
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        spellCheck={false}
        {...props}
      />
    );
  },
);

/**
 * A whole number between `min` and `max`. What is typed stays in the field while it is being
 * typed (`1` on the way to `16` is not turned into the minimum); it applies as soon as it is
 * in range, and is brought into range when the field is left or Enter is pressed.
 */
export function NumberInput({
  value,
  min,
  max,
  onValue,
  onBlur,
  onKeyDown,
  ...props
}: Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'type'> & {
  value: number;
  min: number;
  max: number;
  onValue: (value: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const parse = (text: string) => {
    const n = Number(text.trim());
    return text.trim() !== '' && Number.isFinite(n) ? Math.round(n) : null;
  };
  const commit = () => {
    if (draft === null) return;
    const n = parse(draft);
    if (n !== null) onValue(Math.min(max, Math.max(min, n)));
    setDraft(null);
  };
  return (
    <Input
      {...props}
      inputMode="numeric"
      value={draft ?? String(value)}
      onChange={(e) => {
        setDraft(e.target.value);
        const n = parse(e.target.value);
        if (n !== null && n >= min && n <= max) onValue(n);
      }}
      onBlur={(e) => {
        commit();
        onBlur?.(e);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit();
        onKeyDown?.(e);
      }}
    />
  );
}

export const Textarea = forwardRef<
  HTMLTextAreaElement,
  TextareaHTMLAttributes<HTMLTextAreaElement>
>(function Textarea({ className, ...props }, ref) {
  return (
    <textarea
      ref={ref}
      className={cn(fieldBase, 'min-h-24 py-2 leading-relaxed', className)}
      spellCheck={false}
      autoCorrect="off"
      autoCapitalize="off"
      {...props}
    />
  );
});

/** Password input with a reveal toggle. Values are never persisted in UI state longer than needed. */
export const PasswordInput = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(
  function PasswordInput({ className, ...props }, ref) {
    const [visible, setVisible] = useState(false);
    const { t } = useTranslation();
    return (
      <div className="relative">
        <input
          ref={ref}
          type={visible ? 'text' : 'password'}
          className={cn(fieldBase, 'h-10 pr-10 pointer-coarse:h-11', className)}
          autoComplete="off"
          spellCheck={false}
          {...props}
        />
        <button
          type="button"
          className="text-subtle hover:text-text absolute inset-y-0 right-0 flex w-9 items-center justify-center transition-colors pointer-coarse:w-11"
          onClick={() => setVisible((v) => !v)}
          aria-label={visible ? t('common.hidePassword') : t('common.showPassword')}
          tabIndex={-1}
        >
          {visible ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
        </button>
      </div>
    );
  },
);

interface SearchInputProps extends Omit<
  InputHTMLAttributes<HTMLInputElement>,
  'value' | 'onChange' | 'type'
> {
  value: string;
  onValueChange: (value: string) => void;
  /** Smaller and round, for a search beside a list (the settings' sections). */
  compact?: boolean;
  /** Classes of the field itself; `className` lays out the whole (its width, its place). */
  inputClassName?: string;
}

/**
 * A search field: a magnifier at its start and, once something is typed, a button that clears it
 * (in place of the browser's own, which follows no theme). Escape clears it too, and only goes on
 * to close what the field is in once it is empty.
 */
export function SearchInput({
  value,
  onValueChange,
  compact = false,
  className,
  inputClassName,
  onKeyDown,
  ...props
}: SearchInputProps) {
  const { t } = useTranslation();
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className={cn('relative min-w-0', className)}>
      <Search
        aria-hidden
        className={cn(
          'text-subtle pointer-events-none absolute top-1/2 left-3 -translate-y-1/2',
          compact ? 'size-3.5' : 'size-4',
        )}
      />
      <Input
        ref={input}
        type="search"
        value={value}
        onChange={(e) => onValueChange(e.target.value)}
        onKeyDown={(e) => {
          onKeyDown?.(e);
          if (e.defaultPrevented || e.key !== 'Escape' || !value) return;
          e.preventDefault();
          e.stopPropagation();
          onValueChange('');
        }}
        className={cn(
          '[&::-webkit-search-cancel-button]:hidden',
          compact ? 'h-9 rounded-full pr-8 pl-8 text-[13px]' : 'pr-9 pl-9',
          inputClassName,
        )}
        {...props}
      />
      {value ? (
        <button
          type="button"
          className={cn(
            'text-subtle hover:text-text absolute inset-y-0 right-0 flex items-center justify-center transition-colors pointer-coarse:w-11',
            compact ? 'w-8' : 'w-9',
          )}
          onClick={() => {
            onValueChange('');
            input.current?.focus();
          }}
          aria-label={t('common.clearSearch')}
          // Escape clears it from the field: one tab stop fewer.
          tabIndex={-1}
        >
          <X className={compact ? 'size-3.5' : 'size-4'} />
        </button>
      ) : null}
    </div>
  );
}

interface FieldProps {
  label: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  className?: string;
  children: (id: string) => ReactNode;
}

/** Label + control + hint/error, wired up with matching ids for accessibility. */
export function Field({ label, hint, error, className, children }: FieldProps) {
  const id = useId();
  return (
    <div className={cn('flex flex-col gap-1.5', className)}>
      <label htmlFor={id} className="text-text text-[12.5px] font-bold">
        {label}
      </label>
      {children(id)}
      {error ? (
        <p className="text-danger flex items-center gap-1 text-xs" role="alert">
          {error}
        </p>
      ) : hint ? (
        <p className="text-subtle text-xs">{hint}</p>
      ) : null}
    </div>
  );
}
