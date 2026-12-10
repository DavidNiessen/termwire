// SPDX-License-Identifier: GPL-3.0-or-later
/** Controls of the appearance editor: colours, sliders and fonts. */
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { Badge, Select } from '@/components/ui/controls';
import { Input } from '@/components/ui/input';
import { Heading, Row } from '@/components/ui/misc';
import { cn } from '@/lib/cn';

import { contrast, isHex, opaqueHex } from '../color';
import { fontFamily } from '../derive';
import { fontAvailable, useFontOptions, useFontRef, type FontOption } from '../fonts';

/** A colour: a swatch that opens the system picker, and its hex code. */
export function ColorInput({
  value,
  onChange,
  label,
  className,
  swatchOnly = false,
}: {
  value: string;
  onChange: (hex: string) => void;
  label: string;
  className?: string;
  /** Only the swatch, without the hex field (rows of many colours). */
  swatchOnly?: boolean;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  // A dragged picker sends a colour per mouse move: the theme takes at most one a frame (each
  // one restyles the whole window), the swatch shows every one at once.
  const [picked, setPicked] = useState<string | null>(null);
  const frame = useRef(0);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);
  const shown = picked ?? value;
  return (
    <span className={cn('flex items-center gap-1.5', className)}>
      <span
        className="border-border-strong relative size-8 shrink-0 overflow-hidden rounded-lg border"
        style={{ background: shown }}
        title={swatchOnly ? shown : undefined}
      >
        <input
          type="color"
          aria-label={label}
          value={opaqueHex(shown).slice(0, 7)}
          onChange={(e) => {
            const hex = e.target.value;
            setPicked(hex);
            cancelAnimationFrame(frame.current);
            frame.current = requestAnimationFrame(() => {
              onChange(hex);
              setPicked(null);
            });
          }}
          className="absolute inset-0 size-full cursor-pointer opacity-0"
        />
      </span>
      {swatchOnly ? null : (
        <Input
          aria-label={`${label} (hex)`}
          className="h-8 w-[5.5rem] rounded-lg px-2 font-mono text-[12px]"
          value={draft ?? value}
          onChange={(e) => {
            const v = e.target.value.trim();
            setDraft(v);
            const hex = v.startsWith('#') ? v : `#${v}`;
            if (isHex(hex) && (hex.length === 7 || hex.length === 9)) onChange(hex.toLowerCase());
          }}
          onBlur={() => setDraft(null)}
        />
      )}
    </span>
  );
}

/** How readable `fg` is on `bg`, as a WCAG contrast ratio. */
export function ContrastBadge({ fg, bg, min }: { fg: string; bg: string; min: number }) {
  const { t } = useTranslation();
  const ratio = contrast(fg, bg);
  return (
    <Badge
      tone={ratio >= min ? 'success' : ratio >= min * 0.75 ? 'warning' : 'danger'}
      className="tabular-nums"
    >
      <span title={t('appearance.contrastHint', { min })}>{ratio.toFixed(1)}:1</span>
    </Badge>
  );
}

/** A settings row for a colour, with its contrast on a background when given. */
export function ColorRow({
  label,
  description,
  value,
  onChange,
  against,
  min = 4.5,
}: {
  label: string;
  description?: string | undefined;
  value: string;
  onChange: (hex: string) => void;
  against?: string | undefined;
  min?: number;
}) {
  return (
    <Row label={label} description={description}>
      <span className="flex items-center gap-2">
        {against ? <ContrastBadge fg={value} bg={against} min={min} /> : null}
        <ColorInput label={label} value={value} onChange={onChange} />
      </span>
    </Row>
  );
}

/** A number on a slider, with its value shown. */
export function Slider({
  label,
  value,
  min,
  max,
  step = 0.01,
  onChange,
  format = (v) => v.toFixed(2),
  className,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (v: number) => void;
  format?: (v: number) => string;
  className?: string;
}) {
  return (
    <span className={cn('flex w-56 items-center gap-3', className)}>
      <input
        type="range"
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="accent-accent h-1.5 min-w-0 flex-1 cursor-pointer"
      />
      <span className="text-muted w-12 text-right font-mono text-[12px] tabular-nums">
        {format(value)}
      </span>
    </span>
  );
}

export function SliderRow({
  description,
  ...props
}: Parameters<typeof Slider>[0] & { description?: string | undefined }) {
  return (
    <Row label={props.label} description={description}>
      <Slider {...props} />
    </Row>
  );
}

export const percent = (v: number) => `${String(Math.round(v * 100))}%`;

/** Font groups in the picker. */
const SOURCES = ['bundled', 'imported', 'system'] as const;

/**
 * Picks a font: bundled, imported or installed (where they can be listed), or any family
 * name typed in. `inherit` adds a first option for "no font of its own".
 */
export function FontPicker({
  value,
  onChange,
  label,
  kind,
  inherit,
  className,
}: {
  value: string | null;
  onChange: (ref: string | null) => void;
  label: string;
  kind: 'ui' | 'display' | 'mono';
  /** The label of the "none" option (the value is then null). */
  inherit?: string;
  className?: string;
}) {
  const { t } = useTranslation();
  const options = useFontOptions();
  const id = useId();
  const [custom, setCustom] = useState(false);
  const [typed, setTyped] = useState('');
  useFontRef(value);
  const shown =
    kind === 'mono'
      ? options.filter((o) => o.monospace || o.source !== 'system')
      : options.filter((o) => o.source !== 'system' || !o.monospace || o.ref === value);
  const known = value === null || options.some((o) => o.ref === value);
  const groups: Record<(typeof SOURCES)[number], string> = {
    bundled: t('appearance.fontsBundled'),
    imported: t('appearance.fontsImported'),
    system: t('appearance.fontsSystem'),
  };
  if (custom) {
    const ok = typed.trim() !== '' && fontAvailable(typed.trim());
    return (
      <span className={cn('flex items-center gap-2', className)}>
        <Input
          autoFocus
          aria-label={label}
          aria-describedby={id}
          className="h-10 w-48"
          placeholder={t('appearance.fontName')}
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && ok) {
              onChange(typed.trim());
              setCustom(false);
            }
            if (e.key === 'Escape') setCustom(false);
          }}
          onBlur={() => {
            if (ok) onChange(typed.trim());
            setCustom(false);
          }}
        />
        <span id={id} className={cn('text-xs', ok ? 'text-success' : 'text-subtle')}>
          {typed.trim() === ''
            ? null
            : ok
              ? t('appearance.fontFound')
              : t('appearance.fontMissing')}
        </span>
      </span>
    );
  }
  return (
    <Select
      aria-label={label}
      className={cn('w-56', className)}
      style={{ fontFamily: value ? fontFamily(value, kind) : undefined }}
      value={value ?? ''}
      onChange={(e) => {
        if (e.target.value === '\u0000custom') {
          setTyped('');
          setCustom(true);
        } else onChange(e.target.value || null);
      }}
    >
      {inherit ? <option value="">{inherit}</option> : null}
      {!known && value ? <option value={value}>{value}</option> : null}
      {SOURCES.map((source) => {
        const list = shown.filter((o: FontOption) => o.source === source);
        return list.length ? (
          <optgroup key={source} label={groups[source]}>
            {list.map((o) => (
              <option key={o.ref} value={o.ref}>
                {o.label}
              </option>
            ))}
          </optgroup>
        ) : null;
      })}
      <option value={'\u0000custom'}>{t('appearance.fontOther')}</option>
    </Select>
  );
}

/** A small heading inside a card (one level below its title). */
export function Subhead({ children }: { children: ReactNode }) {
  return (
    <Heading className="text-subtle mt-4 mb-1 text-[11px] font-extrabold tracking-[0.08em] uppercase first:mt-0">
      {children}
    </Heading>
  );
}
