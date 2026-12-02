// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Images (PNG, JPEG, GIF, WebP, AVIF, BMP, ICO, SVG): fit to the window or actual size, zoom
 * with the buttons, Ctrl/⌘ + wheel or pinch, drag to pan, and a choice of backgrounds for
 * transparent images. SVGs are shown as images, so their scripts never run.
 */
import { Maximize, Minus, Pencil, Plus, RotateCw, Scan, SquareDashed } from 'lucide-react';
import {
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type WheelEvent,
} from 'react';
import { useTranslation } from 'react-i18next';

import { Spinner } from '@/components/ui/controls';
import { cn } from '@/lib/cn';

import type { EditorDoc } from '../store';
import { BarText, formatBytes, Gap, ToolButton, useMediaUrl, ViewerBar } from './common';
import { ImageEditor } from './ImageEditor';
import { editable } from './imageOps';
import { useImageSessions } from './imageSessions';
import { ViewerError } from './ViewerError';

type Background = 'checker' | 'dark' | 'light';

const BACKGROUNDS: Record<Background, string> = {
  checker: 'repeating-conic-gradient(var(--surface-4) 0% 25%, transparent 0% 50%) 0 0 / 16px 16px',
  dark: '#111114',
  light: '#f4f4f6',
};

export function ImageViewer({ doc }: { doc: EditorDoc }) {
  // An edit session (kept while switching between files) shows the editor.
  const [editing, setEditing] = useState(false);
  const hasSession = useImageSessions((s) => doc.id in s.sessions);
  if (editing || hasSession) return <ImageEditor doc={doc} onDone={() => setEditing(false)} />;
  return <ImageView doc={doc} onEdit={() => setEditing(true)} />;
}

function ImageView({ doc, onEdit }: { doc: EditorDoc; onEdit: () => void }) {
  const { t } = useTranslation();
  const url = useMediaUrl(doc);
  const [fit, setFit] = useState(true);
  const [zoom, setZoom] = useState(1);
  const [rotate, setRotate] = useState(0);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [bg, setBg] = useState<Background>('checker');
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [failed, setFailed] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  // The zoom level that fits the image into the viewer.
  const [fitZoom, setFitZoom] = useState(1);
  useEffect(() => {
    const el = box.current;
    if (!el || !size) return;
    const update = () => {
      const r = el.getBoundingClientRect();
      const turned = rotate % 180 !== 0;
      const w = turned ? size.h : size.w;
      const h = turned ? size.w : size.h;
      setFitZoom(Math.min(1, (r.width - 48) / w, (r.height - 48) / h));
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [size, rotate]);

  const scale = fit ? fitZoom : zoom;
  const setScale = (z: number) => {
    setFit(false);
    setZoom(Math.max(0.02, Math.min(32, z)));
  };

  const onWheel = (e: WheelEvent) => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    setScale(scale * (e.deltaY < 0 ? 1.15 : 1 / 1.15));
  };

  const onPointerDown = (e: ReactPointerEvent) => {
    if (e.button !== 0) return;
    const start = { x: e.clientX - pan.x, y: e.clientY - pan.y };
    const move = (m: PointerEvent) => setPan({ x: m.clientX - start.x, y: m.clientY - start.y });
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  if (failed) return <ViewerError doc={doc} message={t('viewer.imageFailed')} />;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <ViewerBar>
        <ToolButton label={t('viewer.zoomOut')} onClick={() => setScale(scale / 1.25)}>
          <Minus />
        </ToolButton>
        <BarText>{Math.round(scale * 100)}%</BarText>
        <ToolButton label={t('viewer.zoomIn')} onClick={() => setScale(scale * 1.25)}>
          <Plus />
        </ToolButton>
        <ToolButton
          label={t('viewer.fit')}
          pressed={fit}
          onClick={() => {
            setFit(true);
            setPan({ x: 0, y: 0 });
          }}
        >
          <Maximize />
        </ToolButton>
        <ToolButton
          label={t('viewer.actualSize')}
          pressed={!fit && zoom === 1}
          onClick={() => {
            setScale(1);
            setPan({ x: 0, y: 0 });
          }}
        >
          <Scan />
        </ToolButton>
        <ToolButton label={t('viewer.rotate')} onClick={() => setRotate((r) => (r + 90) % 360)}>
          <RotateCw />
        </ToolButton>
        <ToolButton
          label={t('viewer.background')}
          onClick={() =>
            setBg((b) => (b === 'checker' ? 'dark' : b === 'dark' ? 'light' : 'checker'))
          }
        >
          <SquareDashed />
        </ToolButton>
        {doc.ref && editable(doc.ref.path) ? (
          <ToolButton label={t('imageEdit.edit')} onClick={onEdit}>
            <Pencil />
          </ToolButton>
        ) : null}
        <Gap />
        {size ? <BarText>{`${String(size.w)} × ${String(size.h)}`}</BarText> : null}
        <BarText>{formatBytes(doc.size)}</BarText>
      </ViewerBar>
      {/* Pan with the pointer; zoom with Ctrl/⌘ + wheel. */}
      {}
      <div
        ref={box}
        onWheel={onWheel}
        onPointerDown={onPointerDown}
        onDoubleClick={() => (fit ? setScale(1) : setFit(true))}
        className="relative min-h-0 flex-1 cursor-grab touch-none overflow-hidden select-none active:cursor-grabbing"
      >
        {!url.data ? (
          <div className="absolute inset-0 flex items-center justify-center">
            <Spinner />
          </div>
        ) : (
          <div
            className="absolute top-1/2 left-1/2"
            style={{
              transform: `translate(calc(-50% + ${String(pan.x)}px), calc(-50% + ${String(pan.y)}px)) rotate(${String(rotate)}deg)`,
            }}
          >
            <img
              src={url.data}
              alt={doc.name}
              draggable={false}
              onLoad={(e) =>
                setSize({
                  w: e.currentTarget.naturalWidth || 1,
                  h: e.currentTarget.naturalHeight || 1,
                })
              }
              onError={() => setFailed(true)}
              className={cn(
                'block max-w-none shadow-[var(--shadow-sm)]',
                scale >= 3 && '[image-rendering:pixelated]',
              )}
              style={{
                width: size ? size.w * scale : undefined,
                height: size ? size.h * scale : undefined,
                background: BACKGROUNDS[bg],
              }}
            />
          </div>
        )}
      </div>
    </div>
  );
}
