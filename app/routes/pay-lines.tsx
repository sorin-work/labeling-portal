import { randomUUID } from 'node:crypto';

import { data, Link, useNavigation } from 'react-router';

import { PayLineForm, PayLineLimitForm } from '~/components/pay-line-form';
import { PayLineTable, WaitingPayLines } from '~/components/pay-line-list';
import { Pagination } from '~/components/pagination';
import { Alert, Card, EmptyState, PageHeader } from '~/components/ui';
import {
  approversOf,
  LINE_REFUSALS,
  parseLineLimit,
  parsePayLine,
  type LineRefusal,
  type PayLineErrors,
} from '~/domain/pay-lines';
import { centsToDecimal, formatCents } from '~/domain/payouts';
import { requireRole } from '~/lib/auth.server';
import { toDay } from '~/lib/dates';
import { prisma } from '~/lib/db.server';
import { redirectWithFlash } from '~/lib/flash.server';
import { badRequest } from '~/lib/http';
import { paginate, readPage } from '~/lib/pagination';
import {
  adminsOf,
  countPayLines,
  decidePayLine,
  findPayLine,
  listPayLines,
  makePayLine,
  payablePeople,
  payLineLimit,
  setPayLineLimit,
  waitingPayLines,
} from '~/models/pay-lines.server';

import type { Route } from './+types/pay-lines';

const PAGE = '/payouts/lines';

export function meta() {
  return [{ title: 'Bonuses and corrections · Labeling Portal' }];
}

/** Everyone who sees the pay report sees the lines. Only admins get the forms. */
export async function loader({ request }: Route.LoaderArgs) {
  const { membership, user } = await requireRole(request, ['ADMIN', 'PROJECT_MANAGER']);
  const { orgId } = membership;
  const url = new URL(request.url);
  const info = paginate(await countPayLines(orgId), readPage(url));
  const [lines, waiting, limitCents] = await Promise.all([
    listPayLines(orgId, info),
    waitingPayLines(orgId),
    payLineLimit(orgId),
  ]);
  return {
    info,
    limitCents,
    lines: lines.map((line) => ({
      id: line.id,
      carried: line.kind === 'CARRY',
      state: line.state,
      name: line.userName,
      email: line.userEmail,
      amountCents: line.amountCents,
      reason: line.reason,
      projectName: line.projectName,
      day: toDay(line.payableAt ?? line.day),
      madeBy: line.madeByName,
      madeOn: toDay(line.createdAt),
      decidedBy: line.decidedByName,
      run: line.payRun && {
        from: toDay(line.payRun.periodStart),
        to: toDay(new Date(line.payRun.periodEnd.getTime() - 1)),
      },
      // a line about somebody's own pay is put right by another admin
      canCorrect:
        membership.role === 'ADMIN' &&
        line.kind === 'LINE' &&
        line.state === 'COUNTS' &&
        line.userId !== user.id,
    })),
    waiting: waiting.map((line) => ({
      id: line.id,
      name: line.userName,
      email: line.userEmail,
      amountCents: line.amountCents,
      reason: line.reason,
      projectName: line.projectName,
      day: toDay(line.day),
      madeBy: line.madeByName,
      madeOn: toDay(line.createdAt),
      approvers: line.approvers.map((a) => a.name),
      canDecide: line.approvers.some((a) => a.userId === user.id),
      canWithdraw: membership.role === 'ADMIN' && line.madeById === user.id,
    })),
    form: membership.role === 'ADMIN' ? await formData(orgId, user.id, url) : null,
  };
}

/** What the form needs, and what it starts with when a line is to be put right. */
async function formData(orgId: string, adminId: string, url: URL) {
  const correct = url.searchParams.get('correct');
  const [people, projects, admins, wrong] = await Promise.all([
    payablePeople(orgId),
    prisma.project.findMany({
      where: { orgId },
      orderBy: { name: 'asc' },
      select: { id: true, name: true },
    }),
    adminsOf(orgId),
    correct ? findPayLine(orgId, correct) : null,
  ]);
  return {
    requestKey: randomUUID(),
    today: toDay(new Date()),
    people: people.filter((p) => p.id !== adminId),
    projects,
    otherAdmins: approversOf(admins, { madeById: adminId, userId: '' }).length,
    start:
      wrong && wrong.userId !== adminId
        ? {
            userId: wrong.userId,
            direction: wrong.amountCents > 0 ? ('take' as const) : ('add' as const),
            amount: centsToDecimal(Math.abs(wrong.amountCents)),
            projectId: wrong.projectId ?? '',
            reason: `Takes back the line of ${toDay(wrong.createdAt)}: ${wrong.reason}`.slice(
              0,
              500,
            ),
          }
        : null,
  };
}

export type PayLineActionData = {
  error?: string;
  errors?: PayLineErrors;
  limitError?: string;
};

const refused = (error: LineRefusal) =>
  data<PayLineActionData>(
    { error: LINE_REFUSALS[error] },
    { status: error === 'form_used' || error === 'not_waiting' ? 409 : 400 },
  );

/**
 * POST, admins only: make a line, approve or decline one of somebody else,
 * withdraw one's own, or set the amount from which a second admin is needed.
 */
export async function action({ request }: Route.ActionArgs) {
  const { membership, user } = await requireRole(request, ['ADMIN']);
  const { orgId } = membership;
  const form = await request.formData();
  const intent = String(form.get('intent') ?? '');
  const now = new Date();

  switch (intent) {
    case 'make': {
      const parsed = parsePayLine(form, toDay(now));
      if (!parsed.ok) return data<PayLineActionData>({ errors: parsed.errors }, { status: 400 });
      const { requestKey } = parsed.value;
      if (requestKey === '' || requestKey.length > 100)
        throw badRequest('The form is not complete');
      const made = await makePayLine(orgId, user.id, parsed.value, now);
      if (!made.ok) return refused(made.error);
      const { line } = made;
      const what = `${formatCents(line.amountCents)} for ${line.userName}`;
      const day = toDay(line.payableAt ?? line.day);
      return redirectWithFlash(
        request,
        PAGE,
        line.state === 'WAITING'
          ? `Made the line of ${what}. It counts once a second admin has approved it.`
          : day !== parsed.value.day
            ? `Made the line of ${what}. ${parsed.value.day} is in a closed run, so it counts on ${day} and is paid with the next one.`
            : `Made the line of ${what}. It counts on ${day}.`,
      );
    }
    case 'approve':
    case 'decline':
    case 'withdraw': {
      const decided = await decidePayLine(
        orgId,
        user.id,
        String(form.get('lineId') ?? ''),
        intent,
        now,
      );
      if (!decided.ok) return refused(decided.error);
      const { line } = decided;
      const what = `the line of ${formatCents(line.amountCents)} for ${line.userName}`;
      const did = {
        approve: `Approved ${what}. It counts on ${toDay(line.payableAt ?? now)}.`,
        decline: `Declined ${what}.`,
        withdraw: `Withdrew ${what}.`,
      };
      return redirectWithFlash(request, PAGE, did[intent]);
    }
    case 'limit': {
      const limit = parseLineLimit(form.get('limit'));
      if (!limit.ok) return data<PayLineActionData>({ limitError: limit.error }, { status: 400 });
      const { changed } = await setPayLineLimit(orgId, user.id, limit.value, now);
      return redirectWithFlash(
        request,
        PAGE,
        changed
          ? limit.value === null
            ? 'No line needs a second admin from now on.'
            : `Lines over ${formatCents(limit.value)} need a second admin from now on.`
          : 'The amount is as it was.',
      );
    }
    default:
      throw badRequest('Unknown action');
  }
}

export default function PayLines({ loaderData, actionData }: Route.ComponentProps) {
  const { info, lines, waiting, limitCents, form } = loaderData;
  const result = actionData as PayLineActionData | undefined;
  const busy = useNavigation().state !== 'idle';
  return (
    <div className="space-y-6">
      <PageHeader
        title="Bonuses and corrections"
        subtitle="Amounts added to or taken off somebody's pay, apart from their work. A line is never changed: another one puts it right. The person sees it with its reason on their earnings page."
        actions={
          <Link to="/payouts" className="py-2 text-sm text-indigo-700 hover:underline">
            Back to payouts
          </Link>
        }
      />
      {result?.error && <Alert>{result.error}</Alert>}
      <WaitingPayLines lines={waiting} busy={busy} isAdmin={form !== null} />
      {form && (
        <div className="grid items-start gap-6 lg:grid-cols-3">
          <div className="min-w-0 lg:col-span-2">
            <PayLineForm
              // a new key is a new form: what was typed is saved by then
              key={form.requestKey}
              form={form}
              limitCents={limitCents}
              errors={result?.errors}
              busy={busy}
            />
          </div>
          <PayLineLimitForm
            key={String(limitCents)}
            limitCents={limitCents}
            otherAdmins={form.otherAdmins}
            error={result?.limitError}
            busy={busy}
          />
        </div>
      )}
      {!form && (
        <Card className="text-sm text-slate-600">
          Only admins make lines.{' '}
          {limitCents === null
            ? 'None needs a second admin.'
            : `Lines over ${formatCents(limitCents)} need a second one.`}
        </Card>
      )}
      <section className="space-y-2">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">All lines</h2>
        {lines.length === 0 ? (
          <EmptyState title="No bonus or correction has been made yet" />
        ) : (
          <>
            <PayLineTable lines={lines} />
            <Pagination info={info} />
          </>
        )}
      </section>
    </div>
  );
}
