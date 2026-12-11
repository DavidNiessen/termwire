// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Asks, on connecting to a host whose shell integration setting is Ask, whether to load it.
 * Yes and No are kept on the host (a quick connection has none: they apply to this session);
 * closing the dialog keeps asking next time. "Show what runs" shows the line that is typed
 * into the shell and the script it then reads, for each shell.
 */
import { writeText } from '@tauri-apps/plugin-clipboard-manager';
import { Blocks, ChevronDown, Code2, Copy } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Segmented } from '@/components/ui/controls';
import { Dialog } from '@/components/ui/overlay';
import { cn } from '@/lib/cn';
import { commands, type IntegrationBootstrap } from '@/lib/ipc';

export type ScriptShell = 'bash' | 'zsh' | 'fish' | 'powershell';

/** The script the loader sends for `shell` (base64 lines), as text. */
export function decodeScript(lines: string[]): string {
  try {
    const bytes = Uint8Array.from(atob(lines.join('')), (c) => c.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  } catch {
    return '';
  }
}

/** A line typed into the shell, as shown: without its leading space and Enter. */
function shown(line: string): string {
  return line.replace(/^ /, '').replace(/\r$/, '');
}

function CodeBlock({ code, label }: { code: string; label: string }) {
  const { t } = useTranslation();
  return (
    <div className="relative">
      <pre
        aria-label={label}
        className="bg-surface-2 border-border max-h-56 overflow-auto rounded-[var(--radius-card)] border p-3 pr-10 font-mono text-[11.5px] leading-[1.45] break-all whitespace-pre-wrap"
      >
        {code}
      </pre>
      <button
        type="button"
        title={t('menu.copy')}
        aria-label={t('menu.copy')}
        onClick={() =>
          void writeText(code).then(() => toast.success(t('terminal.integrationPrompt.copied')))
        }
        className="text-muted hover:text-text hover:bg-text/[0.05] absolute top-2 right-2 grid size-7 place-items-center rounded-[var(--radius-tab)]"
      >
        <Copy className="size-3.5" />
      </button>
    </div>
  );
}

function WhatRuns({ sessionId, initial }: { sessionId: string | null; initial: ScriptShell }) {
  const { t } = useTranslation();
  const [boot, setBoot] = useState<IntegrationBootstrap | null>(null);
  const [failed, setFailed] = useState(false);
  const [shell, setShell] = useState<ScriptShell>(initial);
  useEffect(() => {
    if (!sessionId) return;
    let current = true;
    commands.termIntegrationBootstrap(sessionId).then(
      (b) => {
        if (current) setBoot(b);
      },
      () => {
        if (current) setFailed(true);
      },
    );
    return () => {
      current = false;
    };
  }, [sessionId]);
  if (failed || !sessionId) {
    return <p className="text-danger text-[12px]">{t('terminal.integrationPrompt.noScript')}</p>;
  }
  if (!boot) return <p className="text-subtle text-[12px]">…</p>;
  const line = shell === 'powershell' ? boot.powershellStart : boot.start;
  return (
    <div className="grid gap-3 text-[12.5px]" data-testid="integration-script">
      <Segmented
        ariaLabel={t('terminal.integrationPrompt.shell')}
        value={shell}
        onChange={setShell}
        options={[
          { value: 'bash', label: 'bash' },
          { value: 'zsh', label: 'zsh' },
          { value: 'fish', label: 'fish' },
          { value: 'powershell', label: 'PowerShell' },
        ]}
      />
      <div className="grid gap-1.5">
        <p className="text-muted">{t('terminal.integrationPrompt.typed')}</p>
        <CodeBlock code={shown(line)} label={t('terminal.integrationPrompt.typedLabel')} />
      </div>
      <div className="grid gap-1.5">
        <p className="text-muted">{t('terminal.integrationPrompt.script')}</p>
        <CodeBlock
          code={decodeScript(boot[shell])}
          label={t('terminal.integrationPrompt.scriptLabel')}
        />
      </div>
    </div>
  );
}

export function IntegrationPrompt({
  host,
  shell = 'bash',
  saved,
  sessionId,
  onEnable,
  onDecline,
  onClose,
}: {
  /** The host's name, as the tab shows it. */
  host: string;
  /** The shell whose script "Show what runs" shows first (PowerShell on Windows). */
  shell?: ScriptShell;
  /** The answer is remembered on a saved host. */
  saved: boolean;
  /** The session the integration would be loaded into (its scripts carry its nonce). */
  sessionId: string | null;
  onEnable: () => void;
  onDecline: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [details, setDetails] = useState(false);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      className={cn(details && 'sm:w-[min(94vw,720px)]')}
      title={t('terminal.integrationPrompt.title', { host })}
      description={
        saved ? t('terminal.integrationPrompt.remembered') : t('terminal.integrationPrompt.once')
      }
      footer={
        <>
          <Button variant="ghost" onClick={onDecline}>
            {saved ? t('terminal.integrationPrompt.never') : t('terminal.integrationPrompt.no')}
          </Button>
          <Button variant="primary" onClick={onEnable} autoFocus>
            {t('terminal.integrationPrompt.enable')}
          </Button>
        </>
      }
    >
      <div className="grid gap-3">
        <div className="flex gap-3 text-[13px]">
          <Blocks className="text-accent mt-0.5 size-5 flex-none" aria-hidden />
          <div className="text-muted grid gap-2">
            <p>{t('terminal.integrationPrompt.what')}</p>
            <p>{t('terminal.integrationPrompt.how')}</p>
          </div>
        </div>
        <button
          type="button"
          aria-expanded={details}
          onClick={() => setDetails((d) => !d)}
          className="text-accent hover:text-accent-hover flex items-center gap-1.5 self-start text-[12.5px] font-medium"
        >
          <Code2 className="size-4" aria-hidden />
          {t('terminal.integrationPrompt.show')}
          <ChevronDown
            className={cn('size-3.5 transition-transform', details && 'rotate-180')}
            aria-hidden
          />
        </button>
        {details ? <WhatRuns sessionId={sessionId} initial={shell} /> : null}
      </div>
    </Dialog>
  );
}
