// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Appearance → Editor: the colour, bold and italics of each kind of code, what is behind the
 * code, the cursor, selection, line numbers and other highlights, the colours of bracket pairs,
 * and the editor's font and cursor. A preview shows them as the editor will. The colours belong
 * to the theme (`ThemeDef.editor`); the font and cursor are editor settings.
 */
import { Palette, RotateCcw } from 'lucide-react';
import { Fragment, type CSSProperties, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Segmented, Switch } from '@/components/ui/controls';
import { Card, Row } from '@/components/ui/misc';
import { cn } from '@/lib/cn';
import { useSettings } from '@/lib/queries';
import { EditorLookCard } from '@/features/editor/EditorSettings';
import { editorPalette, type EditorPalette } from '@/features/editor/monaco/palette';
import { useEditorSettings } from '@/features/editor/settings';
import { DEFAULT_TERMINAL_SETTINGS, type TerminalSettings } from '@/features/terminal/settings';

import { opaqueHex } from '../color';
import { useThemeEditor } from '../edit';
import {
  DEFAULT_EDITOR,
  EDITOR_COLORS,
  SYNTAX_TOKENS,
  type EditorColor,
  type SyntaxStyle,
  type SyntaxToken,
  type ThemeEditor,
} from '../model';
import { ColorInput, ContrastBadge, SliderRow, percent } from './controls';

type Segment = [SyntaxToken | 'text' | 'bracket', string];

// prettier-ignore
const SAMPLE: Segment[][] = [
  [['comment', '// Greets everyone on the guest list']],
  [['keyword', 'import'], ['text', ' '], ['bracket', '{'], ['text', ' '], ['variable', 'readFile'], ['text', ' '], ['bracket', '}'], ['text', ' '], ['keyword', 'from'], ['text', ' '], ['string', "'node:fs'"], ['punctuation', ';']],
  [],
  [['keyword', 'export class'], ['text', ' '], ['type', 'Greeter'], ['bracket', '<'], ['type', 'T'], ['bracket', '>'], ['text', ' '], ['bracket', '{']],
  [['text', '  '], ['keyword', 'private'], ['text', ' '], ['property', 'count'], ['text', ' '], ['operator', '='], ['text', ' '], ['number', '42'], ['punctuation', ';']],
  [['text', '  '], ['keyword', 'static'], ['text', ' '], ['constant', 'MAX'], ['text', ' '], ['operator', '='], ['text', ' '], ['constant', 'true'], ['punctuation', ';']],
  [],
  [['text', '  '], ['function', 'greet'], ['bracket', '('], ['parameter', 'name'], ['punctuation', ':'], ['text', ' '], ['type', 'string'], ['bracket', ')'], ['text', ' '], ['bracket', '{']],
  [['text', '    '], ['keyword', 'const'], ['text', ' '], ['variable', 'ok'], ['text', ' '], ['operator', '='], ['text', ' '], ['regexp', '/^[a-z]+$/i'], ['punctuation', '.'], ['function', 'test'], ['bracket', '('], ['parameter', 'name'], ['bracket', ')'], ['punctuation', ';']],
  [['text', '    '], ['keyword', 'return'], ['text', ' '], ['bracket', '<'], ['tag', 'p'], ['text', ' '], ['attribute', 'class'], ['operator', '='], ['string', '"note"'], ['bracket', '>'], ['variable', 'ok'], ['text', ' '], ['invalid', '@@'], ['bracket', '</'], ['tag', 'p'], ['bracket', '>'], ['punctuation', ';']],
  [['text', '  '], ['bracket', '}']],
  [['bracket', '}']],
];

/**
 * How deep each bracket of the sample is (-1: not a bracket). Openers take the colour of their
 * depth and go one deeper; closers come back up first.
 */
const DEPTHS: number[][] = (() => {
  let depth = 0;
  return SAMPLE.map((line) =>
    line.map(([kind, text]) => {
      if (kind !== 'bracket') return -1;
      if (['{', '(', '<', '[', '</'].includes(text)) return depth++;
      depth = Math.max(0, depth - 1);
      return depth;
    }),
  );
})();

/** The line the cursor is on, and the word that is selected, in the preview. */
const CURRENT_LINE = 8;
const SELECTED = 'count';

/** Code as the editor shows it, in the theme's editor colours. */
function EditorPreview({
  palette,
  bracketColors,
}: {
  palette: EditorPalette;
  bracketColors: boolean;
}) {
  const bracket = (d: number) =>
    bracketColors
      ? (palette.brackets[d % palette.brackets.length] ?? palette.foreground)
      : palette.tokens.punctuation.color;
  const tokenStyle = (s: SyntaxStyle & { color: string }): CSSProperties => ({
    color: s.color,
    fontWeight: s.bold ? 700 : undefined,
    fontStyle: s.italic ? 'italic' : undefined,
  });
  return (
    <div
      className="border-border overflow-hidden rounded-[var(--radius-control)] border"
      style={{ background: palette.backdrop }}
      aria-hidden
    >
      <div
        className="overflow-x-auto py-2 font-mono text-[12px] leading-[1.6]"
        style={{ background: palette.background, color: palette.foreground }}
      >
        {SAMPLE.map((line, i) => {
          const n = i + 1;
          const current = n === CURRENT_LINE;
          const indent = line[0]?.[0] === 'text' ? line[0][1].length / 2 : 0;
          return (
            <div
              key={i}
              className="relative flex min-h-[1.6em] pr-3 whitespace-pre"
              style={current ? { background: palette.lineHighlight } : undefined}
            >
              <span
                className="w-9 shrink-0 pr-3 text-right tabular-nums select-none"
                style={{ color: current ? palette.activeLineNumber : palette.lineNumber }}
              >
                {n}
              </span>
              <span className="relative">
                {Array.from({ length: indent }, (_, g) => (
                  <span
                    key={g}
                    className="absolute top-0 bottom-0 w-px"
                    style={{
                      left: `${String(g * 2)}ch`,
                      background:
                        g === indent - 1 && current
                          ? palette.indentGuideActive
                          : palette.indentGuide,
                    }}
                  />
                ))}
                {line.map(([kind, text], j) => {
                  const style: CSSProperties =
                    kind === 'text'
                      ? {}
                      : kind === 'bracket'
                        ? { color: bracket(DEPTHS[i]?.[j] ?? 0) }
                        : tokenStyle(palette.tokens[kind]);
                  if (kind === 'property' && text === SELECTED) {
                    style.background = palette.selection;
                  }
                  if (kind === 'parameter' && n === CURRENT_LINE) {
                    style.background = palette.findMatch;
                  }
                  return (
                    <Fragment key={j}>
                      <span style={style}>{text}</span>
                      {current && j === 2 ? (
                        <span
                          className="inline-block h-[1.25em] w-[2px] translate-y-[0.2em]"
                          style={{ background: palette.cursor }}
                        />
                      ) : null}
                    </Fragment>
                  );
                })}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** A colour that follows the theme until set, with a button to let it follow again. */
function OptionalColor({
  label,
  value,
  set,
  onChange,
  onReset,
  children,
}: {
  label: string;
  value: string;
  set: boolean;
  onChange: (hex: string) => void;
  onReset: () => void;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <span className="flex items-center gap-1.5">
      {children}
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label={t('appearance.editor.resetColor', { name: label })}
        title={t('appearance.editor.resetColor', { name: label })}
        className={cn(!set && 'invisible')}
        onClick={onReset}
      >
        <RotateCcw />
      </Button>
      <ColorInput label={label} value={value} onChange={onChange} />
    </span>
  );
}

/** A toggle with a letter (B, I) for bold or italics. */
function StyleToggle({
  label,
  pressed,
  onChange,
  children,
}: {
  label: string;
  pressed: boolean;
  onChange: (pressed: boolean) => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      onClick={() => onChange(!pressed)}
      className={cn(
        'border-border-strong flex size-8 items-center justify-center rounded-[var(--radius-control)] border font-serif text-[13px]',
        pressed ? 'bg-accent/20 text-accent-text border-accent/50' : 'text-subtle hover:text-text',
      )}
    >
      {children}
    </button>
  );
}

export function EditorTab() {
  const { t } = useTranslation();
  const { theme, original, change } = useThemeEditor();
  const { settings: terminal } = useSettings<TerminalSettings>(
    'terminal',
    DEFAULT_TERMINAL_SETTINGS,
  );
  const { settings: editorSettings, update: updateEditor } = useEditorSettings();
  const ed = theme.editor;
  const palette = editorPalette(theme, terminal.theme);
  const setEd = (patch: (e: ThemeEditor) => Partial<ThemeEditor>) =>
    change((th) => ({ ...th, editor: { ...th.editor, ...patch(th.editor) } }));
  const setToken = (k: SyntaxToken, patch: Partial<SyntaxStyle>) =>
    setEd((e) => ({ tokens: { ...e.tokens, [k]: { ...e.tokens[k], ...patch } } }));
  const setColor = (k: EditorColor, value: string | null) =>
    setEd((e) => ({ colors: { ...e.colors, [k]: value } }));
  const defaults = original?.editor ?? DEFAULT_EDITOR;
  const changedTokens = SYNTAX_TOKENS.some(
    (k) => JSON.stringify(ed.tokens[k]) !== JSON.stringify(defaults.tokens[k]),
  );
  // Contrast is measured against what is behind the code (the app's background if see-through).
  const behind = palette.background.length === 9 ? theme.colors.bg : opaqueHex(palette.background);
  const name = (k: SyntaxToken) => t(`appearance.editor.token.${k}`);
  const shownColors = EDITOR_COLORS.filter(
    (k) => k !== 'background' || ed.backdrop === 'solid' || ed.backdrop === 'tinted',
  );
  return (
    <>
      <Card title={t('appearance.editor.preview')}>
        <EditorPreview palette={palette} bracketColors={editorSettings.bracketPairColorization} />
      </Card>
      <Card
        title={t('appearance.editor.syntax')}
        id="appearance-editor-syntax"
        actions={
          changedTokens ? (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setEd(() => ({ tokens: structuredClone(defaults.tokens) }))}
            >
              <RotateCcw />
              {t('appearance.editor.resetSyntax')}
            </Button>
          ) : null
        }
      >
        <Row label={t('appearance.editor.base')} description={t('appearance.editor.baseHint')}>
          <Segmented<ThemeEditor['syntax']>
            ariaLabel={t('appearance.editor.base')}
            value={ed.syntax}
            onChange={(syntax) => setEd(() => ({ syntax }))}
            options={[
              { value: 'terminal', label: t('appearance.editor.baseTerminal') },
              { value: 'app', label: t('appearance.editor.baseApp') },
            ]}
          />
        </Row>
        {SYNTAX_TOKENS.map((k) => {
          const s = ed.tokens[k];
          const resolved = palette.tokens[k].color;
          return (
            <Row key={k} label={name(k)}>
              <OptionalColor
                label={name(k)}
                value={resolved}
                set={s.color !== null}
                onChange={(color) => setToken(k, { color })}
                onReset={() => setToken(k, { color: null })}
              >
                <ContrastBadge
                  fg={opaqueHex(resolved)}
                  bg={behind}
                  min={k === 'comment' || k === 'punctuation' ? 3 : 4.5}
                />
                <StyleToggle
                  label={t('appearance.editor.bold', { name: name(k) })}
                  pressed={s.bold}
                  onChange={(bold) => setToken(k, { bold })}
                >
                  <b>B</b>
                </StyleToggle>
                <StyleToggle
                  label={t('appearance.editor.italic', { name: name(k) })}
                  pressed={s.italic}
                  onChange={(italic) => setToken(k, { italic })}
                >
                  <i>I</i>
                </StyleToggle>
              </OptionalColor>
            </Row>
          );
        })}
      </Card>
      <Card title={t('appearance.editor.surface')} id="appearance-editor-surface">
        <Row
          label={t('appearance.editor.backdrop')}
          description={t('appearance.editor.backdropHint')}
        >
          <Segmented<ThemeEditor['backdrop']>
            ariaLabel={t('appearance.editor.backdrop')}
            value={ed.backdrop}
            onChange={(backdrop) => setEd(() => ({ backdrop }))}
            options={[
              { value: 'terminal', label: t('appearance.editor.likeTerminal') },
              { value: 'transparent', label: t('appearance.transparent') },
              { value: 'tinted', label: t('appearance.tinted') },
              { value: 'solid', label: t('appearance.solid') },
            ]}
          />
        </Row>
        {ed.backdrop === 'tinted' ? (
          <SliderRow
            label={t('appearance.opacity')}
            value={ed.opacity}
            min={0}
            max={1}
            format={percent}
            onChange={(opacity) => setEd(() => ({ opacity }))}
          />
        ) : null}
        {shownColors.map((k) => {
          const label = t(`appearance.editor.color.${k}`);
          const resolved =
            k === 'background'
              ? palette.background.length === 9
                ? theme.colors.bg
                : palette.background
              : palette[k];
          return (
            <Row
              key={k}
              label={label}
              description={
                k === 'selection' || k === 'lineHighlight' || k === 'findMatch'
                  ? t('appearance.editor.alphaHint')
                  : undefined
              }
            >
              <OptionalColor
                label={label}
                value={resolved}
                set={ed.colors[k] !== null}
                onChange={(hex) => setColor(k, hex)}
                onReset={() => setColor(k, null)}
              />
            </Row>
          );
        })}
      </Card>
      <Card title={t('appearance.editor.brackets')} id="appearance-editor-brackets">
        <Row
          label={t('settings.editor.bracketColors')}
          description={t('appearance.editor.bracketsHint')}
        >
          <Switch
            label={t('settings.editor.bracketColors')}
            checked={editorSettings.bracketPairColorization}
            onCheckedChange={(bracketPairColorization) => updateEditor({ bracketPairColorization })}
          />
        </Row>
        {editorSettings.bracketPairColorization ? (
          <Row label={t('appearance.editor.bracketColors')}>
            <span className="flex flex-wrap items-center justify-end gap-1.5">
              {ed.brackets ? (
                <Button size="sm" variant="ghost" onClick={() => setEd(() => ({ brackets: null }))}>
                  <RotateCcw />
                  {t('appearance.editor.resetBrackets')}
                </Button>
              ) : (
                <Button
                  size="sm"
                  onClick={() => setEd(() => ({ brackets: palette.brackets.map(opaqueHex) }))}
                >
                  <Palette />
                  {t('appearance.editor.ownBrackets')}
                </Button>
              )}
              {palette.brackets.map((color, i) => (
                <ColorInput
                  key={i}
                  swatchOnly
                  label={t('appearance.editor.bracketLevel', { n: i + 1 })}
                  value={color}
                  onChange={(hex) =>
                    setEd((e) => ({
                      brackets: (e.brackets ?? palette.brackets.map(opaqueHex)).map((c, j) =>
                        j === i ? hex : c,
                      ),
                    }))
                  }
                />
              ))}
            </span>
          </Row>
        ) : null}
      </Card>
      <EditorLookCard />
    </>
  );
}
