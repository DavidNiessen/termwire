// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Runbooks: ordered steps with variables, checks and confirmations, run on one or many hosts
 * by the core (see `commands/runbooks.rs`), with a live view and a history of past runs.
 */
import {
  ArrowDown,
  ArrowUp,
  CircleCheck,
  CircleDashed,
  CircleMinus,
  CircleX,
  History,
  ListChecks,
  Loader2,
  Pause,
  Play,
  Plus,
  Square,
  Trash2,
} from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { OsIcon } from '@/components/OsIcon';
import { Button } from '@/components/ui/button';
import { Badge, Switch, TagInput } from '@/components/ui/controls';
import { Field, Input, SearchInput, Textarea } from '@/components/ui/input';
import { EmptyState, PageHeader } from '@/components/ui/misc';
import { ContextMenu, Dialog } from '@/components/ui/overlay';
import { cn } from '@/lib/cn';
import { EMPTY } from '@/lib/empty';
import {
  commands,
  errorMessage,
  newId,
  type Runbook,
  type RunbookRun,
  type RunbookStep,
  type RunStatus,
  type StepStatus,
} from '@/lib/ipc';
import {
  useDeleteRunbook,
  useHosts,
  useRunbookRuns,
  useRunbooks,
  useSaveRunbook,
} from '@/lib/queries';
import { toast } from 'sonner';

import { renderSnippet, snippetVariables } from '../snippets/SnippetsView';

/** Distinct variables of all steps; the first default given wins (mirrors the core). */
export function runbookVariables(rb: Pick<Runbook, 'steps'>) {
  const out: { name: string; default: string | null }[] = [];
  for (const step of rb.steps) {
    for (const v of snippetVariables(step.script)) {
      const known = out.find((o) => o.name === v.name);
      if (!known) out.push(v);
      else known.default ??= v.default;
    }
  }
  return out;
}

const blankStep = (): RunbookStep => ({
  label: '',
  script: '',
  confirm: false,
  continueOnError: false,
  expect: null,
  timeoutSecs: null,
});

function StepEditor({
  step,
  index,
  count,
  onChange,
  onMove,
  onRemove,
}: {
  step: RunbookStep;
  index: number;
  count: number;
  onChange: (s: RunbookStep) => void;
  onMove: (delta: -1 | 1) => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation();
  return (
    <li className="bg-surface-2 border-border grid gap-2 rounded-[var(--radius-card)] border p-3">
      <div className="flex items-center gap-2">
        <span className="bg-accent-soft text-accent-text grid size-6 shrink-0 place-items-center rounded-full text-[11px] font-semibold">
          {index + 1}
        </span>
        <Input
          aria-label={t('runbooks.stepLabel', { n: index + 1 })}
          placeholder={t('runbooks.stepLabelPlaceholder')}
          value={step.label}
          onChange={(e) => onChange({ ...step, label: e.target.value })}
        />
        <Button
          size="icon"
          variant="ghost"
          aria-label={t('common.moveUp')}
          disabled={index === 0}
          onClick={() => onMove(-1)}
        >
          <ArrowUp className="size-4" />
        </Button>
        <Button
          size="icon"
          variant="ghost"
          aria-label={t('common.moveDown')}
          disabled={index === count - 1}
          onClick={() => onMove(1)}
        >
          <ArrowDown className="size-4" />
        </Button>
        <Button
          size="icon"
          variant="ghost"
          aria-label={t('runbooks.removeStep')}
          disabled={count === 1}
          onClick={onRemove}
        >
          <Trash2 className="size-4" />
        </Button>
      </div>
      <Textarea
        aria-label={t('runbooks.stepScript', { n: index + 1 })}
        rows={3}
        className="font-mono text-[12px]"
        value={step.script}
        placeholder="sudo systemctl restart {{service:nginx}}"
        onChange={(e) => onChange({ ...step, script: e.target.value })}
      />
      <div className="grid gap-2 sm:grid-cols-[1fr_8rem]">
        <Input
          aria-label={t('runbooks.expect')}
          placeholder={t('runbooks.expectPlaceholder')}
          value={step.expect ?? ''}
          onChange={(e) => onChange({ ...step, expect: e.target.value || null })}
        />
        <Input
          aria-label={t('runbooks.timeout')}
          type="number"
          min={1}
          placeholder={t('runbooks.timeoutPlaceholder')}
          value={step.timeoutSecs ?? ''}
          onChange={(e) => {
            const n = Math.floor(Number(e.target.value));
            onChange({ ...step, timeoutSecs: e.target.value && n > 0 ? n : null });
          }}
        />
      </div>
      <div className="flex flex-wrap gap-x-5 gap-y-2 text-[13px]">
        <label className="flex items-center gap-2">
          <Switch
            label={t('runbooks.confirm')}
            checked={step.confirm}
            onCheckedChange={(v) => onChange({ ...step, confirm: v })}
          />
          {t('runbooks.confirm')}
        </label>
        <label className="flex items-center gap-2">
          <Switch
            label={t('runbooks.continueOnError')}
            checked={step.continueOnError}
            onCheckedChange={(v) => onChange({ ...step, continueOnError: v })}
          />
          {t('runbooks.continueOnError')}
        </label>
      </div>
    </li>
  );
}

function RunbookEditor({ runbook, onClose }: { runbook: Runbook; onClose: () => void }) {
  const { t } = useTranslation();
  const save = useSaveRunbook();
  const [draft, setDraft] = useState(runbook);
  const vars = runbookVariables(draft);
  const setStep = (i: number, s: RunbookStep) =>
    setDraft((d) => ({ ...d, steps: d.steps.map((x, j) => (j === i ? s : x)) }));
  const move = (i: number, delta: -1 | 1) =>
    setDraft((d) => {
      const steps = [...d.steps];
      const [s] = steps.splice(i, 1);
      if (s) steps.splice(i + delta, 0, s);
      return { ...d, steps };
    });
  const valid =
    draft.label.trim() !== '' &&
    draft.steps.length > 0 &&
    draft.steps.every((s) => s.label.trim() !== '' && s.script.trim() !== '');
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={runbook.createdAt ? t('runbooks.edit') : t('runbooks.new')}
      className="sm:w-[min(94vw,760px)]"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button
            variant="primary"
            disabled={!valid}
            onClick={() => save.mutate(draft, { onSuccess: onClose })}
          >
            {t('common.save')}
          </Button>
        </>
      }
    >
      <div className="grid gap-3">
        <Field label={t('runbooks.name')}>
          {(id) => (
            <Input
              id={id}
              value={draft.label}
              placeholder={t('runbooks.namePlaceholder')}
              onChange={(e) => setDraft({ ...draft, label: e.target.value })}
            />
          )}
        </Field>
        <Field label={t('runbooks.description')}>
          {(id) => (
            <Textarea
              id={id}
              rows={2}
              value={draft.description}
              onChange={(e) => setDraft({ ...draft, description: e.target.value })}
            />
          )}
        </Field>
        <div>
          <p className="text-muted mb-2 text-[12px] font-medium">
            {t('runbooks.steps')} ·{' '}
            {t('snippets.variablesHint', {
              a: '{{name}}',
              b: '{{name:default}}',
              interpolation: { escapeValue: false },
            })}
          </p>
          <ol className="grid gap-2">
            {draft.steps.map((s, i) => (
              <StepEditor
                // Steps have no ids; the index is their identity while editing.
                key={i}
                step={s}
                index={i}
                count={draft.steps.length}
                onChange={(x) => setStep(i, x)}
                onMove={(d) => move(i, d)}
                onRemove={() =>
                  setDraft((d) => ({ ...d, steps: d.steps.filter((_, j) => j !== i) }))
                }
              />
            ))}
          </ol>
          <Button
            variant="secondary"
            size="sm"
            className="mt-2"
            onClick={() => setDraft((d) => ({ ...d, steps: [...d.steps, blankStep()] }))}
          >
            <Plus className="size-3.5" />
            {t('runbooks.addStep')}
          </Button>
        </div>
        {vars.length > 0 ? (
          <div className="flex flex-wrap gap-1.5">
            {vars.map((v) => (
              <Badge key={v.name} tone="accent">
                {v.name}
                {v.default ? ` = ${v.default}` : ''}
              </Badge>
            ))}
          </div>
        ) : null}
        <Field label={t('hosts.tags')}>
          {() => (
            <TagInput
              ariaLabel={t('hosts.tags')}
              value={draft.tags}
              onChange={(tags) => setDraft({ ...draft, tags })}
            />
          )}
        </Field>
      </div>
    </Dialog>
  );
}

/** Asks for the variables and target hosts, then starts the run in the core. */
function StartRunDialog({
  runbook,
  onClose,
  onStarted,
}: {
  runbook: Runbook;
  onClose: () => void;
  onStarted: (run: RunbookRun) => void;
}) {
  const { t } = useTranslation();
  const hosts = useHosts().data ?? EMPTY;
  const vars = runbookVariables(runbook);
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(vars.map((v) => [v.name, v.default ?? ''])),
  );
  const [targets, setTargets] = useState<string[]>(() =>
    runbook.targets.filter((id) => hosts.some((h) => h.id === id)),
  );
  const [busy, setBusy] = useState(false);
  const missing = vars.some((v) => v.default === null && !(values[v.name] ?? '').trim());
  const start = async () => {
    setBusy(true);
    try {
      const run = await commands.runbookStart(
        runbook.id,
        targets,
        Object.entries(values).map(([name, value]) => ({ name, value })),
      );
      onStarted(run);
    } catch (e) {
      toast.error(errorMessage(e));
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={t('snippets.runTitle', { label: runbook.label })}
      className="sm:w-[min(94vw,640px)]"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button
            variant="primary"
            disabled={targets.length === 0 || missing || busy}
            onClick={() => void start()}
          >
            <Play className="size-4" />
            {t('snippets.runOn', { count: targets.length })}
          </Button>
        </>
      }
    >
      <div className="grid gap-3">
        {vars.map((v) => (
          <Field key={v.name} label={v.name}>
            {(id) => (
              <Input
                id={id}
                value={values[v.name] ?? ''}
                onChange={(e) => setValues({ ...values, [v.name]: e.target.value })}
              />
            )}
          </Field>
        ))}
        <ol className="bg-surface-2 selectable grid max-h-48 gap-2 overflow-auto rounded-[var(--radius-control)] p-3 text-[12px]">
          {runbook.steps.map((s, i) => (
            <li key={i}>
              <div className="flex items-center gap-1.5 font-medium">
                {i + 1}. {s.label}
                {s.confirm ? <Badge tone="warning">{t('runbooks.asks')}</Badge> : null}
              </div>
              <pre className="text-muted font-mono whitespace-pre-wrap">
                {renderSnippet(
                  s.script,
                  Object.fromEntries(Object.entries(values).filter(([, v]) => v !== '')) as Record<
                    string,
                    string
                  >,
                )}
              </pre>
            </li>
          ))}
        </ol>
        <p className="text-muted text-[12px]">{t('runbooks.noTerminal')}</p>
        <div>
          <p className="text-muted mb-2 text-[12px] font-medium">{t('snippets.targets')}</p>
          <div className="grid max-h-60 gap-1 overflow-y-auto">
            {hosts.map((h) => (
              <label
                key={h.id}
                className="hover:bg-text/[0.05] flex items-center gap-2.5 rounded-[var(--radius-tab)] px-2.5 py-1.5 text-[13px]"
              >
                <input
                  type="checkbox"
                  className="accent-[var(--accent)]"
                  checked={targets.includes(h.id)}
                  onChange={(e) =>
                    setTargets(
                      e.target.checked ? [...targets, h.id] : targets.filter((x) => x !== h.id),
                    )
                  }
                />
                <OsIcon os={h.os} size="sm" />
                {h.label}
              </label>
            ))}
          </div>
        </div>
      </div>
    </Dialog>
  );
}

function StepIcon({ status }: { status: StepStatus }) {
  const { t } = useTranslation();
  const icons: Record<StepStatus, ReactNode> = {
    pending: <CircleDashed className="text-subtle size-4" />,
    running: <Loader2 className="text-accent size-4 animate-spin" />,
    succeeded: <CircleCheck className="text-success size-4" />,
    failed: <CircleX className="text-danger size-4" />,
    skipped: <CircleMinus className="text-subtle size-4" />,
  };
  return (
    <span role="img" aria-label={t(`runbooks.status.${status}`)} className="inline-flex">
      {icons[status]}
    </span>
  );
}

export function RunStatusBadge({ status }: { status: RunStatus }) {
  const { t } = useTranslation();
  const tone = {
    running: 'accent',
    waiting: 'warning',
    succeeded: 'success',
    failed: 'danger',
    cancelled: 'neutral',
  } as const;
  return <Badge tone={tone[status]}>{t(`runbooks.status.${status}`)}</Badge>;
}

const isActive = (run: RunbookRun) => run.status === 'running' || run.status === 'waiting';

/** Live (or past) state of a run: a host × step grid, the selected output and controls. */
function RunDialog({ runId, onClose }: { runId: string; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const run = (useRunbookRuns().data ?? EMPTY).find((r) => r.id === runId);
  const [cell, setCell] = useState<{ h: number; s: number } | null>(null);
  if (!run) return null;
  const waiting = run.status === 'waiting' ? run.waitingStep : null;
  const selected = cell ? run.hosts[cell.h]?.steps[cell.s] : undefined;
  const act = (p: Promise<unknown>) =>
    void p.catch((e: unknown) => {
      toast.error(errorMessage(e));
    });
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={run.label}
      description={new Date(run.startedAt ?? 0).toLocaleString(i18n.language)}
      className="sm:w-[min(96vw,900px)]"
      footer={
        <>
          {isActive(run) ? (
            <Button variant="danger" onClick={() => act(commands.runbookCancel(run.id))}>
              <Square className="size-4" />
              {t('runbooks.stop')}
            </Button>
          ) : null}
          <Button variant="ghost" onClick={onClose}>
            {t('common.close')}
          </Button>
        </>
      }
    >
      <div className="grid gap-3">
        <div className="flex items-center gap-2">
          <RunStatusBadge status={run.status} />
        </div>
        {waiting !== null ? (
          <div
            role="alert"
            className="bg-warning-soft border-warning/30 flex flex-wrap items-center gap-3 rounded-[var(--radius-control)] border px-3 py-2 text-[13px]"
          >
            <Pause className="text-warning size-4" />
            <span className="min-w-0 flex-1">
              {t('runbooks.waiting', { step: run.stepLabels[waiting] ?? '' })}
            </span>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => act(commands.runbookRespond(run.id, false))}
            >
              {t('runbooks.stop')}
            </Button>
            <Button
              size="sm"
              variant="primary"
              onClick={() => act(commands.runbookRespond(run.id, true))}
            >
              <Play className="size-3.5" />
              {t('runbooks.continue')}
            </Button>
          </div>
        ) : null}
        <div className="overflow-x-auto">
          <table className="w-full border-separate border-spacing-0 text-[12.5px]">
            <thead>
              <tr>
                <th className="text-muted py-1.5 pr-3 text-left font-medium">
                  {t('runbooks.host')}
                </th>
                {run.stepLabels.map((l, i) => (
                  <th key={i} className="text-muted px-2 py-1.5 text-left font-medium">
                    <span className="block max-w-36 truncate" title={l}>
                      {i + 1}. {l}
                    </span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {run.hosts.map((h, hi) => (
                <tr key={h.host}>
                  <td className="py-1 pr-3 font-medium whitespace-nowrap">{h.label}</td>
                  {h.steps.map((s, si) => (
                    <td key={si} className="px-1 py-1">
                      <button
                        type="button"
                        aria-label={`${h.label} · ${run.stepLabels[si] ?? ''}`}
                        aria-pressed={cell?.h === hi && cell.s === si}
                        onClick={() => setCell({ h: hi, s: si })}
                        className={cn(
                          'hover:bg-text/[0.05] flex min-h-8 items-center gap-1.5 rounded-[var(--radius-tab)] px-2 pointer-coarse:min-h-11',
                          cell?.h === hi && cell.s === si && 'bg-text/[0.08]',
                        )}
                      >
                        <StepIcon status={s.status} />
                        {s.exitStatus !== null && s.status !== 'succeeded' ? (
                          <span className="text-subtle font-mono text-[11px]">{s.exitStatus}</span>
                        ) : null}
                      </button>
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {selected && cell ? (
          <div className="grid gap-1.5">
            <p className="text-[12.5px] font-semibold">
              {run.hosts[cell.h]?.label} · {run.stepLabels[cell.s]} ·{' '}
              {t(`runbooks.status.${selected.status}`)}
              {selected.exitStatus !== null
                ? ` · ${t('runbooks.exit', { code: selected.exitStatus })}`
                : ''}
            </p>
            {selected.note ? <p className="text-muted text-[12px]">{selected.note}</p> : null}
            <pre className="bg-surface-2 selectable max-h-72 overflow-auto rounded-[var(--radius-control)] p-3 font-mono text-[11.5px] whitespace-pre-wrap">
              {selected.output || t('runbooks.noOutput')}
            </pre>
          </div>
        ) : (
          <p className="text-muted text-[12px]">{t('runbooks.pickCell')}</p>
        )}
      </div>
    </Dialog>
  );
}

function HistoryDialog({
  runbook,
  onOpen,
  onClose,
}: {
  runbook: Runbook;
  onOpen: (id: string) => void;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const runs = (useRunbookRuns().data ?? EMPTY).filter((r) => r.runbook === runbook.id);
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={t('runbooks.historyTitle', { label: runbook.label })}
      description={t('runbooks.historyHint')}
    >
      {runs.length === 0 ? (
        <p className="text-muted text-[13px]">{t('runbooks.noRuns')}</p>
      ) : (
        <ul className="grid gap-1">
          {runs.map((r) => (
            <li key={r.id} className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => onOpen(r.id)}
                className="hover:bg-text/[0.05] flex min-h-9 min-w-0 flex-1 items-center gap-2.5 rounded-[var(--radius-tab)] px-2.5 text-left text-[13px] pointer-coarse:min-h-11"
              >
                <RunStatusBadge status={r.status} />
                <span className="min-w-0 flex-1 truncate">
                  {new Date(r.startedAt ?? 0).toLocaleString(i18n.language)}
                </span>
                <span className="text-subtle text-[11.5px]">
                  {t('runbooks.hostCount', { count: r.hosts.length })}
                </span>
              </button>
              {isActive(r) ? null : (
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label={t('runbooks.deleteRun')}
                  onClick={() =>
                    void commands.deleteRunbookRun(r.id).catch((e: unknown) => {
                      toast.error(errorMessage(e));
                    })
                  }
                >
                  <Trash2 className="size-4" />
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}

export function RunbooksView() {
  const { t } = useTranslation();
  const runbooks = useRunbooks().data ?? EMPTY;
  const runs = useRunbookRuns().data ?? EMPTY;
  const del = useDeleteRunbook();
  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState<Runbook | null>(null);
  const [starting, setStarting] = useState<Runbook | null>(null);
  const [history, setHistory] = useState<Runbook | null>(null);
  const [viewing, setViewing] = useState<string | null>(null);
  const filtered = useMemo(() => {
    const q = query.toLowerCase();
    return runbooks
      .filter(
        (r) =>
          !q ||
          r.label.toLowerCase().includes(q) ||
          r.description.toLowerCase().includes(q) ||
          r.tags.some((tag) => tag.toLowerCase().includes(q)),
      )
      .sort((a, b) => b.runCount - a.runCount || a.label.localeCompare(b.label));
  }, [runbooks, query]);
  const lastRun = (id: string) => runs.find((r) => r.runbook === id);
  const blank = (): Runbook => ({
    id: newId(),
    label: '',
    description: '',
    steps: [blankStep()],
    tags: [],
    targets: [],
    runCount: 0,
    createdAt: 0,
    updatedAt: 0,
  });

  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader
        title={t('nav.runbooks')}
        description={t('runbooks.intro')}
        className="px-4 pt-4 sm:px-6 sm:pt-5"
      />
      <div className="flex flex-wrap items-center gap-2 px-4 pt-4 sm:px-6">
        <SearchInput
          className="w-full sm:max-w-xs"
          aria-label={t('common.search')}
          placeholder={t('runbooks.search')}
          value={query}
          onValueChange={setQuery}
        />
        <Button variant="primary" className="sm:ml-auto" onClick={() => setEditing(blank())}>
          <Plus className="size-4" />
          {t('runbooks.new')}
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pt-4 pb-8 sm:px-6">
        {filtered.length === 0 ? (
          <EmptyState
            icon={<ListChecks />}
            title={t('runbooks.empty')}
            description={t('runbooks.emptyDescription')}
            action={
              <Button variant="primary" onClick={() => setEditing(blank())}>
                {t('runbooks.new')}
              </Button>
            }
          />
        ) : (
          <div className="grid grid-cols-1 gap-2 lg:grid-cols-2 2xl:grid-cols-3">
            {filtered.map((r) => {
              const last = lastRun(r.id);
              return (
                <ContextMenu
                  key={r.id}
                  items={[
                    { label: t('snippets.run'), icon: <Play />, onSelect: () => setStarting(r) },
                    { label: t('common.edit'), onSelect: () => setEditing(r) },
                    {
                      label: t('runbooks.history'),
                      icon: <History />,
                      onSelect: () => setHistory(r),
                    },
                    { separator: true },
                    {
                      label: t('common.delete'),
                      icon: <Trash2 />,
                      danger: true,
                      onSelect: () => del.mutate(r.id),
                    },
                  ]}
                >
                  <div className="bg-surface-2 border-border flex flex-col gap-2 rounded-[var(--radius-card)] border p-3">
                    <div className="flex items-center gap-2">
                      <span className="min-w-0 flex-1 truncate text-[13px] font-semibold">
                        {r.label}
                      </span>
                      {last ? <RunStatusBadge status={last.status} /> : null}
                    </div>
                    {r.description ? (
                      <p className="text-muted line-clamp-2 text-[12.5px]">{r.description}</p>
                    ) : null}
                    <ol className="text-muted font-mono text-[11.5px]">
                      {r.steps.slice(0, 3).map((s, i) => (
                        <li key={i} className="truncate">
                          {i + 1}. {s.label}
                        </li>
                      ))}
                      {r.steps.length > 3 ? (
                        <li>{t('runbooks.moreSteps', { count: r.steps.length - 3 })}</li>
                      ) : null}
                    </ol>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Button size="sm" variant="primary" onClick={() => setStarting(r)}>
                        <Play className="size-3.5" />
                        {t('snippets.run')}
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setEditing(r)}>
                        {t('common.edit')}
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setHistory(r)}>
                        <History className="size-3.5" />
                        {t('runbooks.history')}
                      </Button>
                      {r.runCount > 0 ? (
                        <span className="text-subtle ml-auto text-[11px]">
                          {t('snippets.runs', { count: r.runCount })}
                        </span>
                      ) : null}
                    </div>
                  </div>
                </ContextMenu>
              );
            })}
          </div>
        )}
      </div>
      {editing ? <RunbookEditor runbook={editing} onClose={() => setEditing(null)} /> : null}
      {starting ? (
        <StartRunDialog
          runbook={starting}
          onClose={() => setStarting(null)}
          onStarted={(run) => {
            setStarting(null);
            setViewing(run.id);
          }}
        />
      ) : null}
      {history ? (
        <HistoryDialog
          runbook={history}
          onClose={() => setHistory(null)}
          onOpen={(id) => {
            setHistory(null);
            setViewing(id);
          }}
        />
      ) : null}
      {viewing ? <RunDialog runId={viewing} onClose={() => setViewing(null)} /> : null}
    </div>
  );
}
