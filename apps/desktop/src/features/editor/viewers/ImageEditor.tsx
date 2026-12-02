// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Editing an image: rotate, flip, crop (free or to an aspect ratio) and resize, with undo and
 * redo. Saving writes PNG, JPEG or WebP through the editor's usual save (Mod+S, Save as, the
 * unsaved-changes prompts); other formats are saved as one of those. Works for files on this
 * device and on hosts alike.
 */
import {
  Check,
  Crop,
  FlipHorizontal2,
  FlipVertical2,
  Redo2,
  RotateCcw,
  RotateCw,
  Save,
  Scaling,
  Undo2,
  X,
} from 'lucide-react';
import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Select, Spinner, Switch } from '@/components/ui/controls';
import { Field, NumberInput } from '@/components/ui/input';
import { Dialog } from '@/components/ui/overlay';
import { commands, errorMessage } from '@/lib/ipc';
import { cn } from '@/lib/cn';
import i18n from '@/lib/i18n';

import { saveDoc } from '../documents';
import type { EditorDoc } from '../store';
import { BarText, Gap, ToolButton, ViewerBar } from './common';
import {
  aspectRect,
  clampRect,
  crop,
  decode,
  flip,
  resize,
  rotate,
  type Canvas,
  type Rect,
} from './imageOps';
import { applyOp, endSession, redo, startSession, undo, useImageSessions } from './imageSessions';
import { ViewerError } from './ViewerError';

/** Largest file the editor opens. */
const MAX_BYTES = 64 * 1024 * 1024;
/** Largest image (pixels) it edits. */
const MAX_PIXELS = 64_000_000;
const CHUNK = 1024 * 1024;

const ASPECTS: { id: string; ratio: number | null }[] = [
  { id: 'free', ratio: null },
  { id: '1:1', ratio: 1 },
  { id: '4:3', ratio: 4 / 3 },
  { id: '3:2', ratio: 3 / 2 },
  { id: '16:9', ratio: 16 / 9 },
  { id: '9:16', ratio: 9 / 16 },
];

async function readAll(doc: EditorDoc): Promise<Uint8Array> {
  const ref = doc.ref;
  if (!ref) throw new Error('no file');
  const size = doc.size ?? 0;
  if (size > MAX_BYTES) throw new Error(i18n.t('imageEdit.tooLarge'));
  const out = new Uint8Array(size);
  let at = 0;
  while (at < size) {
    const b64 = await commands.fsReadRange(ref.source, ref.path, at, Math.min(CHUNK, size - at));
    const bin = atob(b64);
    if (bin.length === 0) break;
    for (let i = 0; i < bin.length && at + i < size; i++) out[at + i] = bin.charCodeAt(i);
    at += bin.length;
  }
  return out.subarray(0, at);
}

type Handle = 'move' | 'nw' | 'ne' | 'sw' | 'se' | 'new';

function ResizeDialog({
  w,
  h,
  onClose,
  onApply,
}: {
  w: number;
  h: number;
  onClose: () => void;
  onApply: (w: number, h: number) => void;
}) {
  const { t } = useTranslation();
  const [size, setSize] = useState({ w, h });
  const [keep, setKeep] = useState(true);
  const ratio = w / h;
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={t('imageEdit.resizeTitle')}
      description={t('imageEdit.current', { w, h })}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" onClick={() => onApply(size.w, size.h)}>
            {t('imageEdit.resize')}
          </Button>
        </>
      }
    >
      <div className="grid grid-cols-2 gap-3">
        <Field label={t('imageEdit.width')}>
          {(id) => (
            <NumberInput
              id={id}
              min={1}
              max={20000}
              value={size.w}
              onValue={(v) =>
                setSize({ w: v, h: keep ? Math.max(1, Math.round(v / ratio)) : size.h })
              }
            />
          )}
        </Field>
        <Field label={t('imageEdit.height')}>
          {(id) => (
            <NumberInput
              id={id}
              min={1}
              max={20000}
              value={size.h}
              onValue={(v) =>
                setSize({ h: v, w: keep ? Math.max(1, Math.round(v * ratio)) : size.w })
              }
            />
          )}
        </Field>
      </div>
      <label className="mt-4 flex items-center gap-3 text-[13px] font-semibold">
        <Switch checked={keep} onCheckedChange={setKeep} label={t('imageEdit.keepAspect')} />
        {t('imageEdit.keepAspect')}
      </label>
    </Dialog>
  );
}

export function ImageEditor({ doc, onDone }: { doc: EditorDoc; onDone: () => void }) {
  const { t } = useTranslation();
  const session = useImageSessions((st) => st.sessions[doc.id]);
  const [error, setError] = useState<string | null>(null);
  const [cropping, setCropping] = useState<{ rect: Rect; aspect: string } | null>(null);
  const [resizing, setResizing] = useState(false);
  const [view, setView] = useState({ scale: 1, w: 0, h: 0 });
  const box = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const shown = useRef<HTMLCanvasElement>(null);
  // Keys (undo, Mod+S) keep working after a dialog or the crop frame closes.
  // (After a dialog's closing animation, which hands focus back on its own.)
  const refocus = () => {
    requestAnimationFrame(() => root.current?.focus());
    setTimeout(() => {
      if (!root.current?.contains(document.activeElement)) root.current?.focus();
    }, 250);
  };
  const current = session ? (session.steps[session.at] ?? null) : null;
  const loaded = session?.version === (doc.version ?? null);

  // Read and decode the file: when editing starts, and again once it was saved (the session
  // then starts from what was written).
  useEffect(() => {
    if (loaded) return;
    let cancelled = false;
    const version = doc.version ?? null;
    void readAll(doc)
      .then((bytes) => decode(bytes, doc.ref?.path ?? doc.name))
      .then((c) => {
        if (cancelled) return;
        if (c.width * c.height > MAX_PIXELS) throw new Error(t('imageEdit.tooLarge'));
        startSession(doc.id, c, version);
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(errorMessage(e));
      });
    return () => {
      cancelled = true;
    };
    // The file's version, not every change of the document, reloads it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc.id, doc.version, loaded]);

  const dirty = session ? session.at !== session.saved : false;

  // Fit the image into the view.
  useEffect(() => {
    const el = box.current;
    if (!el || !current) return;
    const update = () => {
      const r = el.getBoundingClientRect();
      // Fit the view; small images are enlarged (up to 16×) so they can be cropped.
      const scale = Math.min(16, (r.width - 48) / current.width, (r.height - 48) / current.height);
      setView({ scale: Math.max(0.01, scale), w: current.width, h: current.height });
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [current]);

  // Draw the current step.
  useEffect(() => {
    const c = shown.current;
    if (!c || !current) return;
    c.width = current.width;
    c.height = current.height;
    c.getContext('2d')?.drawImage(current, 0, 0);
  }, [current]);

  const apply = (op: (c: Canvas) => Canvas) => {
    try {
      applyOp(doc.id, op);
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  const startCrop = () => {
    if (!current) return;
    setCropping({ rect: { x: 0, y: 0, w: current.width, h: current.height }, aspect: 'free' });
  };
  const applyCrop = () => {
    if (!cropping) return;
    const r = cropping.rect;
    setCropping(null);
    apply((c) => crop(c, r));
    refocus();
  };

  // Crop rectangle: drag to draw, inside to move, corners to resize.
  const onCropPointer = (e: ReactPointerEvent, handle: Handle) => {
    if (!cropping || !current || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const origin = shown.current?.getBoundingClientRect();
    if (!origin) return;
    const toImage = (cx: number, cy: number) => ({
      x: ((cx - origin.left) / origin.width) * current.width,
      y: ((cy - origin.top) / origin.height) * current.height,
    });
    const start = toImage(e.clientX, e.clientY);
    const from = cropping.rect;
    const ratio = ASPECTS.find((a) => a.id === cropping.aspect)?.ratio ?? null;
    const W = current.width;
    const H = current.height;
    const move = (m: PointerEvent) => {
      const p = toImage(m.clientX, m.clientY);
      const dx = p.x - start.x;
      const dy = p.y - start.y;
      let r: Rect;
      if (handle === 'move') {
        r = {
          ...from,
          x: Math.max(0, Math.min(W - from.w, from.x + dx)),
          y: Math.max(0, Math.min(H - from.h, from.y + dy)),
        };
      } else {
        // The fixed corner and the dragged one.
        const anchor =
          handle === 'new'
            ? start
            : {
                x: handle.includes('w') ? from.x + from.w : from.x,
                y: handle.includes('n') ? from.y + from.h : from.y,
              };
        let w = Math.max(-anchor.x, Math.min(W - anchor.x, p.x - anchor.x));
        let h = Math.max(-anchor.y, Math.min(H - anchor.y, p.y - anchor.y));
        if (ratio) {
          if (Math.abs(w) / ratio > Math.abs(h)) h = (Math.sign(h) || 1) * (Math.abs(w) / ratio);
          else w = (Math.sign(w) || 1) * Math.abs(h) * ratio;
          // Keep inside the image.
          const maxW = w < 0 ? anchor.x : W - anchor.x;
          const maxH = h < 0 ? anchor.y : H - anchor.y;
          const k = Math.min(1, maxW / Math.abs(w || 1), maxH / Math.abs(h || 1));
          w *= k;
          h *= k;
        }
        r = clampRect({ x: anchor.x, y: anchor.y, w, h }, W, H);
      }
      setCropping((c) => (c ? { ...c, rect: r } : c));
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) redo(doc.id);
      else undo(doc.id);
    } else if (mod && e.key.toLowerCase() === 'y') {
      e.preventDefault();
      redo(doc.id);
    } else if (cropping && e.key === 'Enter') {
      e.preventDefault();
      applyCrop();
    } else if (cropping && e.key === 'Escape') {
      e.preventDefault();
      setCropping(null);
    }
  };

  if (error) return <ViewerError doc={doc} message={error} />;
  const busy = !session || !current || !loaded;
  const s = view.scale;
  const r = cropping?.rect;
  const handles: Handle[] = ['nw', 'ne', 'sw', 'se'];

  return (
    // Keys for undo, redo and the crop (the toolbar buttons do the same).
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions
    <div
      ref={root}
      className="flex h-full min-h-0 flex-col outline-none"
      tabIndex={-1}
      onKeyDown={onKeyDown}
    >
      <ViewerBar>
        {cropping ? (
          <>
            <Select
              aria-label={t('imageEdit.aspect')}
              value={cropping.aspect}
              className="h-7 w-auto py-0 text-[12.5px]"
              onChange={(e) => {
                const aspect = e.target.value;
                const ratio = ASPECTS.find((a) => a.id === aspect)?.ratio ?? null;
                if (current)
                  setCropping({ aspect, rect: aspectRect(current.width, current.height, ratio) });
              }}
            >
              {ASPECTS.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.id === 'free' ? t('imageEdit.free') : a.id}
                </option>
              ))}
            </Select>
            {r ? (
              <BarText>{`${String(Math.round(r.w))} × ${String(Math.round(r.h))}`}</BarText>
            ) : null}
            <Gap />
            <Button size="sm" variant="ghost" onClick={() => setCropping(null)}>
              {t('common.cancel')}
            </Button>
            <Button size="sm" variant="primary" onClick={applyCrop}>
              <Check className="size-3.5" />
              {t('imageEdit.applyCrop')}
            </Button>
          </>
        ) : (
          <>
            <ToolButton
              label={t('imageEdit.undo')}
              disabled={!session || session.at === 0}
              onClick={() => undo(doc.id)}
            >
              <Undo2 />
            </ToolButton>
            <ToolButton
              label={t('imageEdit.redo')}
              disabled={!session || session.at >= session.steps.length - 1}
              onClick={() => redo(doc.id)}
            >
              <Redo2 />
            </ToolButton>
            <span className="bg-border mx-1 h-4 w-px shrink-0" />
            <ToolButton
              label={t('imageEdit.rotateLeft')}
              disabled={busy}
              onClick={() => apply((c) => rotate(c, -1))}
            >
              <RotateCcw />
            </ToolButton>
            <ToolButton
              label={t('imageEdit.rotateRight')}
              disabled={busy}
              onClick={() => apply((c) => rotate(c, 1))}
            >
              <RotateCw />
            </ToolButton>
            <ToolButton
              label={t('imageEdit.flipH')}
              disabled={busy}
              onClick={() => apply((c) => flip(c, true))}
            >
              <FlipHorizontal2 />
            </ToolButton>
            <ToolButton
              label={t('imageEdit.flipV')}
              disabled={busy}
              onClick={() => apply((c) => flip(c, false))}
            >
              <FlipVertical2 />
            </ToolButton>
            <ToolButton label={t('imageEdit.crop')} disabled={busy} onClick={startCrop}>
              <Crop />
            </ToolButton>
            <ToolButton
              label={t('imageEdit.resize')}
              disabled={busy}
              onClick={() => setResizing(true)}
            >
              <Scaling />
            </ToolButton>
            <Gap />
            {current ? (
              <BarText>{`${String(current.width)} × ${String(current.height)}`}</BarText>
            ) : null}
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                endSession(doc.id);
                onDone();
              }}
            >
              <X className="size-3.5" />
              {dirty ? t('imageEdit.discard') : t('imageEdit.close')}
            </Button>
            <Button
              size="sm"
              variant="primary"
              disabled={!dirty || doc.saving}
              onClick={() => void saveDoc(doc.id)}
            >
              <Save className="size-3.5" />
              {t('common.save')}
            </Button>
          </>
        )}
      </ViewerBar>
      <div ref={box} className="relative min-h-0 flex-1 overflow-hidden select-none">
        {busy ? (
          <div className="absolute inset-0 flex items-center justify-center">
            <Spinner />
          </div>
        ) : (
          <div
            className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2"
            style={{ width: view.w * s, height: view.h * s }}
          >
            <canvas
              ref={shown}
              aria-label={doc.name}
              role="img"
              className={cn(
                'block size-full shadow-[var(--shadow-sm)]',
                s >= 3 && '[image-rendering:pixelated]',
              )}
              style={{
                background:
                  'repeating-conic-gradient(var(--surface-4) 0% 25%, transparent 0% 50%) 0 0 / 16px 16px',
              }}
            />
            {cropping && r ? (
              // Pointer-only crop frame (Enter applies, Escape cancels).
              <div
                className="absolute inset-0 cursor-crosshair touch-none"
                onPointerDown={(e) => onCropPointer(e, 'new')}
              >
                <div
                  data-crop
                  className="absolute cursor-move border border-white shadow-[0_0_0_9999px_rgb(0_0_0/0.55)] outline outline-1 outline-black/40"
                  style={{ left: r.x * s, top: r.y * s, width: r.w * s, height: r.h * s }}
                  onPointerDown={(e) => onCropPointer(e, 'move')}
                >
                  <div className="pointer-events-none absolute inset-0 [background:linear-gradient(to_right,transparent_33.2%,rgb(255_255_255/0.35)_33.3%,transparent_33.4%,transparent_66.6%,rgb(255_255_255/0.35)_66.7%,transparent_66.8%),linear-gradient(to_bottom,transparent_33.2%,rgb(255_255_255/0.35)_33.3%,transparent_33.4%,transparent_66.6%,rgb(255_255_255/0.35)_66.7%,transparent_66.8%)]" />
                  {handles.map((h) => (
                    <span
                      key={h}
                      onPointerDown={(e) => onCropPointer(e, h)}
                      className="absolute size-3 rounded-[3px] border border-black/40 bg-white"
                      style={{
                        left: h.includes('w') ? -6 : undefined,
                        right: h.includes('e') ? -6 : undefined,
                        top: h.includes('n') ? -6 : undefined,
                        bottom: h.includes('s') ? -6 : undefined,
                        cursor: h === 'nw' || h === 'se' ? 'nwse-resize' : 'nesw-resize',
                      }}
                    />
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        )}
      </div>
      {resizing && current ? (
        <ResizeDialog
          w={current.width}
          h={current.height}
          onClose={() => {
            setResizing(false);
            refocus();
          }}
          onApply={(w, h) => {
            setResizing(false);
            apply((c) => resize(c, w, h));
            refocus();
          }}
        />
      ) : null}
    </div>
  );
}
