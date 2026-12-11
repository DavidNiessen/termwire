// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Video and audio, streamed from the file (local or over SFTP) with seeking. Uses the system
 * webview's player, so which formats play depends on the system (MP4/H.264 and WebM nearly
 * everywhere; on Linux, the installed GStreamer plugins decide).
 */
import { Gauge, Music, Repeat } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Spinner } from '@/components/ui/controls';
import { DropdownMenu } from '@/components/ui/overlay';

import type { EditorDoc } from '../store';
import { BarText, formatBytes, Gap, ToolButton, useMediaUrl, ViewerBar } from './common';
import { ViewerError } from './ViewerError';

const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];

export function MediaViewer({
  doc,
  kind,
  visible,
}: {
  doc: EditorDoc;
  kind: 'video' | 'audio';
  visible: boolean;
}) {
  const { t } = useTranslation();
  const url = useMediaUrl(doc);
  const media = useRef<HTMLVideoElement & HTMLAudioElement>(null);
  const [loop, setLoop] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [failed, setFailed] = useState(false);
  const [size, setSize] = useState<{ w: number; h: number; duration: number } | null>(null);

  // Hidden tabs stop playing.
  useEffect(() => {
    if (!visible) media.current?.pause();
  }, [visible]);

  if (failed) return <ViewerError doc={doc} message={t('viewer.mediaFailed')} />;
  const time = (s: number) =>
    Number.isFinite(s)
      ? `${String(Math.floor(s / 60))}:${String(Math.floor(s % 60)).padStart(2, '0')}`
      : '';
  const common = {
    ref: media,
    src: url.data ?? undefined,
    controls: true,
    loop,
    preload: 'metadata' as const,
    onError: () => setFailed(true),
    onLoadedMetadata: (e: React.SyntheticEvent<HTMLMediaElement>) => {
      const el = e.currentTarget as HTMLVideoElement;
      el.playbackRate = speed;
      setSize({ w: el.videoWidth || 0, h: el.videoHeight || 0, duration: el.duration });
    },
  };
  return (
    <div className="flex h-full min-h-0 flex-col">
      <ViewerBar>
        <ToolButton label={t('viewer.loop')} pressed={loop} onClick={() => setLoop(!loop)}>
          <Repeat />
        </ToolButton>
        <DropdownMenu
          items={SPEEDS.map((s) => ({
            label: `${String(s)}×`,
            onSelect: () => {
              setSpeed(s);
              if (media.current) media.current.playbackRate = s;
            },
          }))}
          trigger={
            <button
              type="button"
              aria-label={t('viewer.speed')}
              className="text-muted hover:bg-text/[0.08] hover:text-text flex h-7 shrink-0 items-center gap-1 rounded-md px-1.5 text-[12px] font-medium"
            >
              <Gauge className="size-4" />
              {speed}×
            </button>
          }
        />
        <Gap />
        {size && kind === 'video' && size.w > 0 ? (
          <BarText>{`${String(size.w)} × ${String(size.h)}`}</BarText>
        ) : null}
        {size ? <BarText>{time(size.duration)}</BarText> : null}
        <BarText>{formatBytes(doc.size)}</BarText>
      </ViewerBar>
      <div className="relative flex min-h-0 flex-1 items-center justify-center bg-black/30 p-4">
        {!url.data ? (
          <Spinner />
        ) : kind === 'video' ? (
          // Captions are not part of a plain video file.
          // eslint-disable-next-line jsx-a11y/media-has-caption
          <video
            {...common}
            className="max-h-full max-w-full rounded-[var(--radius-card)] shadow-[var(--shadow)]"
          />
        ) : (
          <div className="bg-surface-2 border-border flex w-full max-w-xl flex-col items-center gap-4 rounded-[var(--radius-card)] border p-5">
            <div className="bg-accent-soft text-accent-text flex size-20 items-center justify-center rounded-full">
              <Music className="size-9" />
            </div>
            <p className="text-text max-w-full truncate text-[15px] font-semibold">{doc.name}</p>
            {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
            <audio {...common} className="w-full" />
          </div>
        )}
      </div>
    </div>
  );
}
