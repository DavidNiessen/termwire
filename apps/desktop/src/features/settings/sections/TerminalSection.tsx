// SPDX-License-Identifier: GPL-3.0-or-later
/** Settings → Terminal: input, command blocks, highlighting, triggers and behaviour. */
import { Plus, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Segmented, Select, Switch } from '@/components/ui/controls';
import { Input, NumberInput } from '@/components/ui/input';
import { Card, Row } from '@/components/ui/misc';
import { cn } from '@/lib/cn';
import { usePlatform } from '@/lib/platform';
import { useSettings, useSnippets } from '@/lib/queries';
import { isValidPattern } from '@/features/terminal/highlight';
import { ProfilesSettings } from '@/features/terminal/ProfilesSettings';
import { keyPlatform } from '@/features/terminal/keyReplay';
import { OPTION_KEYS, type OptionKey } from '@/features/terminal/optionKey';
import { normalizeChips } from '@/features/terminal/promptContext';
import { PromptSettings } from '@/features/terminal/PromptSettings';
import type { TriggerAction, TriggerRule } from '@/features/terminal/triggers';
import {
  DEFAULT_TERMINAL_SETTINGS,
  type HighlightRule,
  type TerminalSettings,
} from '@/features/terminal/settings';
import { AppearanceLink } from '@/features/appearance/settings/AppearanceLink';

const OPTION_KEY_LABELS = {
  auto: 'settings.optionKeyAuto',
  characters: 'settings.optionKeyCharacters',
  meta: 'settings.optionKeyMeta',
  left: 'settings.optionKeyLeft',
  right: 'settings.optionKeyRight',
} as const satisfies Record<OptionKey, string>;

export function TerminalSection() {
  const { t } = useTranslation();
  const platform = usePlatform();
  const { settings, update } = useSettings<TerminalSettings>('terminal', DEFAULT_TERMINAL_SETTINGS);
  const toggle = (key: keyof TerminalSettings, label: string, description?: string) => (
    <Row label={label} description={description}>
      <Switch
        label={label}
        checked={Boolean(settings[key])}
        onCheckedChange={(v) => update({ [key]: v })}
      />
    </Row>
  );
  return (
    <>
      <Card title={t('settings.terminalLook')}>
        <AppearanceLink tab="terminal" />
      </Card>
      <PromptSettings
        prompt={settings.prompt}
        chips={normalizeChips(settings.promptChips)}
        theme={settings.theme}
        onPrompt={(prompt) => update({ prompt })}
        onChips={(promptChips) => update({ promptChips })}
      />
      {platform.localTerminal ? <ProfilesSettings /> : null}
      <Card title={t('settings.suggestions')}>
        {toggle('autocomplete', t('settings.autocomplete'), t('settings.autocompleteHint'))}
        <Row label={t('settings.suggestMode')} description={t('settings.suggestModeHint')}>
          <Segmented
            ariaLabel={t('settings.suggestMode')}
            value={settings.suggestMode}
            onChange={(v) => update({ suggestMode: v })}
            options={[
              { value: 'auto', label: t('settings.suggestAuto') },
              { value: 'tab', label: t('settings.suggestTab') },
            ]}
          />
        </Row>
        {toggle('ghostText', t('settings.ghostText'), t('settings.ghostTextHint'))}
        {toggle(
          'historyOnArrowUp',
          t('settings.historyOnArrowUp'),
          t('settings.historyOnArrowUpHint'),
        )}
        {toggle(
          'syntaxHighlight',
          t('settings.syntaxHighlight'),
          t('settings.syntaxHighlightHint'),
        )}
        {toggle('aiHashPrompt', t('settings.aiHashPrompt'), t('settings.aiHashPromptHint'))}
      </Card>
      <Card title={t('settings.commandBlocks')}>
        {toggle(
          'shellIntegration',
          t('settings.shellIntegration'),
          t('settings.shellIntegrationHint'),
        )}
        {toggle('commandBlocks', t('settings.commandBlocks'), t('settings.commandBlocksHint'))}
        {toggle('blockRendering', t('settings.blockRendering'), t('settings.blockRenderingHint'))}
        <Row label={t('settings.inputPosition')} description={t('settings.inputPositionHint')}>
          <Segmented
            ariaLabel={t('settings.inputPosition')}
            value={settings.inputPosition}
            onChange={(v) => update({ inputPosition: v })}
            options={[
              { value: 'bottom', label: t('settings.inputPositionBottom') },
              { value: 'top', label: t('settings.inputPositionTop') },
              { value: 'classic', label: t('settings.inputPositionClassic') },
            ]}
          />
        </Row>
        {toggle('blockStatus', t('settings.blockStatus'), t('settings.blockStatusHint'))}
        {toggle('endedJobOutput', t('settings.endedJobOutput'), t('settings.endedJobOutputHint'))}
        {toggle('contextBar', t('settings.contextBar'), t('settings.contextBarHint'))}
        {toggle('hostVitals', t('settings.hostVitals'), t('settings.hostVitalsHint'))}
      </Card>
      <Card title={t('settings.ports')}>
        {toggle('detectPorts', t('settings.detectPorts'), t('settings.detectPortsHint'))}
        {settings.detectPorts ? (
          <>
            {toggle('notifyPorts', t('settings.notifyPorts'), t('settings.notifyPortsHint'))}
            {toggle('hostPorts', t('settings.hostPorts'), t('settings.hostPortsHint'))}
          </>
        ) : null}
      </Card>
      <Card title={t('settings.highlightRules')}>
        {toggle('highlightKeywords', t('settings.highlightKeywords'))}
        <HighlightRules
          rules={settings.highlightRules}
          onChange={(highlightRules) => update({ highlightRules })}
        />
      </Card>
      <Card title={t('settings.triggers')}>
        <TriggerRules rules={settings.triggers} onChange={(triggers) => update({ triggers })} />
      </Card>
      <Card title={t('settings.behaviour')}>
        {toggle('autoReconnect', t('settings.autoReconnect'))}
        {toggle(
          'tmuxIntegration',
          t('settings.tmuxIntegration'),
          t('settings.tmuxIntegrationHint'),
        )}
        {toggle('copyOnSelect', t('settings.copyOnSelect'))}
        {toggle('rightClickPaste', t('settings.rightClickPaste'))}
        {toggle('pasteGuard', t('settings.pasteGuard'), t('settings.pasteGuardHint'))}
        {toggle(
          'passwordAutofill',
          t('settings.passwordAutofill'),
          t('settings.passwordAutofillHint'),
        )}
        {/* Only where Option is a key of its own to the terminal: a Mac (or an iPad that says so). */}
        {keyPlatform().mac ? (
          <Row label={t('settings.optionKey')} description={t('settings.optionKeyHint')}>
            <Select
              aria-label={t('settings.optionKey')}
              className="w-40"
              value={settings.optionKey}
              onChange={(e) => update({ optionKey: e.target.value as OptionKey })}
            >
              {OPTION_KEYS.map((k) => (
                <option key={k} value={k}>
                  {t(OPTION_KEY_LABELS[k])}
                </option>
              ))}
            </Select>
          </Row>
        ) : null}
        {platform.kind === 'macos' || platform.kind === 'ios'
          ? null
          : toggle('editorShortcuts', t('settings.editorKeys'), t('settings.editorKeysHint'))}
        {toggle('screenReader', t('settings.screenReader'), t('settings.screenReaderHint'))}
        {toggle('inlineImages', t('settings.inlineImages'), t('settings.inlineImagesHint'))}
        {toggle('importHistory', t('settings.importHistory'), t('settings.execChannelsHint'))}
        {toggle('detectOs', t('settings.detectOs'), t('settings.execChannelsHint'))}
        <Row label={t('settings.osc52')} description={t('settings.osc52Hint')}>
          <Select
            aria-label={t('settings.osc52')}
            className="w-32"
            value={settings.osc52}
            onChange={(e) => update({ osc52: e.target.value as TerminalSettings['osc52'] })}
          >
            <option value="ask">{t('settings.ask')}</option>
            <option value="allow">{t('settings.allow')}</option>
            <option value="deny">{t('settings.deny')}</option>
          </Select>
        </Row>
        <Row label={t('settings.termType')}>
          <Select
            aria-label={t('settings.termType')}
            className="w-40"
            value={settings.termType}
            onChange={(e) => update({ termType: e.target.value })}
          >
            <option value="xterm-256color">xterm-256color</option>
            <option value="xterm">xterm</option>
            <option value="linux">linux</option>
            <option value="vt100">vt100</option>
          </Select>
        </Row>
        <Row label={t('settings.scrollback')}>
          <NumberInput
            aria-label={t('settings.scrollback')}
            className="w-28"
            min={100}
            max={200_000}
            value={settings.scrollback}
            onValue={(scrollback) => update({ scrollback })}
          />
        </Row>
      </Card>
    </>
  );
}

/** Editor for triggers: rules that act on matching lines of output. */
function TriggerRules({
  rules,
  onChange,
}: {
  rules: TriggerRule[];
  onChange: (rules: TriggerRule[]) => void;
}) {
  const { t } = useTranslation();
  const snippets = useSnippets().data ?? [];
  const set = (i: number, patch: Partial<TriggerRule>) =>
    onChange(rules.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <div className="grid gap-3 py-2">
      <p className="text-subtle text-[12px]">{t('settings.triggersHint')}</p>
      {rules.map((r, i) => {
        const valid = isValidPattern(r.pattern);
        return (
          <div
            key={i}
            data-testid="trigger-rule"
            className="border-border/60 grid gap-2 rounded-[var(--radius-control)] border p-2"
          >
            <div className="flex flex-wrap items-center gap-2">
              <Input
                aria-label={t('settings.rulePattern')}
                placeholder={t('settings.rulePattern')}
                className={cn('min-w-0 flex-1 font-mono', !valid && r.pattern && 'border-danger')}
                spellCheck={false}
                defaultValue={r.pattern}
                title={!valid && r.pattern ? t('settings.invalidPattern') : undefined}
                onBlur={(e) => {
                  if (e.target.value !== r.pattern) set(i, { pattern: e.target.value });
                }}
              />
              <Switch
                label={t('settings.ruleCase')}
                checked={r.caseSensitive}
                onCheckedChange={(v) => set(i, { caseSensitive: v })}
              />
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={t('settings.removeTrigger')}
                onClick={() => onChange(rules.filter((_, j) => j !== i))}
              >
                <X className="size-4" />
              </Button>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Select
                aria-label={t('settings.triggerAction')}
                className="w-44"
                value={r.action}
                onChange={(e) => set(i, { action: e.target.value as TriggerAction })}
              >
                <option value="notify">{t('settings.triggerNotify')}</option>
                <option value="bell">{t('settings.triggerBell')}</option>
                <option value="snippet">{t('settings.triggerSnippet')}</option>
              </Select>
              {r.action === 'snippet' ? (
                <Select
                  aria-label={t('settings.triggerChooseSnippet')}
                  className="w-48"
                  value={r.snippetId ?? ''}
                  onChange={(e) => set(i, { snippetId: e.target.value || null })}
                >
                  <option value="">—</option>
                  {snippets.map((sn) => (
                    <option key={sn.id} value={sn.id}>
                      {sn.label}
                    </option>
                  ))}
                </Select>
              ) : null}
              <Input
                aria-label={t('settings.triggerHosts')}
                placeholder={t('settings.triggerHosts')}
                className="min-w-0 flex-1"
                defaultValue={r.hosts ?? ''}
                onBlur={(e) => {
                  if (e.target.value !== (r.hosts ?? '')) set(i, { hosts: e.target.value });
                }}
              />
            </div>
          </div>
        );
      })}
      <Button
        variant="ghost"
        className="justify-self-start"
        onClick={() =>
          onChange([...rules, { pattern: '', caseSensitive: false, action: 'notify', hosts: '' }])
        }
      >
        <Plus className="size-4" />
        {t('settings.addTrigger')}
      </Button>
    </div>
  );
}

/** Editor for the user's own output highlighting rules. */
function HighlightRules({
  rules,
  onChange,
}: {
  rules: HighlightRule[];
  onChange: (rules: HighlightRule[]) => void;
}) {
  const { t } = useTranslation();
  const set = (i: number, patch: Partial<HighlightRule>) =>
    onChange(rules.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <div className="grid gap-2 py-2">
      <p className="text-subtle text-[12px]">{t('settings.highlightRulesHint')}</p>
      {rules.map((r, i) => {
        const valid = isValidPattern(r.pattern);
        return (
          <div key={i} className="flex flex-wrap items-center gap-2">
            <Input
              aria-label={t('settings.rulePattern')}
              placeholder={t('settings.rulePattern')}
              className={cn('min-w-0 flex-1 font-mono', !valid && r.pattern && 'border-danger')}
              spellCheck={false}
              defaultValue={r.pattern}
              title={!valid && r.pattern ? t('settings.invalidPattern') : undefined}
              onBlur={(e) => {
                if (e.target.value !== r.pattern) set(i, { pattern: e.target.value });
              }}
            />
            <input
              type="color"
              aria-label={t('settings.ruleColor')}
              value={r.color}
              onChange={(e) => set(i, { color: e.target.value })}
              className="border-border-input h-8 w-9 cursor-pointer rounded-[var(--radius-control)] border bg-transparent p-1 pointer-coarse:h-11"
            />
            <Switch
              label={t('settings.ruleCase')}
              checked={r.caseSensitive}
              onCheckedChange={(v) => set(i, { caseSensitive: v })}
            />
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={t('settings.removeRule')}
              onClick={() => onChange(rules.filter((_, j) => j !== i))}
            >
              <X className="size-4" />
            </Button>
          </div>
        );
      })}
      <Button
        variant="ghost"
        className="justify-self-start"
        onClick={() =>
          onChange([...rules, { pattern: '', color: '#f4c15c', caseSensitive: false }])
        }
      >
        <Plus className="size-4" />
        {t('settings.addRule')}
      </Button>
    </div>
  );
}
