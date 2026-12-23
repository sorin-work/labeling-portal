import type { ReactNode } from 'react';
import { Link } from 'react-router';

import { COST_COLORS, CostBar } from '~/components/cost-bar';
import { DayColumns } from '~/components/day-columns';
import { Badge, Card, EmptyState } from '~/components/ui';
import { formatDuration } from '~/components/use-active-time';
import { formatEstimate } from '~/domain/cost-forecast';
import {
  forecastBasis,
  HISTORY_DAYS,
  noForecastReason,
  openEndReason,
  type Forecast,
  type LimitState,
} from '~/domain/forecast';
import { formatCents } from '~/domain/payouts';
import { requireUser } from '~/lib/auth.server';
import { toDay } from '~/lib/dates';
import { formatDate } from '~/lib/format';
import { projectTitle } from '~/lib/meta';
import { can } from '~/lib/permissions';
import { annotatorPace, projectForecast, projectMoney, reviewWait } from '~/models/forecast.server';
import { requireProject } from '~/models/projects.server';

import type { Route } from './+types/project-progress';

export function meta({ matches }: Route.MetaArgs) {
  return projectTitle(matches, 'Progress');
}

/**
 * Progress, forecast and cost. Reviewers and managers see the work and the
 * range; money, and that there is a budget at all, is only loaded for those
 * who may see the pay report.
 */
export async function loader({ request, params }: Route.LoaderArgs) {
  const current = await requireUser(request);
  const project = await requireProject(current, params.projectId, 'viewQuality');
  const role = current.membership.role;
  const now = new Date();
  const [base, wait, pace] = await Promise.all([
    projectForecast(project, now),
    reviewWait(project.id, now),
    annotatorPace(project.id, now),
  ]);
  const money = can(role, 'viewPayouts') ? await projectMoney(project, base) : null;
  const created = toDay(project.createdAt);
  return {
    project: { id: project.id, payMode: project.payMode },
    canManage: can(role, 'manageProjects'),
    today: base.today,
    days: base.days,
    backlog: base.backlog,
    left: base.left,
    forecast: base.forecast,
    dueDate: base.dueDate,
    due: base.due,
    wait: {
      ...wait,
      oldestSeconds: wait.oldestAt ? (now.getTime() - wait.oldestAt.getTime()) / 1000 : null,
    },
    pace,
    money,
    /** the pay report from the first day there can be pay for */
    reportFrom: base.firstDay !== null && base.firstDay < created ? base.firstDay : created,
  };
}

/** "3 days" from two days on, "5h 10m" below that. */
function waited(seconds: number): string {
  const days = seconds / 86_400;
  return days >= 2 ? `${Math.round(days)} days` : formatDuration(seconds);
}

const count = (n: number) => n.toLocaleString('en-US');
const pct = (part: number, whole: number) => (whole === 0 ? 0 : Math.floor((part / whole) * 100));

function Heading({ children }: { children: ReactNode }) {
  return (
    <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">{children}</h2>
  );
}

const STATE_TONE = { within: 'emerald', part: 'amber', past: 'rose', unknown: 'slate' } as const;

function DueBadge({ state, today, due }: { state: LimitState; today: string; due: string }) {
  const text = {
    within: 'In time',
    part: 'May be late',
    past: today > due ? 'Overdue' : 'Likely late',
    unknown: 'No forecast to compare',
  }[state];
  return <Badge tone={STATE_TONE[state]}>{text}</Badge>;
}

function BudgetBadge({ state, over }: { state: LimitState; over: boolean }) {
  const text = {
    within: 'Inside the budget',
    part: 'May go over',
    past: over ? 'Over the budget' : 'Likely over the budget',
    unknown: 'No estimate to compare',
  }[state];
  return <Badge tone={STATE_TONE[state]}>{text}</Badge>;
}

function ForecastText({ forecast }: { forecast: Forecast }) {
  if (forecast.kind === 'done') {
    return <p className="mt-1 text-2xl font-semibold">Done</p>;
  }
  if (forecast.kind === 'none') {
    return (
      <>
        <p className="mt-1 text-2xl font-semibold">Not enough to go on</p>
        <p className="mt-1 text-sm text-slate-600">{noForecastReason(forecast)}</p>
      </>
    );
  }
  const openEnd = openEndReason(forecast);
  return (
    <>
      <p className="mt-1 text-2xl font-semibold">
        {forecast.latest === null
          ? `${formatDate(forecast.earliest)} or later`
          : `${formatDate(forecast.earliest)} to ${formatDate(forecast.latest)}`}
      </p>
      <p className="mt-1 text-sm text-slate-600">{forecastBasis(forecast)}</p>
      {openEnd && <p className="mt-1 text-sm text-slate-600">{openEnd}</p>}
      <p className="mt-1 text-sm text-slate-600">
        The last date depends on{' '}
        {forecast.stage === 'labeling' ? 'handing answers in' : 'accepting'}
        {': '}
        {forecast.slowest === forecast.fastest
          ? count(forecast.fastest)
          : `${count(forecast.slowest)} to ${count(forecast.fastest)}`}{' '}
        answers in seven days.
      </p>
    </>
  );
}

const th = 'px-3 py-2 font-medium';
const num = 'px-3 py-2 text-right tabular-nums';

export default function ProjectProgress({ loaderData }: Route.ComponentProps) {
  const { project, canManage, today, days, backlog, left, forecast, dueDate, due, wait, pace } =
    loaderData;
  const { money, reportFrom } = loaderData;
  const settings = canManage && (
    <Link to={`/projects/${project.id}/settings`} className="text-indigo-700 hover:underline">
      Settings
    </Link>
  );
  const stages = [
    { label: 'Not started', value: backlog.unclaimed, what: 'answers nobody has claimed' },
    { label: 'Being worked on', value: backlog.inProgress, what: 'answers with an open claim' },
    { label: 'Waiting for review', value: backlog.pendingReview, what: 'answers in the queue' },
    { label: 'Sent back', value: backlog.sentBack, what: 'answers to be changed' },
  ];
  const mostWaiting = Math.max(1, ...stages.map((s) => s.value));
  const slowestMedian = Math.max(1, ...pace.shown.map((p) => p.medianSeconds));
  const worked = days.some((d) => d.handedIn > 0 || d.accepted > 0 || d.gold > 0);

  return (
    <div className="space-y-6">
      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <Heading>Forecast</Heading>
          <ForecastText forecast={forecast} />
          {left.expectedExtras > 0 && forecast.kind === 'range' && (
            <p className="mt-1 text-sm text-slate-600">
              The last date allows for {count(left.expectedExtras)} more{' '}
              {left.expectedExtras === 1 ? 'answer' : 'answers'} from extra annotators, as often as
              tasks needed one so far.
            </p>
          )}
          <p className="mt-3 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3 text-sm text-slate-600">
            {dueDate !== null && due !== null ? (
              <>
                Due {formatDate(dueDate)}
                {forecast.kind !== 'done' && <DueBadge state={due} today={today} due={dueDate} />}
              </>
            ) : (
              'No due date.'
            )}
            {settings}
          </p>
        </Card>
        <Card>
          <Heading>Done</Heading>
          <p className="mt-1 text-2xl font-semibold">{pct(backlog.complete, backlog.tasks)}%</p>
          <p className="text-sm text-slate-600">
            {count(backlog.complete)} of {count(backlog.tasks)} tasks complete
          </p>
          <p className="mt-3 text-sm text-slate-600">
            {count(left.toHandIn)} {left.toHandIn === 1 ? 'answer' : 'answers'} still to be handed
            in, {count(left.toAccept)} still to be accepted. A task needs one answer from each of
            its annotators. Gold tasks are not counted.
          </p>
        </Card>
      </div>

      {money && (
        <CostCard
          money={money}
          hourly={project.payMode === 'HOURLY'}
          report={`/payouts?${new URLSearchParams({ from: reportFrom, to: today, project: project.id }).toString()}`}
          settings={settings}
        />
      )}

      <Card>
        <Heading>Answers per day</Heading>
        <p className="mb-3 mt-1 text-sm text-slate-600">
          The last {HISTORY_DAYS} days and today so far, in UTC. An answer handed in again after a
          send-back counts on its last day. Gold tasks are only in the table.
        </p>
        {worked ? (
          <>
            <DayColumns
              days={days.map((d) => d.day)}
              series={[
                { title: 'Handed in', values: days.map((d) => d.handedIn) },
                { title: 'Accepted', values: days.map((d) => d.accepted) },
              ]}
            />
            <details className="mt-3 text-sm">
              <summary className="cursor-pointer text-indigo-700">Show the numbers</summary>
              <div className="mt-2 overflow-x-auto">
                <table className="w-full">
                  <caption className="sr-only">Answers per day</caption>
                  <thead className="text-left text-slate-600">
                    <tr>
                      <th scope="col" className={th}>
                        Day
                      </th>
                      <th scope="col" className={`${th} text-right`}>
                        Handed in
                      </th>
                      <th scope="col" className={`${th} text-right`}>
                        Accepted
                      </th>
                      <th scope="col" className={`${th} text-right`}>
                        Gold tasks
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {[...days].reverse().map((d) => (
                      <tr key={d.day}>
                        <th scope="row" className="px-3 py-2 text-left font-normal">
                          {formatDate(d.day)}
                          {d.day === today && ' (so far)'}
                          {d.paused && ' (not running)'}
                        </th>
                        <td className={num}>{count(d.handedIn)}</td>
                        <td className={num}>{count(d.accepted)}</td>
                        <td className={num}>{count(d.gold)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          </>
        ) : (
          <EmptyState title="Nothing was handed in or accepted in the last four weeks" />
        )}
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <Heading>What is left, by stage</Heading>
          <table className="mt-2 w-full text-sm">
            <caption className="sr-only">Answers left, by stage</caption>
            <thead className="sr-only">
              <tr>
                <th scope="col">Stage</th>
                <th scope="col">Answers</th>
              </tr>
            </thead>
            <tbody>
              {stages.map((stage) => (
                <BarRow
                  key={stage.label}
                  label={stage.label}
                  note={stage.what}
                  value={count(stage.value)}
                  share={stage.value / mostWaiting}
                />
              ))}
            </tbody>
          </table>
          {backlog.adjudication > 0 && (
            <p className="mt-2 text-sm text-slate-600">
              And{' '}
              <Link
                to={`/projects/${project.id}/adjudication`}
                className="text-indigo-700 hover:underline"
              >
                {count(backlog.adjudication)} {backlog.adjudication === 1 ? 'task' : 'tasks'} to
                settle in adjudication
              </Link>
              , which the forecast leaves out.
            </p>
          )}
        </Card>

        <Card>
          <Heading>Waiting for review</Heading>
          <dl className="mt-2 divide-y divide-slate-100 text-sm">
            <div className="flex justify-between gap-4 py-2">
              <dt className="text-slate-600">Half of the work waited less than</dt>
              <dd className="font-medium">
                {wait.medianSeconds === null ? 'no reviews' : waited(wait.medianSeconds)}
              </dd>
            </div>
            <div className="flex justify-between gap-4 py-2">
              <dt className="text-slate-600">Nine in ten waited less than</dt>
              <dd className="font-medium">
                {wait.p90Seconds === null ? 'no reviews' : waited(wait.p90Seconds)}
              </dd>
            </div>
            <div className="flex justify-between gap-4 py-2">
              <dt className="text-slate-600">The oldest one waiting now came in</dt>
              <dd className="font-medium">
                {wait.oldestSeconds === null
                  ? 'nothing is waiting'
                  : `${waited(wait.oldestSeconds)} ago`}
              </dd>
            </div>
          </dl>
          <p className="mt-2 text-xs text-slate-500">
            From {count(wait.decisions)} {wait.decisions === 1 ? 'decision' : 'decisions'} in the
            last {HISTORY_DAYS} days, counted from the hand-in to the first review after it.
          </p>
        </Card>
      </div>

      <Card>
        <Heading>Median time per task</Heading>
        {pace.shown.length === 0 ? (
          <p className="mt-2 text-sm text-slate-600">
            Nobody handed anything in over the last {HISTORY_DAYS} days.
          </p>
        ) : (
          <>
            <table className="mt-2 w-full text-sm">
              <caption className="sr-only">Median working time per task, by annotator</caption>
              <thead className="sr-only">
                <tr>
                  <th scope="col">Annotator</th>
                  <th scope="col">Median time</th>
                </tr>
              </thead>
              <tbody>
                {pace.shown.map((p) => (
                  <BarRow
                    key={p.userId}
                    label={
                      <Link
                        to={`/projects/${project.id}/annotators/${p.userId}`}
                        className="text-indigo-700 hover:underline"
                      >
                        {p.name}
                      </Link>
                    }
                    note={`${count(p.submitted)} ${p.submitted === 1 ? 'task' : 'tasks'}`}
                    value={formatDuration(p.medianSeconds)}
                    share={p.medianSeconds / slowestMedian}
                  />
                ))}
              </tbody>
            </table>
            <p className="mt-2 text-xs text-slate-500">
              Working time of the last {HISTORY_DAYS} days, gold tasks included, most tasks first.
              {pace.people > pace.shown.length && (
                <>
                  {' '}
                  Showing {pace.shown.length} of {pace.people} people. Everyone is on the{' '}
                  <Link
                    to={`/projects/${project.id}/quality`}
                    className="text-indigo-700 hover:underline"
                  >
                    Quality tab
                  </Link>
                  .
                </>
              )}
            </p>
          </>
        )}
      </Card>
    </div>
  );
}

/** A table row whose number is drawn as a bar as well. */
function BarRow({
  label,
  note,
  value,
  share,
}: {
  label: ReactNode;
  note: string;
  value: string;
  /** of the longest bar, 0 to 1 */
  share: number;
}) {
  return (
    <tr>
      <th scope="row" className="w-2/5 py-1.5 pr-3 text-left align-top font-normal">
        <span className="block break-words text-slate-800">{label}</span>
        <span className="block text-xs text-slate-500">{note}</span>
      </th>
      <td className="py-1.5">
        <span className="flex items-center gap-2">
          {share > 0 && (
            <span
              aria-hidden
              className="h-4 min-w-0.5 rounded-r bg-indigo-600"
              // leaves room for the number behind the longest bar
              style={{ width: `calc((100% - 5rem) * ${share})` }}
            />
          )}
          <span className="whitespace-nowrap font-medium">{value}</span>
        </span>
      </td>
    </tr>
  );
}

function CostCard({
  money,
  hourly,
  report,
  settings,
}: {
  money: NonNullable<Route.ComponentProps['loaderData']['money']>;
  hourly: boolean;
  report: string;
  settings: ReactNode;
}) {
  const { soFarCents, toFinish, budgetCents, budget } = money;
  const notAccepted = money.waitingCents + money.sentBackCents;
  const reviews = money.reviewsToFinish ?? { lowCents: 0, highCents: 0 };
  // the estimate holds what is handed in already; the bar and the table show it apart
  const answers =
    toFinish.kind === 'range'
      ? {
          low: toFinish.lowCents - notAccepted - reviews.lowCents,
          high: toFinish.highCents - notAccepted - reviews.highCents,
        }
      : null;
  // the parts of the cost so far, and of what is still to come, have one color each
  const rows: Array<{ label: string; color: string; value: ReactNode }> = [
    {
      label: 'Cost so far: accepted work',
      color: COST_COLORS[0],
      value: formatCents(money.workCents),
    },
    ...(money.reviewCents > 0 || money.reviewsToFinish
      ? [
          {
            label: 'Cost so far: pay for reviews',
            color: COST_COLORS[0],
            value: formatCents(money.reviewCents),
          },
        ]
      : []),
    ...(money.practiceCents > 0
      ? [
          {
            label: 'Cost so far: pay for practice',
            color: COST_COLORS[0],
            value: formatCents(money.practiceCents),
          },
        ]
      : []),
    ...(money.lineCents !== 0
      ? [
          {
            label: 'Cost so far: bonuses and corrections for this project',
            color: COST_COLORS[0],
            value: formatCents(money.lineCents),
          },
        ]
      : []),
    {
      label: 'Handed in, not accepted yet',
      color: COST_COLORS[1],
      value: formatCents(notAccepted),
    },
    {
      label: 'Answers still needed (estimate)',
      color: COST_COLORS[2],
      value:
        answers === null
          ? 'not known'
          : answers.high === 0
            ? 'nothing'
            : formatEstimate(answers.low, answers.high),
    },
    ...(money.reviewsToFinish && answers !== null
      ? [
          {
            label: 'Reviews still needed (estimate)',
            color: COST_COLORS[2],
            value:
              reviews.highCents === 0
                ? 'nothing'
                : formatEstimate(reviews.lowCents, reviews.highCents),
          },
        ]
      : []),
  ];
  return (
    <Card>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <Heading>Cost</Heading>
        <Link to={report} className="text-sm text-indigo-700 hover:underline">
          Pay report of this project
        </Link>
      </div>
      <div className="my-3 grid gap-4 sm:grid-cols-2">
        <div>
          <p className="text-sm text-slate-600">Cost so far</p>
          <p className="text-2xl font-semibold">{formatCents(soFarCents)}</p>
        </div>
        <div>
          <p className="text-sm text-slate-600">Cost in all when it is done (estimate)</p>
          <p className="text-2xl font-semibold">
            {toFinish.kind === 'none'
              ? 'Not enough to go on'
              : toFinish.highCents === 0
                ? formatCents(soFarCents)
                : formatEstimate(
                    Math.max(0, soFarCents + toFinish.lowCents),
                    Math.max(0, soFarCents + toFinish.highCents),
                  )}
          </p>
        </div>
      </div>
      <CostBar
        // corrections can take off more than there was, and a bar has no less than nothing
        parts={[
          Math.max(0, soFarCents),
          notAccepted,
          answers === null ? 0 : answers.high + reviews.highCents,
        ]}
        budgetCents={budgetCents}
      />
      <table className="mt-2 w-full text-sm">
        <caption className="sr-only">Cost so far, what is left and the budget</caption>
        <thead className="sr-only">
          <tr>
            <th scope="col">Part</th>
            <th scope="col">Amount</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {rows.map((row) => (
            <tr key={row.label}>
              <th scope="row" className="py-2 pr-3 text-left font-normal text-slate-700">
                <span
                  aria-hidden
                  className="mr-2 inline-block h-3 w-3 rounded-sm align-[-1px]"
                  style={{ backgroundColor: row.color }}
                />
                {row.label}
              </th>
              <td className="py-2 text-right tabular-nums">{row.value}</td>
            </tr>
          ))}
          <tr>
            <th scope="row" className="py-2 pr-3 text-left font-normal text-slate-700">
              Budget{' '}
              {budget !== null && budgetCents !== null && (
                <BudgetBadge state={budget} over={soFarCents > budgetCents} />
              )}
            </th>
            <td className="py-2 text-right tabular-nums">
              {budgetCents === null ? 'none' : formatCents(budgetCents)}
            </td>
          </tr>
        </tbody>
      </table>
      <p className="mt-2 text-sm text-slate-600">
        {toFinish.kind === 'none'
          ? toFinish.reason
          : `The estimate uses the rate the project has now${
              hourly ? ' and the time an answer took in the last two weeks' : ''
            }. Its low end pays for the answers still needed, its high end also for extra annotators and gold tasks as often as they came up so far.${
              money.reviewsToFinish
                ? ' Reviews are estimated as if reviewers made every decision; those of admins and managers are not paid.'
                : ''
            } The bar is drawn to the high end.`}{' '}
        Bonuses and corrections that name no project are in no project&apos;s cost. {settings}
      </p>
    </Card>
  );
}
