// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The notice a terminal shows when a program in it starts listening on a port: forward it and
 * open it in one click (a local terminal's port is only opened), or dismiss it. It sits in the
 * corner of the pinned jobs and never takes the keyboard; a click on it gives the keyboard back
 * to the terminal.
 */
import { EthernetPort, ExternalLink, X } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { useApp, type TerminalTab } from '@/stores/app';

import { terminalRegistry } from '../terminal/registry';
import { forwardAndOpen, portsReach } from './actions';
import { terminalPorts, usePorts } from './store';

export function PortNotice({ tab, port }: { tab: TerminalTab; port: number }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const target = usePorts((s) =>
    terminalPorts(s.terminals, tab.id, tab.sessionId)?.ports.find((p) => p.port === port),
  );
  const reach = portsReach(tab);
  const showSidePanel = useApp((s) => s.showSidePanel);
  if (!target || !reach) return null;
  const answer = () => {
    usePorts.getState().answer(tab.id, port);
    terminalRegistry.get(tab.id)?.focus();
  };
  const connected = tab.status === 'connected' && tab.sessionId !== null;
  const label = t('ports.listening', { port });
  return (
    <div
      data-testid="port-notice"
      data-port={port}
      role="status"
      className="vp-job glass-pop border shadow-sm"
    >
      <div className="flex min-h-[30px] items-center gap-1.5 py-0.5 pr-1 pl-2.5 text-[12px] pointer-coarse:min-h-11">
        <EthernetPort className="text-success size-3.5 flex-none" aria-hidden />
        <button
          type="button"
          title={t('ports.show')}
          onClick={() => {
            showSidePanel('ports');
          }}
          className="text-text hover:text-accent-text min-w-0 flex-1 truncate text-left"
        >
          {label}
        </button>
        <Button
          size="sm"
          variant="primary"
          data-testid="port-notice-open"
          disabled={busy || (reach.kind === 'remote' && !connected)}
          className="h-6 flex-none px-2.5 text-[12px] pointer-coarse:h-9"
          onClick={() => {
            setBusy(true);
            void forwardAndOpen(reach, target).finally(() => {
              setBusy(false);
              answer();
            });
          }}
        >
          <ExternalLink className="size-3" aria-hidden />
          {reach.kind === 'local' ? t('ports.open') : t('ports.forwardAndOpen')}
        </Button>
        <button
          type="button"
          data-testid="port-notice-dismiss"
          title={t('terminal.dismiss')}
          aria-label={t('ports.dismiss', { port })}
          onClick={answer}
          className="text-muted hover:bg-text/[0.05] hover:text-text flex size-6 flex-none items-center justify-center rounded-[6px] pointer-coarse:size-9"
        >
          <X className="size-3.5" />
        </button>
      </div>
    </div>
  );
}
