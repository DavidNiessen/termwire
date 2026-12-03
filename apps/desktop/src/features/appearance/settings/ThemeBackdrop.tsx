// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * A theme's background held still, for gallery cards and the preview: CSS for colours,
 * gradients, images and the glow; a still picture (thumbs.ts) for effects drawn in a canvas.
 */
import type { ReactNode } from 'react';

import { cn } from '@/lib/cn';

import { useImage } from '../background/Backdrop';
import { backgroundCss, overlayStyles } from '../background/css';
import type { ThemeDef } from '../model';
import { useEffectPicture } from './thumbs';

export function ThemeBackdrop({
  theme,
  className,
  children,
}: {
  theme: ThemeDef;
  className?: string;
  children?: ReactNode;
}) {
  const bg = theme.background;
  const image = useImage(bg.kind === 'image' ? bg.asset : null);
  const picture = useEffectPicture(
    bg.kind === 'animated' ? bg : null,
    theme.colors.bg,
    theme.scheme === 'light',
  );
  return (
    <div className={cn('relative isolate overflow-hidden', className)}>
      <div className="absolute inset-0 -z-10" style={backgroundCss(theme, image, true)} />
      {picture ? (
        <img
          alt=""
          src={picture}
          draggable={false}
          className="absolute inset-0 -z-10 size-full object-cover"
          style={{
            imageRendering: bg.kind === 'animated' && bg.effect === 'pixel' ? 'pixelated' : 'auto',
          }}
        />
      ) : null}
      {overlayStyles(theme).map((style, i) => (
        <div key={i} className="pointer-events-none absolute inset-0 -z-10" style={style} />
      ))}
      {children}
    </div>
  );
}
