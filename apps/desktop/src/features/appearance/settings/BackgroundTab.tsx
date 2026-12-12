// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Appearance → Background: a colour, a gradient, an image or an animated effect behind the
 * app, a vignette and grain over it, and how animations run.
 */
import { ImagePlus, Plus, Trash2, X } from 'lucide-react';
import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Segmented, Switch } from '@/components/ui/controls';
import { Card, Row } from '@/components/ui/misc';
import { errorMessage } from '@/lib/ipc';
import { cn } from '@/lib/cn';

import { useImage } from '../background/Backdrop';
import { glowCss, gradientCss } from '../background/css';
import { mix } from '../color';
import { useThemeEditor } from '../edit';
import { deleteImage, importImage } from '../images';
import {
  ASSET_PREFIX,
  EFFECTS,
  assetId,
  type AnimatedBackground,
  type Background,
  type BackgroundKind,
  type EffectId,
  type GradientType,
  type ImageFit,
  type ThemeDef,
} from '../model';
import { useAppearance, type AssetMeta, type FrameRate } from '../store';
import { ColorInput, SliderRow, percent } from './controls';
import { useEffectPicture } from './thumbs';

/** Effects whose density setting does something. */
const DENSITY: ReadonlySet<EffectId> = new Set(['topo', 'starfield', 'rain', 'constellation']);

/** A background of `kind` to start from, in the theme's colours. */
function startOf(kind: BackgroundKind, theme: ThemeDef): Background {
  const c = theme.colors;
  switch (kind) {
    case 'solid':
      return { kind: 'solid' };
    case 'gradient':
      return {
        kind: 'gradient',
        type: 'linear',
        angle: 160,
        stops: [
          { color: c.bg, at: 0 },
          { color: mix(c.bg, c.glow[0], 0.35), at: 60 },
          { color: mix(c.bg, c.glow[1], 0.5), at: 100 },
        ],
      };
    case 'image':
      return { kind: 'image', asset: '', fit: 'cover', blur: 0, dim: 0.3 };
    case 'animated':
      return {
        kind: 'animated',
        effect: 'smoke',
        colors: [c.glow[0], c.glow[1], c.accent],
        speed: 1,
        intensity: 1,
        scale: 1,
        density: 0.5,
      };
  }
}

function EffectCard({
  effect,
  background,
  theme,
  active,
  onPick,
}: {
  effect: EffectId;
  background: AnimatedBackground;
  theme: ThemeDef;
  active: boolean;
  onPick: () => void;
}) {
  const { t } = useTranslation();
  const bg = { ...background, effect };
  const picture = useEffectPicture(bg, theme);
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onPick}
      className={cn(
        'flex flex-col gap-1 rounded-[var(--radius-card)] p-1.5 text-left ring-2 ring-transparent ring-inset',
        active ? 'ring-accent' : 'hover:bg-text/[0.04]',
      )}
    >
      <span
        className="relative block aspect-[16/10] overflow-hidden rounded-[6px]"
        style={{ background: glowCss(bg.colors, theme.colors.bg, 0.45 * bg.intensity) }}
      >
        {picture ? (
          <img
            alt=""
            src={picture}
            className="absolute inset-0 size-full object-cover"
            style={{ imageRendering: effect === 'pixel' ? 'pixelated' : 'auto' }}
          />
        ) : null}
      </span>
      <span className="truncate px-0.5 text-[12px] font-medium">
        {t(`appearance.effect.${effect}`)}
      </span>
    </button>
  );
}

function GradientEditor({
  background,
  onChange,
}: {
  background: Extract<Background, { kind: 'gradient' }>;
  onChange: (b: Background) => void;
}) {
  const { t } = useTranslation();
  const set = (patch: Partial<typeof background>) => onChange({ ...background, ...patch });
  const stops = background.stops;
  return (
    <>
      <div
        className="border-border h-14 rounded-[var(--radius-control)] border"
        style={{ background: gradientCss(background.type, background.angle, stops) }}
      />
      <Row label={t('appearance.gradientType')}>
        <Segmented<GradientType>
          ariaLabel={t('appearance.gradientType')}
          value={background.type}
          onChange={(type) => set({ type })}
          options={[
            { value: 'linear', label: t('appearance.linear') },
            { value: 'radial', label: t('appearance.radial') },
            { value: 'conic', label: t('appearance.conic') },
          ]}
        />
      </Row>
      {background.type === 'radial' ? null : (
        <SliderRow
          label={t('appearance.angle')}
          value={background.angle}
          min={0}
          max={360}
          step={1}
          format={(v) => `${String(v)}°`}
          onChange={(angle) => set({ angle })}
        />
      )}
      {stops.map((stop, i) => (
        <Row key={i} label={t('appearance.stop', { n: i + 1 })}>
          <span className="flex items-center gap-2">
            <input
              type="range"
              aria-label={t('appearance.stopPosition', { n: i + 1 })}
              min={0}
              max={100}
              value={stop.at}
              onChange={(e) =>
                set({
                  stops: stops.map((s, j) => (j === i ? { ...s, at: Number(e.target.value) } : s)),
                })
              }
              className="accent-accent w-28"
            />
            <ColorInput
              label={t('appearance.stop', { n: i + 1 })}
              value={stop.color}
              onChange={(color) =>
                set({ stops: stops.map((s, j) => (j === i ? { ...s, color } : s)) })
              }
            />
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={t('appearance.removeStop', { n: i + 1 })}
              disabled={stops.length <= 2}
              onClick={() => set({ stops: stops.filter((_, j) => j !== i) })}
            >
              <X />
            </Button>
          </span>
        </Row>
      ))}
      <Button
        size="sm"
        variant="ghost"
        disabled={stops.length >= 8}
        onClick={() => {
          const last = stops[stops.length - 1];
          set({
            stops: [
              ...stops.map((s) => ({ ...s, at: Math.round(s.at * 0.85) })),
              { color: last?.color ?? '#000000', at: 100 },
            ],
          });
        }}
      >
        <Plus />
        {t('appearance.addStop')}
      </Button>
    </>
  );
}

/** An imported image: picked as the background by a click, deleted from the vault by its bin. */
function ImageCard({
  image,
  active,
  onPick,
  onDelete,
}: {
  image: AssetMeta;
  active: boolean;
  onPick: () => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation();
  const url = useImage(`${ASSET_PREFIX}${image.id}`);
  return (
    <div
      className={cn(
        'flex min-w-0 flex-col gap-1 rounded-[var(--radius-card)] p-1.5 ring-2 ring-transparent ring-inset',
        active ? 'ring-accent' : 'hover:bg-text/[0.04]',
      )}
    >
      <button
        type="button"
        aria-pressed={active}
        aria-label={image.name}
        onClick={onPick}
        className="bg-text/[0.05] relative block aspect-[16/10] overflow-hidden rounded-[6px]"
      >
        {url ? <img alt="" src={url} className="absolute inset-0 size-full object-cover" /> : null}
      </button>
      <span className="flex min-w-0 items-center gap-1">
        <span className="min-w-0 flex-1 truncate px-0.5 text-[12px] font-medium" title={image.name}>
          {image.name}
        </span>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={t('appearance.deleteImage', { name: image.name })}
          onClick={onDelete}
        >
          <Trash2 />
        </Button>
      </span>
    </div>
  );
}

function ImagePicker({
  background,
  onChange,
}: {
  background: Extract<Background, { kind: 'image' }>;
  onChange: (b: Background) => void;
}) {
  const { t } = useTranslation();
  const input = useRef<HTMLInputElement>(null);
  const assets = useAppearance((s) => s.library.assets);
  const images = assets.filter((a) => a.kind === 'image');
  const set = (patch: Partial<typeof background>) => onChange({ ...background, ...patch });
  const current = assetId(background.asset);
  const remove = (image: AssetMeta) => {
    void deleteImage(image.id)
      .then((undo) =>
        toast(t('appearance.imageDeleted', { name: image.name }), {
          action: {
            label: t('appearance.undo'),
            onClick: () => void undo().catch((err: unknown) => toast.error(errorMessage(err))),
          },
        }),
      )
      .catch((err: unknown) => toast.error(errorMessage(err)));
  };
  return (
    <>
      <Row label={t('appearance.image')} description={t('appearance.imageHint')}>
        <Button size="sm" onClick={() => input.current?.click()}>
          <ImagePlus />
          {t('appearance.chooseImage')}
        </Button>
        <input
          ref={input}
          type="file"
          accept="image/*"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (!file) return;
            void importImage(file)
              .then((meta) => set({ asset: `${ASSET_PREFIX}${meta.id}` }))
              .catch((err: unknown) => toast.error(errorMessage(err)));
          }}
        />
      </Row>
      {images.length ? (
        <div
          role="group"
          aria-label={t('appearance.images')}
          className="grid grid-cols-2 gap-1 sm:grid-cols-3 xl:grid-cols-4"
        >
          {images.map((image) => (
            <ImageCard
              key={image.id}
              image={image}
              active={image.id === current}
              onPick={() => set({ asset: `${ASSET_PREFIX}${image.id}` })}
              onDelete={() => remove(image)}
            />
          ))}
        </div>
      ) : null}
      <Row label={t('appearance.fit')}>
        <Segmented<ImageFit>
          ariaLabel={t('appearance.fit')}
          value={background.fit}
          onChange={(fit) => set({ fit })}
          options={[
            { value: 'cover', label: t('appearance.fitCover') },
            { value: 'contain', label: t('appearance.fitContain') },
            { value: 'tile', label: t('appearance.fitTile') },
          ]}
        />
      </Row>
      <SliderRow
        label={t('appearance.imageBlur')}
        value={background.blur}
        min={0}
        max={60}
        step={1}
        format={(v) => `${String(v)}px`}
        onChange={(blur) => set({ blur })}
      />
      <SliderRow
        label={t('appearance.dim')}
        value={background.dim}
        min={0}
        max={1}
        format={percent}
        onChange={(dim) => set({ dim })}
      />
    </>
  );
}

function EffectEditor({
  background,
  theme,
  onChange,
}: {
  background: AnimatedBackground;
  theme: ThemeDef;
  onChange: (b: Background) => void;
}) {
  const { t } = useTranslation();
  const set = (patch: Partial<AnimatedBackground>) => onChange({ ...background, ...patch });
  const colors = background.colors;
  return (
    <>
      <div className="grid grid-cols-2 gap-1 sm:grid-cols-3 xl:grid-cols-5">
        {EFFECTS.map((effect) => (
          <EffectCard
            key={effect}
            effect={effect}
            background={background}
            theme={theme}
            active={background.effect === effect}
            onPick={() => set({ effect })}
          />
        ))}
      </div>
      <Row label={t('appearance.effectColors')}>
        <span className="flex flex-wrap items-center justify-end gap-2">
          {colors.map((color, i) => (
            <span key={i} className="flex items-center">
              <ColorInput
                label={t('appearance.effectColor', { n: i + 1 })}
                value={color}
                onChange={(hex) => set({ colors: colors.map((c, j) => (j === i ? hex : c)) })}
              />
              {colors.length > 2 ? (
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={t('appearance.removeColor', { n: i + 1 })}
                  onClick={() => set({ colors: colors.filter((_, j) => j !== i) })}
                >
                  <X />
                </Button>
              ) : null}
            </span>
          ))}
          {colors.length < 4 ? (
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={t('appearance.addColor')}
              onClick={() => set({ colors: [...colors, theme.colors.accent] })}
            >
              <Plus />
            </Button>
          ) : null}
        </span>
      </Row>
      <SliderRow
        label={t('appearance.speed')}
        value={background.speed}
        min={0.1}
        max={3}
        format={(v) => `${v.toFixed(1)}×`}
        onChange={(speed) => set({ speed })}
      />
      <SliderRow
        label={t('appearance.intensity')}
        value={background.intensity}
        min={0}
        max={2}
        format={percent}
        onChange={(intensity) => set({ intensity })}
      />
      {background.effect === 'glow' ? null : (
        <SliderRow
          label={t('appearance.scale')}
          value={background.scale}
          min={0.25}
          max={4}
          format={(v) => `${v.toFixed(2)}×`}
          onChange={(scale) => set({ scale })}
        />
      )}
      {DENSITY.has(background.effect) ? (
        <SliderRow
          label={t('appearance.density')}
          value={background.density}
          min={0}
          max={1}
          format={percent}
          onChange={(density) => set({ density })}
        />
      ) : null}
    </>
  );
}

export function BackgroundTab() {
  const { t } = useTranslation();
  const { theme, change } = useThemeEditor();
  const prefs = useAppearance((s) => s.prefs);
  const setPrefs = useAppearance((s) => s.setPrefs);
  const bg = theme.background;
  const setBackground = (background: Background) => change((th) => ({ ...th, background }));
  const setOverlay = (patch: Partial<ThemeDef['overlay']>) =>
    change((th) => ({ ...th, overlay: { ...th.overlay, ...patch } }));
  return (
    <>
      <Card title={t('appearance.background')}>
        <Segmented<BackgroundKind>
          ariaLabel={t('appearance.backgroundKind')}
          className="mb-2"
          value={bg.kind}
          onChange={(kind) => {
            if (kind !== bg.kind) setBackground(startOf(kind, theme));
          }}
          options={[
            { value: 'solid', label: t('appearance.kindSolid') },
            { value: 'gradient', label: t('appearance.kindGradient') },
            { value: 'image', label: t('appearance.kindImage') },
            { value: 'animated', label: t('appearance.kindAnimated') },
          ]}
        />
        {bg.kind === 'solid' ? (
          <p className="text-muted text-[13px]">{t('appearance.solidHint')}</p>
        ) : null}
        {bg.kind === 'gradient' ? (
          <GradientEditor background={bg} onChange={setBackground} />
        ) : null}
        {bg.kind === 'image' ? <ImagePicker background={bg} onChange={setBackground} /> : null}
        {bg.kind === 'animated' ? (
          <EffectEditor background={bg} theme={theme} onChange={setBackground} />
        ) : null}
      </Card>
      <Card title={t('appearance.overlay')}>
        <Row label={t('appearance.readable')} description={t('appearance.readableHint')}>
          <Switch
            label={t('appearance.readable')}
            checked={theme.overlay.readable}
            onCheckedChange={(readable) => setOverlay({ readable })}
          />
        </Row>
        <SliderRow
          label={t('appearance.vignette')}
          value={theme.overlay.vignette}
          min={0}
          max={1}
          format={percent}
          onChange={(vignette) => setOverlay({ vignette })}
        />
        <SliderRow
          label={t('appearance.grain')}
          value={theme.overlay.grain}
          min={0}
          max={1}
          format={percent}
          onChange={(grain) => setOverlay({ grain })}
        />
      </Card>
      <Card title={t('appearance.motion')}>
        <Row label={t('settings.animatedBackground')} description={t('appearance.animateHint')}>
          <Switch
            checked={prefs.animate}
            onCheckedChange={(animate) => setPrefs({ animate })}
            label={t('settings.animatedBackground')}
          />
        </Row>
        <Row label={t('appearance.frameRate')} description={t('appearance.frameRateHint')}>
          <Segmented<FrameRate>
            ariaLabel={t('appearance.frameRate')}
            value={prefs.frameRate}
            onChange={(frameRate) => setPrefs({ frameRate })}
            options={[
              { value: 'smooth', label: t('appearance.frameSmooth') },
              { value: 'balanced', label: t('appearance.frameBalanced') },
              { value: 'saver', label: t('appearance.frameSaver') },
            ]}
          />
        </Row>
        <Row
          label={t('appearance.pauseUnfocused')}
          description={t('appearance.pauseUnfocusedHint')}
        >
          <Switch
            checked={prefs.pauseUnfocused}
            onCheckedChange={(pauseUnfocused) => setPrefs({ pauseUnfocused })}
            label={t('appearance.pauseUnfocused')}
          />
        </Row>
      </Card>
    </>
  );
}
