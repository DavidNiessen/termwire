// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Approval dialog for actions requested by AI agents over MCP, and the "open a terminal for
 * this host" hand-over. Requests queue up; closing the dialog denies the current one. Requests
 * to the editor (`features/editor/agentBridge.ts`) are answered while this is mounted.
 *
 * The dialog opens while the user may be typing in a terminal, so a keystroke meant for the
 * terminal must never approve: focus starts on Deny, and the Allow buttons only work after
 * the request has been on screen for a moment (again for each queued request).
 */
import { listen } from '@tauri-apps/api/event';
import { Bot, TriangleAlert } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/controls';
import { Dialog } from '@/components/ui/overlay';
import { useApp } from '@/stores/app';
import { commands, errorMessage, type AgentApprovalRequest, type AgentDecision } from '@/lib/ipc';

import { installAgentEditorBridge } from '../editor/agentBridge';
import { useSessions } from '../terminal/sessions';
import {
  APPROVAL_DONE_EVENT,
  APPROVAL_EVENT,
  OPEN_TERMINAL_EVENT,
  SHOW_SESSION_EVENT,
} from './events';

/** How long a request is on screen before it can be allowed. */
const ARM_DELAY_MS = 1000;

export function AgentApprovals() {
  const { t } = useTranslation();
  const sessions = useSessions();
  const [queue, setQueue] = useState<AgentApprovalRequest[]>([]);

  // The editor tools (list, read, open, propose, problems) are answered by the editor.
  useEffect(() => installAgentEditorBridge(), []);

  useEffect(() => {
    const unlisten: (() => void)[] = [];
    let cancelled = false;
    const keep = (u: () => void) => (cancelled ? u() : unlisten.push(u));
    void listen<AgentApprovalRequest>(APPROVAL_EVENT, (e) => {
      setQueue((q) => [...q, e.payload]);
    }).then(keep);
    void listen<string>(APPROVAL_DONE_EVENT, (e) => {
      setQueue((q) => q.filter((r) => r.id !== e.payload));
    }).then(keep);
    void listen<string>(OPEN_TERMINAL_EVENT, (e) => {
      commands
        .listHosts()
        .then((hosts) => {
          const h = hosts.find((x) => x.id === e.payload);
          if (h) sessions.connectHost(h);
        })
        .catch((err: unknown) => toast.error(errorMessage(err)));
    }).then(keep);
    void listen<string>(SHOW_SESSION_EVENT, (e) => {
      const s = useApp.getState();
      const tab = s.tabs.find((x) => x.kind === 'terminal' && x.sessionId === e.payload);
      if (!tab) return;
      const ws = tab.kind === 'terminal' && tab.workspace ? tab.workspace : null;
      s.activate(ws ?? tab.id);
      if (ws) s.updateTab(ws, { focused: tab.id });
    }).then(keep);
    return () => {
      cancelled = true;
      unlisten.forEach((u) => {
        u();
      });
    };
  }, [sessions]);

  const current = queue[0];
  const currentId = current?.id;
  const denyRef = useRef<HTMLButtonElement>(null);
  const [armedId, setArmedId] = useState<string | null>(null);
  useEffect(() => {
    if (!currentId) return;
    denyRef.current?.focus();
    const timer = window.setTimeout(() => setArmedId(currentId), ARM_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [currentId]);

  if (!current) return null;
  const armed = armedId === current.id;

  const answer = (decision: AgentDecision) => {
    setQueue((q) => q.filter((r) => r.id !== current.id));
    commands.agentRespond(current.id, decision).catch(() => {
      // Already answered or timed out; nothing to do.
    });
  };

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && answer('deny')}
      title={t('agents.approval.title')}
      // The client name is whatever the agent reports; it is shown as such, not as the title.
      description={t('agents.approval.description', { client: current.client })}
      footer={
        <>
          <Button ref={denyRef} variant="ghost" onClick={() => answer('deny')} autoFocus>
            {t('agents.approval.deny')}
          </Button>
          <Button disabled={!armed} onClick={() => answer('allowSession')}>
            {t('agents.approval.session')}
          </Button>
          <Button
            variant={current.destructive ? 'danger' : 'primary'}
            disabled={!armed}
            onClick={() => answer('allowOnce')}
          >
            {t('agents.approval.once')}
          </Button>
        </>
      }
    >
      <div className="grid gap-3" data-testid="agent-approval">
        <div className="flex items-center gap-3">
          <div className="bg-accent-soft text-accent-text flex size-9 shrink-0 items-center justify-center rounded-[var(--radius-control)]">
            <Bot className="size-[18px]" />
          </div>
          <div className="min-w-0">
            <div className="text-[13px] font-semibold">{current.title}</div>
            {current.host ? (
              <div className="text-muted truncate text-xs">
                {t('agents.approval.on', { host: current.host })}
              </div>
            ) : null}
          </div>
          {current.destructive ? (
            <Badge tone="warning" className="ml-auto gap-1">
              <TriangleAlert className="size-3" />
              {t('agents.approval.changes')}
            </Badge>
          ) : null}
        </div>
        {current.details ? (
          <pre className="bg-surface-2 border-border max-h-72 overflow-auto rounded-[var(--radius-control)] border p-3 font-mono text-xs break-all whitespace-pre-wrap select-text">
            {current.details}
          </pre>
        ) : null}
        <p className="text-subtle text-xs">{t('agents.approval.sessionHint')}</p>
        {queue.length > 1 ? (
          <p className="text-subtle text-xs">
            {t('agents.approval.more', { count: queue.length - 1 })}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}
