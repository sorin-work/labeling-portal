import { useEffect, useRef, useState } from 'react';
import { data, Form, Link, redirect, useBlocker, useNavigate, useNavigation } from 'react-router';

import { KeyboardHelp } from '~/components/keyboard-help';
import { LabelingInterface } from '~/components/labeling';
import { useHotkeyPage, usePageHotkeys } from '~/components/labeling/use-hotkeys';
import { MarkdownBody } from '~/components/markdown';
import { noImplicitSubmit } from '~/components/no-implicit-submit';
import {
  AuditRecordView,
  newFinding,
  QualityAuditFields,
  type AuditDraft,
} from '~/components/quality-audit-form';
import { QualityAuditTimeline } from '~/components/quality-audit-timeline';
import { TaskContext } from '~/components/task-context';
import { Alert, Button, Card } from '~/components/ui';
import { formatDuration } from '~/components/use-active-time';
import {
  activeCategories,
  labelsIn,
  readCategories,
  type ErrorCategory,
} from '~/domain/error-categories';
import { sameAnswer } from '~/domain/gold';
import { pageShortcut } from '~/domain/hotkeys';
import { renderMarkdown } from '~/domain/markdown';
import { withoutModels } from '~/domain/model-columns';
import {
  HAND_REFUSALS,
  MAX_FINDINGS,
  nextToAudit,
  parseAuditEntry,
  readFindings,
  type AuditRecord,
} from '~/domain/quality-audit';
import { requireUser } from '~/lib/auth.server';
import { redirectWithFlash } from '~/lib/flash.server';
import { formatDateTime, REVIEW_BADGES } from '~/lib/format';
import { badRequest, forbidden, notFound } from '~/lib/http';
import { can } from '~/lib/permissions';
import { pageTaskData } from '~/models/files.server';
import { projectSchema, requireProject } from '~/models/projects.server';
import {
  auditItemView,
  auditSlots,
  handsOn,
  requireQualityAudit,
  saveAuditItem,
} from '~/models/quality-audits.server';

import type { Route } from './+types/quality-audit-item';

export function meta({ data: loaded }: Route.MetaArgs) {
  const title = loaded ? `Item ${loaded.item.position} · ${loaded.audit.name}` : 'Quality audit';
  return [{ title: `${title} · Labeling Portal` }];
}

export async function loader({ request, params }: Route.LoaderArgs) {
  const current = await requireUser(request);
  const project = await requireProject(current, params.projectId, 'review');
  const audit = await requireQualityAudit(current, project.id, params.auditId);
  const me = current.user.id;
  const [view, { slots }, hands] = await Promise.all([
    auditItemView(audit, params.itemId, projectSchema(project)),
    auditSlots(audit.id, me),
    handsOn(audit.id, { itemId: params.itemId, userId: me }),
  ]);
  if (!view) throw notFound('Item not found');
  const { item, assignment, task } = view;
  const index = slots.findIndex((s) => s.id === item.id);
  const hand = hands.get(item.id)?.get(me);
  const mine = item.auditedById === me;
  const closed = audit.closedAt !== null;
  const taken = item.auditedAt !== null && !mine;
  const record: AuditRecord | null = item.verdict && {
    verdict: item.verdict,
    findings: readFindings(item.findings),
    note: item.note,
  };
  // what other people found is a result, and results are for managers
  const readable = mine || can(current.membership.role, 'manageProjects');
  const auditSchema = projectSchema(audit);
  const idAt = (i: number): string | null => slots[i]?.id ?? null;

  return {
    project: { id: project.id, name: project.name },
    audit: { id: audit.id, name: audit.name, createdAt: audit.createdAt, total: slots.length },
    // the audited answer is drawn with the schema of its time, the rest with today's
    auditSchema,
    schema: projectSchema(project),
    instructionsHtml: renderMarkdown(project.instructions),
    item: {
      id: item.id,
      position: item.position,
      reviewStatus: item.reviewStatus,
      annotator: assignment.user.name,
      submittedAt: item.submittedAt,
      activeSeconds: assignment.activeSeconds,
      revision: item.revision,
    },
    record: readable ? record : null,
    auditedBy: item.auditedAt
      ? { name: item.auditedBy?.name ?? 'Someone', at: item.auditedAt }
      : null,
    editable: !closed && !hand && !taken,
    refusal: closed
      ? 'This audit is closed. Nothing in it changes any more.'
      : hand
        ? HAND_REFUSALS[hand]
        : taken
          ? 'Another auditor has done this item.'
          : null,
    // the project's list as it was at the draw
    categories: activeCategories(readCategories(audit.categories, auditSchema.kind)),
    task: {
      id: task.id,
      position: task.position,
      externalId: task.externalId,
      batch: task.batch.name,
      data: withoutModels(project, await pageTaskData(me, project, task)),
    },
    timeline: view.timeline,
    answers: view.answers,
    changes: view.changes,
    nav: {
      previous: idAt(index - 1),
      next: idAt(index + 1),
    },
  };
}

export async function action({ request, params }: Route.ActionArgs) {
  const current = await requireUser(request);
  const project = await requireProject(current, params.projectId, 'review');
  const audit = await requireQualityAudit(current, project.id, params.auditId);
  const form = await request.formData();
  if (form.get('intent') !== 'save') throw badRequest('Unknown action');
  const { kind } = projectSchema(audit);
  const parsed = parseAuditEntry(
    form,
    kind,
    activeCategories(readCategories(audit.categories, kind)),
  );
  if (!parsed.ok) return data({ error: parsed.error }, { status: 400 });

  // who may, that it is open and that nobody else was faster is decided in saveAuditItem
  const saved = await saveAuditItem(current, project.id, audit.id, params.itemId, parsed.value);
  if (!saved.ok) {
    switch (saved.error) {
      case 'not_found':
        throw notFound('Item not found');
      case 'not_asked':
        throw forbidden('You were taken off this audit.');
      case 'barred':
        throw forbidden(HAND_REFUSALS[saved.hand]);
      case 'closed':
        return data(
          { error: 'The audit was closed in the meantime. This was not saved.' },
          { status: 409 },
        );
      case 'taken':
        return data(
          { error: `${saved.by} audited this item in the meantime. Yours was not saved.` },
          { status: 409 },
        );
      case 'changed':
        return data(
          {
            error:
              'You saved this item somewhere else in the meantime. Below is what you have here: save again to put it in place of that.',
          },
          { status: 409 },
        );
    }
  }
  const { slots } = await auditSlots(audit.id, current.user.id);
  const next = nextToAudit(
    slots,
    slots.findIndex((s) => s.id === params.itemId),
  );
  const base = `/projects/${project.id}/audits/${audit.id}`;
  if (next) return redirect(`${base}/items/${next.id}`);
  return redirectWithFlash(request, base, 'Saved. No open item is left for you in this audit.');
}

/** Also after a refusal, so the page shows who has the item now and the revision there is. */
export function shouldRevalidate() {
  return true;
}

/** Saving goes on to the next item on the same route; the key starts it fresh. */
export default function QualityAuditItem(props: Route.ComponentProps) {
  return <AuditView key={props.loaderData.item.id} {...props} />;
}

function AuditView({ loaderData, actionData }: Route.ComponentProps) {
  const { project, audit, item, task, record, editable, answers, nav, categories } = loaderData;
  const base = `/projects/${project.id}/audits/${audit.id}`;
  const labelOf = labelsIn(categories);
  const stored: AuditDraft = {
    verdict: record?.verdict ?? null,
    findings: record?.findings ?? [],
    note: record?.note ?? '',
  };
  const [draft, setDraft] = useState<AuditDraft>(stored);
  const [showing, setShowing] = useState('drawn');
  const [imageFailed, setImageFailed] = useState(false);
  const [said, setSaid] = useState('');
  const navigation = useNavigation();
  const navigate = useNavigate();
  const busy = navigation.state !== 'idle';
  const saveRef = useRef<HTMLButtonElement>(null);
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const findingsRef = useRef<HTMLFormElement>(null);
  const [focusFinding, setFocusFinding] = useState<number | null>(null);

  const dirty = !sameAnswer(draft, stored);
  const audited = showing === 'drawn' || !answers[showing];
  const shownEvent = loaderData.timeline.find((e) => e.answer === showing);
  const canSave = draft.verdict !== null && !imageFailed && !busy;

  // going to another page with something unsaved asks first; saving does not
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      editable && dirty && currentLocation.pathname !== nextLocation.pathname,
  );
  const stayRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (blocker.state === 'blocked') stayRef.current?.focus();
  }, [blocker.state]);

  // a category that needs words takes the cursor to them
  useEffect(() => {
    if (focusFinding === null) return;
    findingsRef.current
      ?.querySelector<HTMLInputElement>(`[data-finding="${focusFinding}"] input[type=text]`)
      ?.focus();
    setFocusFinding(null);
  }, [focusFinding]);

  const add = (category: ErrorCategory) => {
    setDraft((d) => ({ ...d, findings: [...d.findings, newFinding(category, d.verdict)] }));
    setSaid(`Finding ${draft.findings.length + 1} added: ${category.label}.`);
    if (category.needsNote) setFocusFinding(draft.findings.length);
  };

  useHotkeyPage('qualityAudit', editable ? 'auditing' : 'looking');
  usePageHotkeys((action, key) => {
    if (action === 'nextItem' && nav.next) navigate(`${base}/items/${nav.next}`);
    else if (action === 'previousItem' && nav.previous) navigate(`${base}/items/${nav.previous}`);
    else if (action === 'verdictRight') setDraft((d) => ({ ...d, verdict: 'RIGHT' }));
    else if (action === 'verdictWrong') setDraft((d) => ({ ...d, verdict: 'WRONG' }));
    else if (action === 'addFinding') {
      const category = categories[Number(key) - 1];
      if (!category || draft.findings.length >= MAX_FINDINGS) return false;
      add(category);
    } else if (action === 'auditNote') noteRef.current?.focus();
    else if (action === 'saveAudit') saveRef.current?.click();
    else return false;
    return true;
  });

  const step = (to: string | null, label: string, shortcut: string) =>
    to ? (
      <Link
        to={`${base}/items/${to}`}
        title={`Shortcut: ${shortcut}`}
        className="rounded-md bg-white px-2.5 py-1 ring-1 ring-slate-300 hover:bg-slate-50"
      >
        {label}
      </Link>
    ) : (
      <span
        aria-disabled="true"
        className="rounded-md bg-white px-2.5 py-1 ring-1 ring-slate-200 aria-disabled:text-slate-300"
      >
        {label}
      </span>
    );

  return (
    // The findings come right after the answer, which is where they are needed on
    // a narrow screen and by Tab; the history follows. Side by side they get a
    // column of their own.
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_22rem] lg:grid-rows-[auto_1fr] lg:gap-x-6">
      <div className="min-w-0 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-sm">
          <Link to={base} className="min-w-0 break-words text-indigo-700 hover:underline">
            ← {audit.name}
          </Link>
          <nav aria-label="Items" className="flex items-center gap-2">
            {step(nav.previous, 'Previous', pageShortcut('qualityAudit', 'previousItem'))}
            {step(nav.next, 'Next', pageShortcut('qualityAudit', 'nextItem'))}
          </nav>
          <KeyboardHelp page="qualityAudit" schema={loaderData.auditSchema} />
        </div>
        <div>
          <h1 className="text-lg font-semibold">
            Item {item.position} of {audit.total}
          </h1>
          <p className="text-sm break-words text-slate-600">
            {project.name} · {task.batch} · task #{task.position}
            {task.externalId && <span className="ml-2 font-mono text-xs">{task.externalId}</span>}
            {' · '}
            {item.annotator}, {formatDuration(item.activeSeconds)}
            {item.submittedAt && `, handed in ${formatDateTime(item.submittedAt)}`}
            {' · '}
            {REVIEW_BADGES[item.reviewStatus].label.toLowerCase()} when drawn
          </p>
        </div>

        {actionData?.error && <Alert>{actionData.error}</Alert>}
        {loaderData.changes.length > 0 && (
          <Alert tone="info">
            <p className="font-medium">This work has changed since it was drawn.</p>
            <ul className="list-disc pl-5">
              {loaderData.changes.map((change) => (
                <li key={change}>{change}</li>
              ))}
            </ul>
            <p>
              The audit stays about the answer as it stood on {formatDateTime(audit.createdAt)},
              which is the one shown here first.
            </p>
          </Alert>
        )}

        <Card>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">
              {audited ? 'The audited answer' : 'Another version'}
            </h2>
            {!audited && (
              <button
                type="button"
                onClick={() => setShowing('drawn')}
                className="text-sm text-indigo-700 hover:underline"
              >
                Back to the audited answer
              </button>
            )}
          </div>
          {!audited && (
            <p
              role="status"
              className="mb-3 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800"
            >
              Not the answer under audit: {shownEvent?.text ?? 'an earlier version'},{' '}
              {shownEvent && formatDateTime(shownEvent.at)}.
            </p>
          )}
          <LabelingInterface
            key={showing}
            schema={audited ? loaderData.auditSchema : loaderData.schema}
            data={task.data}
            value={audited ? answers.drawn : answers[showing]}
            onChange={() => {}}
            readOnly
            onImageFailed={setImageFailed}
            viewKey={`audit:${item.id}`}
          />
        </Card>
      </div>

      <aside
        aria-label="Findings"
        className="space-y-4 lg:sticky lg:top-4 lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:max-h-[calc(100vh-2rem)] lg:self-start lg:overflow-y-auto lg:p-1"
      >
        {blocker.state === 'blocked' && (
          <div
            role="alertdialog"
            aria-label="Not saved yet"
            className="space-y-2 rounded-lg bg-amber-50 p-4 text-sm text-amber-800 ring-1 ring-amber-200"
          >
            <p>What you recorded for this item is not saved yet.</p>
            <div className="flex flex-wrap gap-2">
              <Button ref={stayRef} type="button" onClick={() => blocker.reset()}>
                Stay here
              </Button>
              <Button type="button" variant="secondary" onClick={() => blocker.proceed()}>
                Leave without saving
              </Button>
            </div>
          </div>
        )}
        {loaderData.refusal && <Alert tone="info">{loaderData.refusal}</Alert>}
        {editable ? (
          <Form
            ref={findingsRef}
            method="post"
            onKeyDown={noImplicitSubmit}
            className="space-y-4 rounded-lg bg-white p-4 shadow-sm ring-1 ring-slate-200"
          >
            <p className="text-xs text-slate-500">
              What you record measures the work. It does not change the answer, its pay or the
              result, and the annotator and the reviewer are not told.
            </p>
            <input type="hidden" name="revision" value={item.revision} />
            <QualityAuditFields
              draft={draft}
              onChange={setDraft}
              onAdd={add}
              categories={categories}
              noteRef={noteRef}
            />
            {imageFailed && (
              <p className="text-sm text-rose-700">
                The picture did not load, so the answer cannot be judged. Leave the item open.
              </p>
            )}
            <Button
              ref={saveRef}
              name="intent"
              value="save"
              disabled={!canSave}
              title={`Shortcut: ${pageShortcut('qualityAudit', 'saveAudit')}`}
              className="w-full"
            >
              Save and go on
            </Button>
          </Form>
        ) : (
          <>
            {(record || loaderData.auditedBy) && (
              <Card>
                <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-slate-500">
                  Recorded
                </h2>
                {record ? (
                  <AuditRecordView
                    record={record}
                    labelOf={labelOf}
                    by={loaderData.auditedBy?.name}
                    at={loaderData.auditedBy?.at}
                  />
                ) : (
                  <p className="text-sm text-slate-600">
                    Audited by {loaderData.auditedBy?.name}. Results are for managers.
                  </p>
                )}
              </Card>
            )}
            {/* written here, and refused: it is not thrown away with the form */}
            {actionData?.error && draft.verdict && dirty && (
              <Card>
                <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-slate-500">
                  Yours, not saved
                </h2>
                <AuditRecordView record={{ ...draft, verdict: draft.verdict }} labelOf={labelOf} />
              </Card>
            )}
          </>
        )}
        <p role="status" className="sr-only">
          {said}
        </p>
      </aside>

      <div className="min-w-0 space-y-4">
        <TaskContext schema={loaderData.schema} data={task.data} />
        {loaderData.instructionsHtml && (
          <details className="rounded-lg bg-white p-4 text-sm shadow-sm ring-1 ring-slate-200">
            <summary className="cursor-pointer font-medium">Instructions of the project</summary>
            <MarkdownBody html={loaderData.instructionsHtml} className="mt-3" />
          </details>
        )}
        <QualityAuditTimeline
          events={loaderData.timeline}
          showing={audited ? 'drawn' : showing}
          onShow={setShowing}
        />
        <Link
          to={`/projects/${project.id}/tasks/${task.id}`}
          className="inline-block text-sm text-slate-600 hover:text-slate-800 hover:underline"
        >
          All submissions for this task
        </Link>
      </div>
    </div>
  );
}
