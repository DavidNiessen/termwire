// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Accept or reject a change an AI agent proposed (`propose_edit`): shown above the comparison
 * of the document (left) and the proposal (right). Accepting changes the document as one step
 * to undo and leaves it unsaved, unless "Accept and save" is picked.
 */
import { Bot, Check, Save, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';

import { settleProposal, useProposals } from './agentBridge';

export function AgentProposalBar({ diffId }: { diffId: string }) {
  const { t } = useTranslation();
  const proposal = useProposals((s) => s.byDiff[diffId]);
  if (!proposal) return null;
  return (
    <div
      role="region"
      aria-label={t('agents.editor.proposal')}
      data-testid="agent-proposal"
      className="bg-accent-soft flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--border)] px-3 py-1.5 text-[12.5px]"
    >
      <Bot className="text-accent-text size-4 shrink-0" aria-hidden />
      <div className="min-w-0 flex-1">
        {/* The name is whatever the agent reports; it is shown as such. */}
        <span className="font-semibold" title={t('agents.editor.selfReported')}>
          {t('agents.editor.proposedBy', { client: proposal.client })}
        </span>
        {proposal.description ? (
          <span className="text-muted break-words"> · {proposal.description}</span>
        ) : null}
        <div className="text-subtle text-[11.5px]">{t('agents.editor.hint')}</div>
      </div>
      <Button size="sm" variant="ghost" onClick={() => void settleProposal(diffId, 'reject')}>
        <X className="size-3.5" />
        {t('agents.editor.reject')}
      </Button>
      <Button
        size="sm"
        variant="secondary"
        onClick={() => void settleProposal(diffId, 'acceptSave')}
      >
        <Save className="size-3.5" />
        {t('agents.editor.acceptSave')}
      </Button>
      <Button size="sm" variant="primary" onClick={() => void settleProposal(diffId, 'accept')}>
        <Check className="size-3.5" />
        {t('agents.editor.accept')}
      </Button>
    </div>
  );
}
