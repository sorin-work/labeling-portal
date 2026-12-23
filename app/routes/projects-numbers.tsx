import { Link, redirect } from 'react-router';

import { MonthsTable } from '~/components/all-projects/months-table';
import { ColumnChoice, NumbersFilters } from '~/components/all-projects/numbers-filters';
import { NumbersTable } from '~/components/all-projects/numbers-table';
import { cx, EmptyState, PageHeader } from '~/components/ui';
import {
  addMonths,
  MONTHS_SHOWN,
  offeredColumns,
  readNumbersView,
  sortRows,
  writeNumbersView,
  type NumbersView,
} from '~/domain/project-numbers';
import { requireUser } from '~/lib/auth.server';
import { toDay } from '~/lib/dates';
import { badRequest, forbidden } from '~/lib/http';
import { can } from '~/lib/permissions';
import { allMonths, allProjects, chooseColumns, chosenColumns } from '~/models/all-projects.server';

import type { Route } from './+types/projects-numbers';

export function meta() {
  return [{ title: 'All projects in numbers · Labeling Portal' }];
}

/** The numbers of every project in one table, or of the organisation by month. */
export async function loader({ request }: Route.LoaderArgs) {
  const current = await requireUser(request);
  if (!can(current.membership.role, 'manageProjects')) throw forbidden();
  const params = new URL(request.url).searchParams;
  const now = new Date();
  const today = toDay(now);
  const money = can(current.membership.role, 'viewPayouts');
  if (params.get('by') === 'month') {
    const all = params.get('months') === 'all';
    const from = addMonths(today.slice(0, 7), 1 - MONTHS_SHOWN);
    return {
      by: 'month' as const,
      today,
      money,
      all,
      months: await allMonths(current, all ? undefined : from, now),
    };
  }
  const view = readNumbersView(params);
  const [found, columns] = await Promise.all([
    allProjects(current, view, now),
    chosenColumns(current),
  ]);
  return {
    by: 'project' as const,
    today,
    money,
    view,
    columns,
    ...found,
    rows: sortRows(found.rows, view.sort),
  };
}

export async function action({ request }: Route.ActionArgs) {
  const current = await requireUser(request);
  if (!can(current.membership.role, 'manageProjects')) throw forbidden();
  const form = await request.formData();
  if (form.get('intent') !== 'columns') throw badRequest();
  await chooseColumns(current, form.getAll('column').map(String));
  // back to the same view
  const view = writeNumbersView(readNumbersView(new URL(request.url).searchParams));
  return redirect(address(view));
}

const address = (params: URLSearchParams) =>
  `/projects/numbers${params.size > 0 ? `?${params}` : ''}`;

export default function ProjectsNumbers({ loaderData }: Route.ComponentProps) {
  const { by, today } = loaderData;
  const file = new URLSearchParams(
    loaderData.by === 'month'
      ? { by: 'month', ...(loaderData.all ? { months: 'all' } : {}) }
      : writeNumbersView(loaderData.view),
  );
  const tab = (to: string, label: string, current: boolean) => (
    <Link
      to={to}
      aria-current={current ? 'page' : undefined}
      className={cx(
        'rounded-md px-3 py-1.5 text-sm font-medium',
        current ? 'bg-indigo-50 text-indigo-700' : 'text-slate-600 hover:bg-slate-100',
      )}
    >
      {label}
    </Link>
  );
  return (
    <div className="space-y-4">
      <PageHeader
        title="All projects in numbers"
        subtitle={
          by === 'project'
            ? 'The same numbers as on the Progress and Quality tab of each project. Days are in UTC.'
            : 'What the whole organisation did in each month, in UTC.'
        }
        actions={
          <a
            href={`/projects/numbers.csv${file.size > 0 ? `?${file}` : ''}`}
            download
            className="inline-flex items-center justify-center rounded-md bg-white px-3 py-2 text-sm font-medium text-slate-800 shadow-sm ring-1 ring-slate-300 hover:bg-slate-50"
          >
            Download CSV
          </a>
        }
      />
      <nav aria-label="Numbers" className="flex gap-2">
        {tab('/projects/numbers', 'By project', by === 'project')}
        {tab('/projects/numbers?by=month', 'By month', by === 'month')}
      </nav>
      {loaderData.by === 'month' ? (
        <Months {...loaderData} />
      ) : (
        <Projects {...loaderData} today={today} />
      )}
    </div>
  );
}

type Loaded = Route.ComponentProps['loaderData'];

function Projects({
  rows,
  projects,
  clients,
  labels,
  view,
  columns,
  money,
  today,
}: Extract<Loaded, { by: 'project' }>) {
  if (projects === 0) {
    return <EmptyState title="No projects yet">Their numbers show up here.</EmptyState>;
  }
  const sortHref = (sort: NumbersView['sort']) => address(writeNumbersView({ ...view, sort }));
  return (
    <>
      <NumbersFilters view={view} clients={clients} labels={labels} />
      <ColumnChoice offered={offeredColumns(money)} chosen={columns} />
      <p role="status" className="text-sm text-slate-600">
        {rows.length === projects ? '' : `${rows.length} of `}
        {projects} {projects === 1 ? 'project' : 'projects'}
      </p>
      {rows.length === 0 ? (
        <EmptyState title="No project matches" />
      ) : (
        <>
          <NumbersTable
            rows={rows}
            columns={columns}
            view={view}
            today={today}
            sortHref={sortHref}
          />
          <p className="text-sm text-slate-600">
            Agreement is Fleiss’ kappa where a project has it, otherwise the mean agreement of its
            tasks. Agreement, gold accuracy and ends cannot be added up.
            {view.group === 'label' && ' A project with several labels is under each of them.'}
          </p>
        </>
      )}
    </>
  );
}

function Months({ months, today, money, all }: Extract<Loaded, { by: 'month' }>) {
  return (
    <>
      {months.length === 0 ? (
        <EmptyState title="Nothing was done yet">
          Months show up here once people hand work in.
        </EmptyState>
      ) : (
        <MonthsTable months={months} thisMonth={today.slice(0, 7)} money={money} />
      )}
      <p className="text-sm">
        <Link
          to={`/projects/numbers?by=month${all ? '' : '&months=all'}`}
          className="text-indigo-700 hover:underline"
        >
          {all ? `Only the last ${MONTHS_SHOWN} months` : 'All months since the start'}
        </Link>
      </p>
      <p className="text-sm text-slate-600">
        An answer counts in the month it was last handed in, and gold tasks only in the hours.
        People are active when they hand something in or review.
        {money &&
          ' Cost is what became payable in the month, as on the pay report: accepted work, reviews, bonuses and corrections.'}{' '}
        Months that are over can still change, for example when work is sent back.
      </p>
    </>
  );
}
