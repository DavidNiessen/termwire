// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * A small picture of the app in a theme, framed as the app is: a title bar with tabs on the
 * window's own background, and below it rounded panes of the panel colour (a sidebar, a page
 * with a button and a terminal) set apart by small gaps. It uses the theme's own colours (not
 * the page's, so any theme can be shown). The detailed version, at the top of Appearance,
 * shows real text in the theme's fonts.
 */
import type { CSSProperties } from 'react';

import { cn } from '@/lib/cn';
import { themeColors } from '@/features/terminal/themes';

import { mix, withAlpha } from '../color';
import { fontFamily } from '../derive';
import type { ThemeDef } from '../model';
import { ThemeBackdrop } from './ThemeBackdrop';

function surfaces(theme: ThemeDef) {
  const { panel } = theme.colors;
  const glass = theme.surfaces.style === 'glass';
  const t = theme.surfaces.translucency;
  const alpha = (base: number) => (glass ? 1 - (1 - base) * t : 1);
  return {
    sidebar: withAlpha(panel, alpha(0.45)),
    card: withAlpha(panel, alpha(0.72)),
    shadow: theme.surfaces.shadows ? '0 8px 24px rgb(0 0 0 / 0.25)' : 'none',
  };
}

/** The terminal's colours and what is behind its text, in `theme`. */
function terminal(theme: ThemeDef, palette: string | null) {
  const c = themeColors(palette, theme);
  const clear = !c.background || (c.background.length === 9 && c.background.endsWith('00'));
  const own = !palette;
  const backdrop = clear
    ? own && theme.terminal.backdrop === 'transparent'
      ? 'transparent'
      : withAlpha(mix(theme.colors.bg, '#000000', 0.18), own ? theme.terminal.opacity : 1)
    : c.background;
  return { c, backdrop };
}

const pill = (color: string | undefined, w: string, extra?: CSSProperties): CSSProperties => ({
  background: color,
  width: w,
  ...extra,
});

export function MiniWindow({
  theme,
  palette = null,
  detailed = false,
  terminalFont,
  className,
}: {
  theme: ThemeDef;
  /** The terminal's colour scheme setting (null: the theme's). */
  palette?: string | null;
  detailed?: boolean;
  /** CSS font stack of the terminal (detailed only). */
  terminalFont?: string;
  className?: string;
}) {
  const s = surfaces(theme);
  const col = theme.colors;
  const { c, backdrop } = terminal(theme, palette);
  if (!detailed) {
    return (
      <ThemeBackdrop theme={theme} className={cn('flex flex-col gap-[3px] p-[3px]', className)}>
        {/* The title bar: two compact tabs on the window's background. */}
        <div className="flex h-2 shrink-0 items-center gap-[3px] px-[3px]">
          <span
            className="h-1.5 w-5 rounded-[2px]"
            style={{ background: withAlpha(col.text, 0.12) }}
          />
          <span
            className="h-1 w-4 rounded-full"
            style={{ background: col.textSubtle, opacity: 0.5 }}
          />
        </div>
        <div className="flex min-h-0 flex-1 gap-[3px]">
          <div
            className="flex w-[24%] flex-col gap-1 rounded-[4px] p-1"
            style={{ background: s.sidebar }}
          >
            <span className="h-1 rounded-full" style={pill(withAlpha(col.accent, 0.35), '80%')} />
            <span
              className="h-1 rounded-full"
              style={pill(col.textSubtle, '60%', { opacity: 0.6 })}
            />
            <span
              className="h-1 rounded-full"
              style={pill(col.textSubtle, '70%', { opacity: 0.6 })}
            />
          </div>
          <div
            className="flex flex-1 flex-col gap-1 rounded-[4px] p-1.5"
            style={{ background: s.card, boxShadow: s.shadow }}
          >
            <div className="flex items-center justify-between">
              <span className="h-1.5 rounded-full" style={pill(col.text, '40%')} />
              <span className="h-2 w-5 rounded-[2px]" style={{ background: col.accent }} />
            </div>
            <div
              className="flex flex-1 flex-col justify-center gap-[3px] rounded-[3px] px-1"
              style={{ background: backdrop }}
            >
              <span className="flex gap-0.5">
                <span className="h-1 rounded-full" style={pill(c.green, '14%')} />
                <span className="h-1 rounded-full" style={pill(c.foreground, '36%')} />
              </span>
              <span className="flex gap-0.5">
                <span className="h-1 rounded-full" style={pill(c.blue, '22%')} />
                <span className="h-1 rounded-full" style={pill(c.yellow, '18%')} />
                <span className="h-1 rounded-full" style={pill(c.red, '10%')} />
              </span>
              <span className="h-1 rounded-full" style={pill(c.magenta, '30%')} />
            </div>
          </div>
        </div>
      </ThemeBackdrop>
    );
  }
  const ui = fontFamily(theme.fonts.ui, 'ui');
  const mono = terminalFont ?? fontFamily(theme.fonts.mono, 'mono');
  return (
    <ThemeBackdrop theme={theme} className={cn('flex flex-col gap-1.5 p-1.5', className)}>
      {/* The title bar: compact tabs on the window's background. */}
      <div className="flex h-6 shrink-0 items-center gap-1 px-1" style={{ fontFamily: ui }}>
        {['Home', 'bastion'].map((label, i) => (
          <span
            key={label}
            className="rounded-[5px] px-2 py-0.5 text-[11px] font-medium"
            style={{
              color: i === 0 ? col.text : col.textMuted,
              background: i === 0 ? withAlpha(col.text, 0.08) : undefined,
            }}
          >
            {label}
          </span>
        ))}
      </div>
      <div className="flex min-h-0 flex-1 gap-1.5" style={{ fontFamily: ui }}>
        <div
          className="hidden w-32 shrink-0 flex-col gap-0.5 rounded-[8px] p-1.5 sm:flex"
          style={{ background: s.sidebar }}
        >
          {['Hosts', 'Keychain', 'Snippets', 'Logs'].map((label, i) => (
            <span
              key={label}
              className="rounded-[5px] px-2 py-1 text-[11px] font-medium"
              style={{
                color: i === 0 ? col.text : col.textMuted,
                background: i === 0 ? withAlpha(col.text, 0.08) : undefined,
              }}
            >
              {label}
            </span>
          ))}
        </div>
        <div
          className="flex min-w-0 flex-1 flex-col gap-2 rounded-[8px] p-3"
          style={{ background: s.card, boxShadow: s.shadow }}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div
                className="truncate text-[15px] leading-tight font-semibold"
                style={{ color: col.text, fontFamily: fontFamily(theme.fonts.display, 'display') }}
              >
                Production
              </div>
              <div className="truncate text-[11px]" style={{ color: col.textMuted }}>
                deploy@bastion.example.com
              </div>
            </div>
            <span className="flex shrink-0 gap-1.5">
              <span
                className="rounded-[5px] px-2 py-0.5 text-[11px] font-medium"
                style={{ background: col.primary, color: col.primaryFg }}
              >
                Connect
              </span>
              <span
                className="rounded-[5px] px-2 py-0.5 text-[11px] font-medium"
                style={{ background: col.accent, color: col.accentFg }}
              >
                New host
              </span>
            </span>
          </div>
          {/* Wraps long lines as a terminal does; in a narrow window the picture grows taller
              rather than cut off a line (so the caller gives it a least height, not a height). */}
          <div
            className="flex-1 rounded-[6px] px-2.5 py-2 text-[11.5px] leading-[1.45] break-all whitespace-pre-wrap"
            style={{ background: backdrop, color: c.foreground, fontFamily: mono }}
          >
            <div>
              <span style={{ color: c.green }}>deploy@bastion</span>
              <span style={{ color: c.brightBlack }}>:</span>
              <span style={{ color: c.blue }}>~/app</span>$ git status --short
            </div>
            <div>
              <span style={{ color: c.yellow }}> M</span> src/main.rs
            </div>
            <div>
              <span style={{ color: c.red }}> D</span> legacy.conf{'   '}
              <span style={{ color: c.magenta }}>v2.4.1</span>{' '}
              <span style={{ color: c.cyan }}>(main)</span>
            </div>
            <div>
              <span style={{ color: c.green }}>deploy@bastion</span>
              <span style={{ color: c.brightBlack }}>:</span>
              <span style={{ color: c.blue }}>~/app</span>${' '}
              <span style={{ background: c.cursor }}> </span>
            </div>
          </div>
          <div className="flex flex-wrap gap-1.5 text-[10.5px] font-medium">
            {(['success', 'warning', 'danger', 'info'] as const).map((k) => (
              <span
                key={k}
                className="rounded-[4px] px-1.5 py-px"
                style={{ color: col[k], background: withAlpha(col[k], 0.14) }}
              >
                {k}
              </span>
            ))}
            <span className="px-1 py-0.5" style={{ color: col.accentText }}>
              accent
            </span>
          </div>
        </div>
      </div>
    </ThemeBackdrop>
  );
}
