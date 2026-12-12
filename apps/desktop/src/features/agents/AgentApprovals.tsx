// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Approval dialog for actions requested by AI agents over MCP and by `tw` in terminals (links
 * to open have their own look, see `LinkApproval.tsx`), and the "open a terminal for this
 * host" hand-over. Requests queue up; closing the dialog denies the current one. Requests
 * to the editor (`features/editor/agentBridge.ts`) are answered while this is mounted.
 *
 * The dialog opens while the user may be typing in a terminal, so a keystroke meant for the
 * terminal must never approve: focus starts on Deny, and the Allow buttons only work after
 * the request has been on screen for a moment (again for each queued request).
 */
import { useQueryClient } from '@tanstack/react-query';
import { listen } from '@tauri-apps/api/event';
import { Bot, SquareTerminal, TriangleAlert } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/controls';
import { Dialog } from '@/components/ui/overlay';
import { useApp } from '@/stores/app';
import {
  commands,
  errorMessage,
  newId,
  type AgentApprovalRequest,
  type AgentDecision,
  type AuditEntry,
  type RunTerminalRequest,
  type TypeAtPrompt,
} from '@/lib/ipc';

import { installAgentEditorBridge } from '../editor/agentBridge';
import { typeText } from '../terminal/registry';
import { protocolFor, useSessions } from '../terminal/sessions';
import {
  APPROVAL_DONE_EVENT,
  APPROVAL_EVENT,
  AUDIT_EVENT,
  CLOSE_TERMINAL_EVENT,
  OPEN_TERMINAL_EVENT,
  RUN_TERMINAL_EVENT,
  SHOW_SESSION_EVENT,
  TYPE_AT_PROMPT_EVENT,
} from './events';
import { LinkDialog } from './LinkApproval';
import { closeRunTerminal, openRunTerminal, runTerminalTab, terminalOf } from './runTerminal';

/** How long a request is on screen before it can be allowed. */
const ARM_DELAY_MS = 1000;

export function AgentApprovals() {
  const { t } = useTranslation();
  const sessions = useSessions();
  const qc = useQueryClient();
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
    // A link opened: maybe its host was allowed for good (the settings list it).
    void listen<AuditEntry | null>(AUDIT_EVENT, (e) => {
      if (e.payload?.tool === 'open_link') void qc.invalidateQueries({ queryKey: ['agentStatus'] });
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
    void listen<RunTerminalRequest>(RUN_TERMINAL_EVENT, (e) => {
      const req = e.payload;
      const fail = (message: string) =>
        void commands.agentRunTerminalFailed(req.requestId, message).catch(() => undefined);
      const open = (hosts: Awaited<ReturnType<typeof commands.listHosts>>) => {
        const tab = runTerminalTab(req, useApp.getState().tabs, (hostId) => {
          const h = hosts.find((x) => x.id === hostId);
          return h
            ? {
                id: newId(),
                kind: 'terminal',
                title: h.label || h.address,
                hostId: h.id,
                protocol: protocolFor(h),
                sessionId: null,
                status: 'connecting',
                unread: false,
              }
            : null;
        });
        if (tab) openRunTerminal(req, tab);
        else fail(req.anchor ? 'the terminal is no longer open' : 'the host was not found');
      };
      if (req.anchor || !req.hostId) open([]);
      else commands.listHosts().then(open, (err: unknown) => fail(errorMessage(err)));
    }).then(keep);
    void listen<TypeAtPrompt>(TYPE_AT_PROMPT_EVENT, (e) => {
      // As typed: the command edited at the prompt takes it.
      const tab = terminalOf(useApp.getState().tabs, e.payload.sessionId);
      if (tab) typeText([tab.id], e.payload.text, e.payload.run);
    }).then(keep);
    void listen<string>(CLOSE_TERMINAL_EVENT, (e) => {
      closeRunTerminal(e.payload);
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
  }, [sessions, qc]);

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
  const origin = current.origin;
  // `tw` names the terminal it was typed in: its tab, as the user sees it.
  const originTab = origin ? terminalOf(useApp.getState().tabs, origin.sessionId) : null;
  const originName = (originTab?.title.trim() ? originTab.title : origin?.terminal) ?? '';

  const answer = (decision: AgentDecision) => {
    setQueue((q) => q.filter((r) => r.id !== current.id));
    commands.agentRespond(current.id, decision).catch(() => {
      // Already answered or timed out; nothing to do.
    });
  };

  if (current.link) {
    return (
      <LinkDialog
        key={current.id}
        request={{ ...current, link: current.link }}
        terminal={originName}
        armed={armed}
        cancelRef={denyRef}
        answer={answer}
        more={queue.length - 1}
      />
    );
  }

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && answer('deny')}
      title={t(origin ? 'agents.approval.twTitle' : 'agents.approval.title')}
      // The client name is whatever the agent reports; it is shown as such, not as the title.
      description={
        origin
          ? origin.host
            ? t('agents.approval.twDescriptionHost', { terminal: originName, host: origin.host })
            : t('agents.approval.twDescription', { terminal: originName })
          : t('agents.approval.description', { client: current.client })
      }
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
            {origin ? (
              <SquareTerminal className="size-[18px]" aria-hidden />
            ) : (
              <Bot className="size-[18px]" aria-hidden />
            )}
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
        <p className="text-subtle text-xs">
          {t(origin ? 'agents.approval.twSessionHint' : 'agents.approval.sessionHint')}
        </p>
        {queue.length > 1 ? (
          <p className="text-subtle text-xs">
            {t('agents.approval.more', { count: queue.length - 1 })}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}
