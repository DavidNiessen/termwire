// SPDX-License-Identifier: GPL-3.0-or-later
/** Settings → Terminal → Profiles: the shells new tabs can start (desktop only). */
import {
  ArrowDown,
  ArrowUp,
  Eye,
  EyeOff,
  MoreHorizontal,
  Pencil,
  Plus,
  RefreshCw,
  Star,
  Trash2,
} from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Badge, Select, Tooltip, radioKeys } from '@/components/ui/controls';
import { Field, Input, Textarea } from '@/components/ui/input';
import { Card, Row } from '@/components/ui/misc';
import { Dialog, DropdownMenu, type MenuItemDef } from '@/components/ui/overlay';
import { cn } from '@/lib/cn';
import { errorMessage, newId, type ProfileKind, type TerminalProfile } from '@/lib/ipc';
import { formatShortcut, usePlatform } from '@/lib/platform';

import { ProfileIcon, profileShortcut } from './ProfileMenu';
import { TERMINAL_THEMES } from './themes';
import {
  PROFILE_KINDS,
  blankProfile,
  defaultProfile,
  detectProfiles,
  joinArgs,
  moveProfile,
  removeProfile,
  setDefault,
  splitArgs,
  toggleHidden,
  updateProfiles,
  useProfiles,
  visibleProfiles,
  type ProfilesDoc,
} from './profiles';

/** `NAME=value` lines ↔ environment variables. */
function envText(p: TerminalProfile): string {
  return p.env.map((e) => `${e.name}=${e.value}`).join('\n');
}

function parseEnv(text: string): TerminalProfile['env'] {
  return text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'))
    .map((l) => {
      const i = l.indexOf('=');
      return i < 0 ? { name: l, value: '' } : { name: l.slice(0, i).trim(), value: l.slice(i + 1) };
    })
    .filter((e) => e.name);
}

function ProfileDialog({
  profile,
  isNew,
  onClose,
}: {
  profile: TerminalProfile;
  isNew: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(profile.name);
  const [kind, setKind] = useState<ProfileKind>(profile.kind);
  const [program, setProgram] = useState(profile.program);
  const [args, setArgs] = useState(joinArgs(profile.args));
  const [cwd, setCwd] = useState(profile.cwd ?? '');
  const [env, setEnv] = useState(envText(profile));
  const [theme, setTheme] = useState(profile.theme ?? '');
  const [tried, setTried] = useState(false);
  const missing = !program.trim();
  const save = () => {
    setTried(true);
    if (missing) return;
    const next: TerminalProfile = {
      ...profile,
      name: name.trim() || program.trim(),
      kind,
      program: program.trim(),
      args: splitArgs(args),
      cwd: cwd.trim() || null,
      env: parseEnv(env),
      theme: theme || null,
    };
    void updateProfiles((doc) => ({
      ...doc,
      profiles: isNew
        ? [...doc.profiles, next]
        : doc.profiles.map((p) => (p.id === next.id ? next : p)),
      defaultProfile: doc.defaultProfile ?? next.id,
    }))
      .then(onClose)
      .catch((e: unknown) => toast.error(errorMessage(e)));
  };
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={isNew ? t('profiles.addTitle') : t('profiles.editTitle')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" onClick={save}>
            {t('common.save')}
          </Button>
        </>
      }
    >
      <form
        className="grid gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <div className="grid grid-cols-[1fr_auto] gap-3">
          <Field label={t('profiles.name')}>
            {(id) => (
              <Input
                id={id}
                autoFocus
                value={name}
                placeholder={t('profiles.untitled')}
                onChange={(e) => setName(e.target.value)}
              />
            )}
          </Field>
          <Field label={t('profiles.icon')}>
            {(id) => (
              <Select
                id={id}
                className="w-48"
                value={kind}
                onChange={(e) => setKind(e.target.value as ProfileKind)}
              >
                {PROFILE_KINDS.map((k) => (
                  <option key={k} value={k}>
                    {t(`profiles.kinds.${k}`)}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </div>
        <Field
          label={t('profiles.program')}
          hint={t('profiles.programHint')}
          error={tried && missing ? t('profiles.programRequired') : undefined}
        >
          {(id) => (
            <Input
              id={id}
              className="font-mono"
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              value={program}
              onChange={(e) => setProgram(e.target.value)}
            />
          )}
        </Field>
        <Field label={t('profiles.args')} hint={t('profiles.argsHint')}>
          {(id) => (
            <Input
              id={id}
              className="font-mono"
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              value={args}
              onChange={(e) => setArgs(e.target.value)}
            />
          )}
        </Field>
        <Field label={t('profiles.cwd')} hint={t('profiles.cwdHint')}>
          {(id) => (
            <Input
              id={id}
              className="font-mono"
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              value={cwd}
              onChange={(e) => setCwd(e.target.value)}
            />
          )}
        </Field>
        <Field label={t('profiles.env')} hint={t('profiles.envHint')}>
          {(id) => (
            <Textarea
              id={id}
              rows={3}
              className="font-mono"
              spellCheck={false}
              value={env}
              onChange={(e) => setEnv(e.target.value)}
            />
          )}
        </Field>
        <Field label={t('profiles.theme')}>
          {(id) => (
            <Select id={id} value={theme} onChange={(e) => setTheme(e.target.value)}>
              <option value="">{t('profiles.themeDefault')}</option>
              {TERMINAL_THEMES.map((th) => (
                <option key={th.id} value={th.id}>
                  {th.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}

/**
 * A profile in the list: its star (the default profile's is filled; a hidden profile has none,
 * as it cannot be the default), its name and command, and its actions. Where the list is narrow
 * (a phone, a small window) the actions other than the star are in a menu.
 */
function ProfileRow({
  profile: p,
  place,
  isDefault,
  first,
  last,
  keys,
  change,
  onEdit,
}: {
  profile: TerminalProfile;
  /** Its place among the visible profiles (from 1), 0 when hidden. */
  place: number;
  isDefault: boolean;
  first: boolean;
  last: boolean;
  keys: ReturnType<typeof radioKeys<string>>;
  change: (fn: (d: ProfilesDoc) => ProfilesDoc) => void;
  onEdit: () => void;
}) {
  const { t } = useTranslation();
  const platform = usePlatform();
  const shortcut = place > 0 ? profileShortcut(place) : undefined;
  const name = { name: p.name };
  const hideLabel = t(p.hidden ? 'profiles.show' : 'profiles.hide', name);
  const menu: MenuItemDef[] = [
    {
      label: t('common.moveUp'),
      icon: <ArrowUp />,
      disabled: first,
      onSelect: () => change((d) => moveProfile(d, p.id, -1)),
    },
    {
      label: t('common.moveDown'),
      icon: <ArrowDown />,
      disabled: last,
      onSelect: () => change((d) => moveProfile(d, p.id, 1)),
    },
    { separator: true },
    {
      label: t(p.hidden ? 'profiles.showShort' : 'profiles.hideShort'),
      icon: p.hidden ? <Eye /> : <EyeOff />,
      onSelect: () => change((d) => toggleHidden(d, p.id)),
    },
    { label: t('common.edit'), icon: <Pencil />, onSelect: onEdit },
    ...(p.detected
      ? []
      : ([
          { separator: true },
          {
            label: t('common.remove'),
            icon: <Trash2 />,
            danger: true,
            onSelect: () => change((d) => removeProfile(d, p.id)),
          },
        ] satisfies MenuItemDef[])),
  ];
  return (
    <li
      className={cn('flex min-w-0 items-center gap-3 py-2 pr-2 pl-3', p.hidden && 'opacity-55')}
      data-profile={p.id}
    >
      <ProfileIcon kind={p.kind} className="text-muted" />
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-1.5 text-[13px] font-medium">
          <span className="truncate">{p.name}</span>
          {p.hidden ? <Badge>{t('profiles.hiddenBadge')}</Badge> : null}
          {p.detected ? null : <Badge tone="info">{t('profiles.customBadge')}</Badge>}
        </div>
        <div className="text-subtle truncate font-mono text-[11.5px]" title={p.program}>
          {[p.program, joinArgs(p.args)].filter(Boolean).join(' ')}
        </div>
      </div>
      {shortcut ? (
        <span className="text-subtle hidden text-[11px] whitespace-nowrap @xl:inline">
          {formatShortcut(platform, shortcut)}
        </span>
      ) : null}
      <div className="flex shrink-0 items-center">
        {p.hidden ? (
          <span aria-hidden className="size-7 shrink-0 pointer-coarse:size-11" />
        ) : (
          <Tooltip content={isDefault ? t('profiles.isDefault') : t('profiles.makeDefault')}>
            <Button
              size="icon-sm"
              variant="ghost"
              role="radio"
              aria-checked={isDefault}
              aria-label={t('profiles.defaultRadio', name)}
              tabIndex={keys.tabIndex(p.id)}
              onKeyDown={keys.onKeyDown}
              onClick={() => change((d) => setDefault(d, p.id))}
              className={cn('pointer-coarse:size-11', isDefault && 'text-accent hover:text-accent')}
            >
              <Star className={cn('size-4', isDefault && 'fill-current')} />
            </Button>
          </Tooltip>
        )}
        <div className="hidden items-center @lg:flex">
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={t('profiles.moveUp', name)}
            disabled={first}
            onClick={() => change((d) => moveProfile(d, p.id, -1))}
          >
            <ArrowUp className="size-4" />
          </Button>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={t('profiles.moveDown', name)}
            disabled={last}
            onClick={() => change((d) => moveProfile(d, p.id, 1))}
          >
            <ArrowDown className="size-4" />
          </Button>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={hideLabel}
            title={hideLabel}
            onClick={() => change((d) => toggleHidden(d, p.id))}
          >
            {p.hidden ? <Eye className="size-4" /> : <EyeOff className="size-4" />}
          </Button>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={t('profiles.edit', name)}
            onClick={onEdit}
          >
            <Pencil className="size-4" />
          </Button>
          {p.detected ? null : (
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={t('profiles.remove', name)}
              onClick={() => change((d) => removeProfile(d, p.id))}
            >
              <Trash2 className="size-4" />
            </Button>
          )}
        </div>
        <div className="flex @lg:hidden">
          <DropdownMenu
            items={menu}
            trigger={
              <Button
                size="icon-sm"
                variant="ghost"
                className="pointer-coarse:size-11"
                aria-label={t('profiles.more', name)}
              >
                <MoreHorizontal className="size-4" />
              </Button>
            }
          />
        </div>
      </div>
    </li>
  );
}

export function ProfilesSettings() {
  const { t } = useTranslation();
  const doc = useProfiles();
  const [editing, setEditing] = useState<{ profile: TerminalProfile; isNew: boolean } | null>(null);
  const [detecting, setDetecting] = useState(false);
  const visible = visibleProfiles(doc);
  const def = defaultProfile(doc);
  const change = (fn: (d: ProfilesDoc) => ProfilesDoc) => {
    void updateProfiles(fn).catch((e: unknown) => toast.error(errorMessage(e)));
  };
  const keys = radioKeys(
    visible.map((p) => p.id),
    def?.id ?? '',
    (id) => change((d) => setDefault(d, id)),
  );
  const detect = () => {
    setDetecting(true);
    detectProfiles()
      .then((added) =>
        toast.success(added > 0 ? t('profiles.found', { count: added }) : t('profiles.noneFound')),
      )
      .catch((e: unknown) => toast.error(errorMessage(e)))
      .finally(() => setDetecting(false));
  };
  return (
    <Card
      title={t('profiles.title')}
      actions={
        <div className="flex gap-1.5">
          <Button size="sm" variant="ghost" loading={detecting} onClick={detect}>
            {detecting ? null : <RefreshCw className="size-4" />}
            {t('profiles.detect')}
          </Button>
          <Button
            size="sm"
            onClick={() =>
              setEditing({ profile: blankProfile(newId(), t('profiles.untitled')), isNew: true })
            }
          >
            <Plus className="size-4" />
            {t('profiles.add')}
          </Button>
        </div>
      }
    >
      <p className="text-muted mb-2 text-xs">{t('profiles.hint')}</p>
      <Row label={t('profiles.newTab')} description={t('profiles.newTabHint')}>
        <Select
          aria-label={t('profiles.newTab')}
          className="w-48"
          value={doc.newTab}
          onChange={(e) =>
            change((d) => ({
              ...d,
              newTab: e.target.value as ProfilesDoc['newTab'],
              newTabChosen: true,
            }))
          }
        >
          <option value="default">{t('profiles.newTabDefault')}</option>
          <option value="last">{t('profiles.newTabLast')}</option>
        </Select>
      </Row>
      {doc.profiles.length === 0 ? (
        <p className="text-subtle py-3 text-[13px]">
          {detecting ? t('profiles.detecting') : t('profiles.empty')}
        </p>
      ) : (
        // The stars choose the default: a radio group of the visible profiles, inside the list.
        <div
          role="radiogroup"
          aria-label={t('profiles.default')}
          className="@container mt-2"
          data-profile-list
        >
          <ul
            className="border-border divide-border flex flex-col divide-y rounded-[var(--radius-control)] border"
            aria-label={t('profiles.title')}
          >
            {doc.profiles.map((p, i) => (
              <ProfileRow
                key={p.id}
                profile={p}
                place={visible.indexOf(p) + 1}
                isDefault={def?.id === p.id}
                first={i === 0}
                last={i === doc.profiles.length - 1}
                keys={keys}
                change={change}
                onEdit={() => setEditing({ profile: p, isNew: false })}
              />
            ))}
          </ul>
        </div>
      )}
      {editing ? (
        <ProfileDialog
          key={editing.profile.id}
          profile={editing.profile}
          isNew={editing.isNew}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </Card>
  );
}
