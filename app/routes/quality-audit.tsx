import { data, Form, Link, useNavigation, useSearchParams } from 'react-router';

import { AuditForClients } from '~/components/client/audit-share';
import { Pagination } from '~/components/pagination';
import { QualityAuditResults } from '~/components/quality-audit-results';
import { Alert, Badge, Button, Card, cx } from '~/components/ui';
import { shareAuditRefusal } from '~/domain/client-access';
import { labelsIn, readCategories } from '~/domain/error-categories';
import { taskPreview } from '~/domain/preview';
import {
  auditResults,
  describeScope,
  nextToAudit,
  nobodyMayAudit,
  startIndex,
  VERDICTS,
  type StoredScope,
} from '~/domain/quality-audit';
import { requireUser } from '~/lib/auth.server';
import { redirectWithFlash } from '~/lib/flash.server';
import { formatDateTime } from '~/lib/format';
import { badRequest, notFound } from '~/lib/http';
import { projectTitle } from '~/lib/meta';
import { paginate, readPage } from '~/lib/pagination';
import { can } from '~/lib/permissions';
import { hasClients } from '~/models/client-access.server';
import { setAuditForClients } from '~/models/client-view.server';
import { prisma } from '~/lib/db.server';
import { projectSchema, requireProject } from '~/models/projects.server';
import {
  asAudited,
  askToAudit,
  auditItems,
  auditorsOf,
  auditSlots,
  closeQualityAudit,
  handsOn,
  requireQualityAudit,
  takeOffAudit,
  taskData,
} from '~/models/quality-audits.server';

import type { Route } from './+types/quality-audit';

export function meta({ matches }: Route.MetaArgs) {
  return projectTitle(matches, 'Quality audit');
}

export async function loader({ request, params }: Route.LoaderArgs) {
  const current = await requireUser(request);
  const project = await requireProject(current, params.projectId, 'review');
  const audit = await requireQualityAudit(current, project.id, params.auditId);
  const canManage = can(current.membership.role, 'manageProjects');
  const me = current.user.id;
  const [items, hands, people, mine] = await Promise.all([
    auditItems(audit.id),
    handsOn(audit.id),
    auditorsOf(project, audit.id),
    auditSlots(audit.id, me),
  ]);
  const open = items.filter((i) => i.verdict === null);
  const next =
    audit.closedAt === null
      ? nextToAudit(mine.slots, mine.last ?? startIndex(me, mine.slots.length))
      : null;

  // items that none of the people who may audit now had no hand in
  const openIds = open.map((i) => i.id);
  const auditorIds = [...people.managers, ...people.asked.filter((a) => a.able)].map((p) => p.id);
  const stuck = canManage && !audit.closedAt ? nobodyMayAudit(openIds, hands, auditorIds) : [];
  const couldTake = (userId: string, ids: string[]) =>
    ids.filter((id) => !hands.get(id)?.has(userId)).length;

  const url = new URL(request.url);
  const show = url.searchParams.get('show');
  const shown = items.filter((i) =>
    show === 'open'
      ? i.verdict === null
      : show === 'wrong' && canManage
        ? i.verdict === 'WRONG'
        : true,
  );
  const page = paginate(shown.length, readPage(url), 50);
  const slice = shown.slice(page.skip, page.skip + page.take);
  const rows = await taskData(slice.map((i) => i.task.id));
  const schema = projectSchema(project);
  const labelOf = labelsIn(readCategories(audit.categories, projectSchema(audit).kind));
  const results = canManage ? auditResults(items.map(asAudited), audit.population) : null;

  return {
    projectId: project.id,
    canManage,
    // whether clients see the result: for managers of a project that has any
    clients:
      canManage && audit.closedAt && ((await hasClients(prisma, project.id)) || audit.clientSeesAt)
        ? { shown: audit.clientSeesAt !== null, refusal: shareAuditRefusal(audit) }
        : null,
    audit: {
      id: audit.id,
      name: audit.name,
      scope: describeScope(audit.scope as StoredScope),
      population: audit.population,
      seed: audit.seed,
      createdAt: audit.createdAt,
      createdBy: audit.createdByName,
      closedAt: audit.closedAt,
      closedBy: audit.closedByName,
    },
    total: items.length,
    audited: items.length - open.length,
    /** open items this person may take */
    forMe: audit.closedAt ? 0 : mine.slots.filter((s) => !s.audited && !s.barred).length,
    started: mine.last !== null,
    nextId: next?.id ?? null,
    // results rate annotators and reviewers alike, so only managers get them
    results: results && {
      ...results,
      categories: results.categories.map((c) => ({ ...c, label: labelOf(c.category) })),
    },
    stuck: stuck.length,
    people: canManage
      ? {
          managers: people.managers.map((m) => m.name),
          asked: people.asked.map((r) => ({ ...r, open: couldTake(r.id, openIds) })),
          notAsked: people.notAsked.map((r) => ({
            ...r,
            open: couldTake(r.id, openIds),
            stuck: couldTake(r.id, stuck),
          })),
        }
      : null,
    show: show === 'open' || (show === 'wrong' && canManage) ? show : 'all',
    page,
    items: slice.map((i) => {
      const visible = canManage || i.auditedById === me;
      return {
        id: i.id,
        position: i.position,
        task: i.task.position,
        externalId: i.task.externalId,
        preview: taskPreview(schema, rows.get(i.task.id), 80),
        annotator: i.annotator.name,
        reviewer: i.reviewer?.name ?? null,
        audited: i.verdict !== null,
        by: i.auditedBy?.name ?? null,
        verdict: visible ? i.verdict : null,
        findings: visible ? [...new Set(i.findings.map((f) => labelOf(f.category)))] : [],
        barred: hands.get(i.id)?.has(me) ?? false,
      };
    }),
  };
}

export async function action({ request, params }: Route.ActionArgs) {
  const current = await requireUser(request);
  const project = await requireProject(current, params.projectId, 'manageProjects');
  const form = await request.formData();
  const intent = String(form.get('intent') ?? '');
  const here = `/projects/${project.id}/audits/${params.auditId}`;
  const me = current.user.id;
  const CLOSED = 'This audit is closed already. Nothing in it changes any more.';

  if (intent === 'close') {
    const partial = form.get('partial') === 'yes';
    const closed = await closeQualityAudit(project, params.auditId, me, { partial });
    if (closed.ok) return redirectWithFlash(request, here, 'Audit closed.');
    if ('open' in closed) {
      return data(
        {
          error: `${closed.open} ${closed.open === 1 ? 'item is' : 'items are'} not audited. Tick the box to close the audit without them.`,
        },
        { status: 400 },
      );
    }
    if (closed.error === 'not_found') throw notFound('Audit not found');
    return data({ error: CLOSED }, { status: 409 });
  }
  if (intent === 'client-show' || intent === 'client-hide') {
    const show = intent === 'client-show';
    const done = await setAuditForClients(project, params.auditId, show, me);
    if (!done.ok && done.error === 'not_found') throw notFound('Audit not found');
    if (!done.ok) {
      return data(
        { error: 'The result of this audit cannot be shown to clients.' },
        { status: 409 },
      );
    }
    return redirectWithFlash(
      request,
      here,
      show ? 'The clients see the result now.' : 'The clients no longer see the result.',
    );
  }
  if (intent === 'ask' || intent === 'take-off') {
    const userId = String(form.get('userId') ?? '');
    const done =
      intent === 'ask'
        ? await askToAudit(project, params.auditId, me, userId)
        : await takeOffAudit(project, params.auditId, me, userId);
    if (done.ok) return redirectWithFlash(request, here, intent === 'ask' ? 'Asked.' : 'Done.');
    if (done.error === 'not_found') throw notFound('Audit not found');
    if (done.error === 'not_askable') {
      return data({ error: 'Only reviewers on this project can be asked.' }, { status: 400 });
    }
    return data({ error: CLOSED }, { status: 409 });
  }
  throw badRequest('Unknown action');
}

/** Also after a refusal: the page then shows what is so now. */
export function shouldRevalidate() {
  return true;
}

type LoaderData = Route.ComponentProps['loaderData'];

export default function QualityAudit({ loaderData, actionData }: Route.ComponentProps) {
  const { projectId, canManage, audit, total, audited, forMe, nextId, results, items } = loaderData;
  const busy = useNavigation().state !== 'idle';
  const base = `/projects/${projectId}/audits/${audit.id}`;
  const closed = audit.closedAt !== null;

  return (
    <div className="space-y-6">
      <div>
        <Link
          to={`/projects/${projectId}/audits`}
          className="text-sm text-indigo-700 hover:underline"
        >
          ← Quality audits
        </Link>
        <div className="mt-2 flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="min-w-0 text-lg font-semibold break-words">{audit.name}</h2>
              <Badge tone={closed ? 'slate' : 'emerald'}>{closed ? 'Closed' : 'Open'}</Badge>
            </div>
            <p className="mt-1 text-sm break-words text-slate-600">{audit.scope}</p>
            <p className="mt-1 text-xs text-slate-500">
              {total} of {audit.population} drawn by {audit.createdBy},{' '}
              {formatDateTime(audit.createdAt)}
              {audit.closedAt &&
                ` · closed by ${audit.closedBy}, ${formatDateTime(audit.closedAt)}`}
              {canManage && (
                <>
                  {' '}
                  · seed <span className="font-mono break-all">{audit.seed}</span>
                </>
              )}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            {canManage && (
              <a
                href={`${base}/results.csv`}
                className="text-sm text-indigo-700 hover:underline"
                download
              >
                Download CSV
              </a>
            )}
            {nextId && (
              <Link
                to={`${base}/items/${nextId}`}
                className="inline-flex rounded-md bg-indigo-600 px-3 py-2 text-sm font-medium text-white shadow-sm hover:bg-indigo-500"
              >
                {loaderData.started ? 'Continue auditing' : 'Start auditing'}
              </Link>
            )}
          </div>
        </div>
      </div>

      {actionData?.error && <Alert>{actionData.error}</Alert>}

      <Card>
        <label htmlFor="audited" className="text-sm font-medium">
          {audited} of {total} audited
        </label>
        <progress
          id="audited"
          value={audited}
          max={total}
          className="mt-2 block h-2 w-full appearance-none overflow-hidden rounded-full bg-slate-200 [&::-moz-progress-bar]:bg-indigo-600 [&::-webkit-progress-bar]:bg-slate-200 [&::-webkit-progress-value]:bg-indigo-600"
        />
        {!closed && (
          <p className="mt-2 text-sm text-slate-600">
            {forMe > 0
              ? `${forMe} open ${forMe === 1 ? 'item is' : 'items are'} for you to take.`
              : audited < total
                ? 'You had a hand in the work of every item that is still open, so none is for you.'
                : canManage
                  ? 'Every item is audited. Close the audit to fix the result.'
                  : 'Every item is audited.'}
          </p>
        )}
      </Card>

      {loaderData.stuck > 0 && (
        <Alert tone="info">
          {loaderData.stuck === 1 ? '1 open item' : `${loaderData.stuck} open items`} cannot be
          audited by anyone here: every manager and every reviewer who was asked had a hand in the
          work. Ask a reviewer who did not, or close the audit without{' '}
          {loaderData.stuck === 1 ? 'it' : 'them'}.
        </Alert>
      )}

      {results && (
        <QualityAuditResults results={results} population={audit.population} closed={closed} />
      )}

      {loaderData.clients && <AuditForClients {...loaderData.clients} busy={busy} />}

      <Items items={items} loaderData={loaderData} base={base} closed={closed} />

      {loaderData.people && <Auditors people={loaderData.people} closed={closed} busy={busy} />}

      {canManage && !closed && (
        <Card>
          <h3 className="text-sm font-semibold">Close the audit</h3>
          <p className="mt-1 text-sm text-slate-600">
            Closing fixes the result: nobody can add or change a finding after that. It cannot be
            opened again.
          </p>
          <Form method="post" className="mt-3 flex flex-wrap items-center gap-4">
            {audited < total && (
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" name="partial" value="yes" required />
                Leave out the {total - audited} {total - audited === 1 ? 'item' : 'items'} nobody
                audited
              </label>
            )}
            <Button name="intent" value="close" variant="secondary" disabled={busy}>
              Close the audit
            </Button>
          </Form>
        </Card>
      )}
    </div>
  );
}

function Items({
  items,
  loaderData,
  base,
  closed,
}: {
  items: LoaderData['items'];
  loaderData: LoaderData;
  base: string;
  closed: boolean;
}) {
  const [params] = useSearchParams();
  const filters = [
    { key: 'all', label: 'All' },
    { key: 'open', label: 'Not audited' },
    ...(loaderData.canManage ? [{ key: 'wrong', label: 'Wrong' }] : []),
  ];
  const hrefFor = (key: string) => {
    const next = new URLSearchParams(params);
    next.delete('page');
    if (key === 'all') next.delete('show');
    else next.set('show', key);
    return `${base}?${next}`;
  };
  return (
    <section>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold uppercase tracking-wide text-slate-500">Items</h3>
        <nav aria-label="Which items" className="flex gap-1 text-sm">
          {filters.map((f) => (
            <Link
              key={f.key}
              to={hrefFor(f.key)}
              preventScrollReset
              aria-current={loaderData.show === f.key ? 'true' : undefined}
              className={cx(
                'rounded-md px-2 py-1',
                loaderData.show === f.key
                  ? 'bg-indigo-50 font-medium text-indigo-700'
                  : 'text-slate-600 hover:bg-slate-100',
              )}
            >
              {f.label}
            </Link>
          ))}
        </nav>
      </div>
      {items.length === 0 ? (
        <Card>
          <p className="text-sm text-slate-600">No item matches.</p>
        </Card>
      ) : (
        <ul className="divide-y divide-slate-100 rounded-lg bg-white text-sm shadow-sm ring-1 ring-slate-200">
          {items.map((item) => (
            <li key={item.id} className="flex flex-wrap items-start gap-3 px-4 py-2.5">
              <span className="w-8 shrink-0 text-right text-slate-500">{item.position}</span>
              <div className="min-w-0 flex-1">
                <Link
                  to={`${base}/items/${item.id}`}
                  className="block truncate hover:text-indigo-700"
                >
                  <span className="mr-2 text-slate-500">Task #{item.task}</span>
                  {item.externalId && (
                    <span className="mr-2 font-mono text-xs text-slate-500">{item.externalId}</span>
                  )}
                  {item.preview}
                </Link>
                <div className="text-xs text-slate-500">
                  {item.annotator} ·{' '}
                  {item.reviewer ? `accepted by ${item.reviewer}` : 'no reviewer decided'}
                  {item.findings.length > 0 && ` · ${item.findings.join(', ')}`}
                </div>
              </div>
              <div className="flex flex-col items-end gap-0.5 text-xs text-slate-500">
                {item.verdict ? (
                  <Badge tone={item.verdict === 'RIGHT' ? 'emerald' : 'rose'}>
                    {VERDICTS[item.verdict]}
                  </Badge>
                ) : (
                  <Badge tone={item.audited ? 'slate' : 'amber'}>
                    {item.audited ? 'Audited' : 'Not audited'}
                  </Badge>
                )}
                {item.by && <span>by {item.by}</span>}
                {!closed && !item.audited && item.barred && <span>not for you</span>}
              </div>
            </li>
          ))}
        </ul>
      )}
      <Pagination info={loaderData.page} />
    </section>
  );
}

function Auditors({
  people,
  closed,
  busy,
}: {
  people: NonNullable<LoaderData['people']>;
  closed: boolean;
  busy: boolean;
}) {
  return (
    <Card>
      <h3 className="text-sm font-semibold">Who audits</h3>
      <p className="mt-1 text-sm text-slate-600">
        Managers can always audit: {people.managers.join(', ')}. Nobody can take an item whose work
        they answered, reviewed or settled.
      </p>
      {people.asked.length > 0 && (
        <ul className="mt-3 space-y-1 text-sm">
          {people.asked.map((person) => (
            <li key={person.id} className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{person.name}</span>
              {!person.able ? (
                <span className="text-slate-500">no longer a reviewer on this project</span>
              ) : (
                !closed && <span className="text-slate-500">can take {person.open} open</span>
              )}
              {!closed && (
                <Form method="post">
                  <input type="hidden" name="userId" value={person.id} />
                  <button
                    name="intent"
                    value="take-off"
                    disabled={busy}
                    className="rounded px-1.5 py-0.5 text-xs text-slate-600 hover:bg-slate-100"
                  >
                    Take off<span className="sr-only"> {person.name}</span>
                  </button>
                </Form>
              )}
            </li>
          ))}
        </ul>
      )}
      {!closed && people.notAsked.length > 0 && (
        <Form method="post" className="mt-3 flex flex-wrap items-end gap-2">
          <label className="text-sm">
            <span className="mb-1 block font-medium">Ask a reviewer</span>
            <select
              name="userId"
              className="rounded-md bg-white px-3 py-2 text-sm ring-1 ring-slate-300"
            >
              {people.notAsked.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name} (could take {r.open}
                  {r.stuck > 0 ? `, ${r.stuck} of those nobody else can` : ''})
                </option>
              ))}
            </select>
          </label>
          <Button name="intent" value="ask" variant="secondary" disabled={busy}>
            Ask
          </Button>
        </Form>
      )}
    </Card>
  );
}
