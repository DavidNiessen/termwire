// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The Create Tag dialog: the tag's name (checked as it is typed) and an optional message, which
 * makes it an annotated tag.
 */
import { useQuery } from '@tanstack/react-query';
import { Tag } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Field, Input, Textarea } from '@/components/ui/input';
import { Dialog } from '@/components/ui/overlay';
import { commands, type FsSource } from '@/lib/ipc';

import { repoFor, tagsKey, useGit, type Repo } from './status';
import { createTag, tagNameProblem, useTagDialog, type TagTarget } from './tagOps';

function TagDialog({
  repo,
  source,
  root,
  target,
  onClose,
}: {
  repo: Repo;
  source: FsSource;
  root: string;
  target: TagTarget;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const tags = useQuery({
    queryKey: tagsKey(repo.key),
    queryFn: () => commands.gitTags(source, root),
    staleTime: 5_000,
    retry: false,
  });
  const problem = tagNameProblem(name.trim(), tags.data?.tags ?? []);
  const shown = name.trim() && problem ? t(`git.tags.${problem}`) : undefined;
  const submit = async () => {
    if (problem || busy) return;
    setBusy(true);
    const done = await createTag(source, root, name.trim(), target, message);
    setBusy(false);
    if (done) onClose();
  };
  return (
    <Dialog
      open
      onOpenChange={(o) => (o ? undefined : onClose())}
      title={t('git.tags.createTitle')}
      description={t('git.tags.createAt', { at: target.label })}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button
            variant="primary"
            disabled={Boolean(problem)}
            loading={busy}
            onClick={() => void submit()}
          >
            <Tag className="size-3.5" />
            {t('git.tags.create')}
          </Button>
        </>
      }
    >
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <Field label={t('git.tags.name')} error={shown}>
          {(id) => (
            <Input
              id={id}
              autoFocus
              value={name}
              placeholder="v1.0.0"
              aria-invalid={Boolean(shown)}
              onChange={(e) => setName(e.target.value)}
            />
          )}
        </Field>
        <Field label={t('git.tags.message')} hint={t('git.tags.messageHint')}>
          {(id) => (
            <Textarea
              id={id}
              value={message}
              rows={3}
              onChange={(e) => setMessage(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                  e.preventDefault();
                  void submit();
                }
              }}
            />
          )}
        </Field>
      </form>
    </Dialog>
  );
}

/** Mount once near the root: the Create Tag dialog while one is open. */
export function TagHost() {
  const open = useTagDialog((s) => s.open);
  const repo = useGit((s) => (open ? repoFor(open.source, open.root, s.repos) : null));
  if (!open || !repo) return null;
  return (
    <TagDialog
      repo={repo}
      source={open.source}
      root={open.root}
      target={open.target}
      onClose={() => useTagDialog.setState({ open: null })}
    />
  );
}
