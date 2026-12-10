// SPDX-License-Identifier: GPL-3.0-or-later
import { forwardRef, useCallback, useState, type HTMLAttributes } from 'react';

import { cn } from '@/lib/cn';

import { useEdgeFadeOf } from './edgeFade';

/**
 * A row (of chips, tabs or keys) that scrolls sideways without a scroll bar where it does not
 * fit, and fades out at each end it can scroll further towards, so it is plain that there is
 * more of it (see `useEdgeFade`). Its layout (flex, gaps, padding) comes from `className`.
 */
export const ScrollStrip = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement>>(
  function ScrollStrip({ className, style, ...props }, ref) {
    const [el, setEl] = useState<HTMLDivElement | null>(null);
    const fade = useEdgeFadeOf(el);
    const setRef = useCallback(
      (node: HTMLDivElement | null) => {
        setEl(node);
        if (typeof ref === 'function') ref(node);
        else if (ref) ref.current = node;
      },
      [ref],
    );
    return (
      <div
        ref={setRef}
        className={cn('[scrollbar-width:none] overflow-x-auto', className)}
        style={{ ...style, ...fade }}
        {...props}
      />
    );
  },
);
