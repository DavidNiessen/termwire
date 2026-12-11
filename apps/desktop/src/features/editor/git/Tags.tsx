// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The Tags group of the source control view: the repository's tags, the most recently made
 * first, with push, delete and delete on a remote; its header creates a tag or pushes them all.
 */
import { useQuery } from '@tanstack/react-query';
import { writeText } from '@tauri-apps/plugin-clipboard-manager';
import { CloudOff, CloudUpload, Copy, Plus, Tag, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { ContextMenu, type MenuItemDef } from '@/components/ui/overlay';
import { commands, type GitTag } from '@/lib/ipc';
import { queryClient } from '@/lib/queries';

import { Group, RowAction } from './ChangeTree';
import { relativeTime, shortHash } from './format';
import { useGitBusy } from './ops';
import { deleteRemoteTag, pushTags } from './remoteOps';
import { tagsKey, type Repo } from './status';
import { deleteTag, openCreateTag } from './tagOps';

/** How many tags show before Show More. */
const PAGE = 50;

/** The tags of `repo`, read again when its status changes (a tag made in a terminal). */
function useTags(repo: Repo) {
  const key = tagsKey(repo.key);
  const list = useQuery({
    queryKey: key,
    queryFn: () => commands.gitTags(repo.source, repo.status.root),
    staleTime: 5_000,
    retry: false,
  });
  const seen = useRef(repo.status);
  useEffect(() => {
    if (seen.current === repo.status) return;
    seen.current = repo.status;
    void queryClient.invalidateQueries({ queryKey: key });
    // The key follows the repository.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repo.status, repo.key]);
  return list;
}

function TagRow({ repo, tag, now }: { repo: Repo; tag: GitTag; now: number }) {
  const { t, i18n } = useTranslation();
  const busy = useGitBusy((s) => Boolean(s.busy[repo.key]));
  const commit = shortHash(tag.commit);
  const age = relativeTime(tag.time, now, i18n.language);
  const items: MenuItemDef[] = [
    {
      label: t('git.tags.pushMenu'),
      icon: <CloudUpload />,
      disabled: busy,
      onSelect: () => void pushTags(repo, tag.name),
    },
    {
      label: t('git.tags.copyName'),
      icon: <Copy />,
      onSelect: () =>
        void writeText(tag.name).then(() => toast.success(t('git.tags.copied', { tag: tag.name }))),
    },
    { separator: true },
    {
      label: t('git.tags.deleteMenu'),
      icon: <Trash2 />,
      danger: true,
      disabled: busy,
      onSelect: () => void deleteTag(repo, tag),
    },
    {
      label: t('git.tags.deleteRemoteMenu'),
      icon: <CloudOff />,
      danger: true,
      disabled: busy,
      onSelect: () => void deleteRemoteTag(repo, tag),
    },
  ];
  return (
    <ContextMenu items={items}>
      <div
        role="treeitem"
        aria-selected={false}
        aria-label={tag.name}
        data-git-tag={tag.name}
        title={`${tag.message ? `${tag.name} · ${tag.message}` : tag.name}\n${commit} · ${age}`}
        className="group hover:bg-text/[0.05] flex h-7 items-center gap-1.5 rounded-md pr-1 pl-6 text-[13px] pointer-coarse:h-11"
      >
        <Tag className="text-muted size-3.5 shrink-0" />
        <span className="text-text max-w-[60%] min-w-0 shrink-0 truncate font-semibold">
          {tag.name}
        </span>
        <span className="text-muted min-w-0 flex-1 truncate">{tag.message}</span>
        {/* As the view grows wider: the age, then the commit. */}
        <span className="text-subtle hidden shrink-0 pl-1 text-[11.5px] @[16rem]:inline">
          <span className="hidden @[24rem]:inline">{commit} · </span>
          {age}
        </span>
        <RowAction
          label={t('git.tags.deleteMenu')}
          action="delete-tag"
          icon={<Trash2 />}
          disabled={busy}
          onClick={() => void deleteTag(repo, tag)}
        />
        <RowAction
          label={t('git.tags.pushMenu')}
          action="push-tag"
          icon={<CloudUpload />}
          disabled={busy}
          onClick={() => void pushTags(repo, tag.name)}
        />
      </div>
    </ContextMenu>
  );
}

/** The Tags group of `repo`; with no tags, only its header (to create one). */
export function TagGroup({ repo }: { repo: Repo }) {
  const { t } = useTranslation();
  const busy = useGitBusy((s) => Boolean(s.busy[repo.key]));
  const list = useTags(repo);
  const [now] = useState(Date.now);
  const [shown, setShown] = useState(PAGE);
  const tags = list.data?.tags ?? [];
  if (!list.data) return null;
  return (
    <Group
      label={t('git.tags.group')}
      count={tags.length}
      defaultOpen={false}
      openKey={`${repo.key}\ntags`}
      actions={
        <>
          <RowAction
            label={t('git.tags.pushAllMenu')}
            action="push-tags"
            icon={<CloudUpload />}
            disabled={busy || tags.length === 0}
            onClick={() => void pushTags(repo, null)}
          />
          <RowAction
            label={t('git.tags.createMenu')}
            action="create-tag"
            icon={<Plus />}
            disabled={busy}
            onClick={() => openCreateTag(repo)}
          />
        </>
      }
    >
      {tags.length === 0 ? (
        <p className="text-subtle py-1 pl-6 text-[12px]">{t('git.tags.none')}</p>
      ) : null}
      {tags.slice(0, shown).map((tag) => (
        <TagRow key={tag.name} repo={repo} tag={tag} now={now} />
      ))}
      {tags.length > shown ? (
        <button
          type="button"
          onClick={() => setShown(shown + PAGE * 4)}
          className="text-accent-text hover:bg-text/[0.05] h-7 w-full rounded-md pl-6 text-left text-[12.5px] pointer-coarse:h-11"
        >
          {t('git.tags.showMore', { count: tags.length - shown })}
        </button>
      ) : null}
      {list.data.truncated ? (
        <p className="text-subtle py-1 pl-6 text-[12px]">
          {t('git.tags.truncated', { count: tags.length })}
        </p>
      ) : null}
    </Group>
  );
}
