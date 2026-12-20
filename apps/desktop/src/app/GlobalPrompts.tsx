// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Prompts and notifications raised by background work that is not tied to a terminal tab:
 * host-key and authentication prompts for SFTP and port forwarding, questions from git and ssh
 * while git talks to a remote (withdrawn when git stops asking), and "file edited locally —
 * upload?" offers from the SFTP editor.
 */
import { listen } from '@tauri-apps/api/event';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { commands, errorMessage, type SessionEvent } from '@/lib/ipc';

import { AuthPromptDialog, HostKeyDialog, type PendingPrompt } from '../features/terminal/Prompts';

export function GlobalPrompts() {
  const { t } = useTranslation();
  const [queue, setQueue] = useState<PendingPrompt[]>([]);

  useEffect(() => {
    const unlisten: (() => void)[] = [];
    let cancelled = false;
    void listen<{ event: SessionEvent }>('prompt://request', (e) => {
      const ev = e.payload.event;
      if (ev.type === 'hostKey') setQueue((q) => [...q, { kind: 'hostKey', event: ev }]);
      else if (ev.type === 'auth') setQueue((q) => [...q, { kind: 'auth', event: ev }]);
    }).then((u) => (cancelled ? u() : unlisten.push(u)));
    void listen<{ promptId: string }>('prompt://withdraw', (e) => {
      const id = e.payload.promptId;
      setQueue((q) => q.filter((p) => p.event.promptId !== id));
    }).then((u) => (cancelled ? u() : unlisten.push(u)));
    void listen<{ editId: string; name: string }>('sftp://edited', (e) => {
      const { editId, name } = e.payload;
      toast(t('sftp.editedLocally', { name }), {
        duration: 60_000,
        action: {
          label: t('sftp.upload'),
          onClick: () => {
            commands
              .fsUploadEdit(editId, false)
              .then(() => toast.success(t('sftp.uploaded', { name })))
              .catch((err: unknown) => toast.error(errorMessage(err)));
          },
        },
      });
    }).then((u) => (cancelled ? u() : unlisten.push(u)));
    return () => {
      cancelled = true;
      unlisten.forEach((u) => {
        u();
      });
    };
  }, [t]);

  const current = queue[0];
  if (!current) return null;
  const { promptId } = current.event;
  /**
   * Answers the prompt shown and takes it (by its id: one withdrawn meanwhile may have gone
   * from the queue already) off the queue. An answer that comes too late says so.
   */
  const answer = (response: Parameters<typeof commands.promptRespond>[1]) => {
    setQueue((q) => q.filter((p) => p.event.promptId !== promptId));
    commands
      .promptRespond(promptId, response)
      .catch((err: unknown) => toast.error(errorMessage(err)));
  };

  if (current.kind === 'hostKey') {
    const respond = (accept: boolean, remember: boolean) => {
      answer({ type: 'hostKey', accept, remember });
    };
    return (
      <HostKeyDialog
        key={promptId}
        event={current.event}
        onAccept={(remember) => respond(true, remember)}
        onReject={() => respond(false, false)}
      />
    );
  }
  return (
    <AuthPromptDialog
      key={promptId}
      event={current.event}
      onSubmit={(answers) => {
        answer({ type: 'auth', answers });
      }}
      onCancel={() => {
        answer({ type: 'auth', answers: null });
      }}
    />
  );
}
