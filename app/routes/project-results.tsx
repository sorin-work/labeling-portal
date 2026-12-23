import { Form, Link } from 'react-router';

import { ModelResultsView, RankingResultsView } from '~/components/model-results';
import { Button, EmptyState, Field, Input } from '~/components/ui';
import { comparedSides, savedColumns } from '~/domain/model-columns';
import { resultsQuery } from '~/domain/model-results';
import { FIELD_OP_LABELS } from '~/domain/task-filters';
import { requireUser } from '~/lib/auth.server';
import { notFound } from '~/lib/http';
import { projectTitle } from '~/lib/meta';
import {
  fieldValues,
  otherFields,
  projectResults,
  readResultsFilter,
  type ProjectResults as FoundResults,
} from '~/models/model-results.server';
import { projectSchema, requireProject } from '~/models/projects.server';

import type { Route } from './+types/project-results';

export function meta({ matches }: Route.MetaArgs) {
  return projectTitle(matches, 'Results by model');
}

/**
 * Which model won, for the people who get the exports: those hold the same
 * columns. Reviewers do not open it, since they judge without knowing which
 * model wrote what.
 */
export async function loader({ request, params }: Route.LoaderArgs) {
  const current = await requireUser(request);
  const project = await requireProject(current, params.projectId, 'exportLabels');
  if (!comparedSides(projectSchema(project))) {
    throw notFound('Only a project that compares answers has results by model');
  }
  const filter = readResultsFilter(new URL(request.url).searchParams);
  if (!savedColumns(project)) {
    return { projectId: project.id, filter: null, fields: [], values: [], found: null };
  }
  const [fields, found, values] = await Promise.all([
    otherFields(project),
    projectResults(project, filter),
    filter ? fieldValues(project.id, filter.field) : [],
  ]);
  return {
    projectId: project.id,
    filter,
    // the field in the address is listed too, so sending the form again keeps it
    fields: filter && !fields.includes(filter.field) ? [...fields, filter.field] : fields,
    values,
    found,
  };
}

const SELECT = 'block w-full rounded-md border-0 px-3 py-2 text-sm shadow-sm ring-1 ring-slate-300';
/** The two that make sense for "only code questions". The address takes the rest as well. */
const OPS = ['is', 'contains'] as const;

function Results(found: FoundResults) {
  return found.kind === 'ranking' ? (
    <RankingResultsView results={found.results} dimensions={found.dimensions} />
  ) : (
    <ModelResultsView results={found.results} dimensions={found.dimensions} />
  );
}

export default function ProjectResults({ loaderData }: Route.ComponentProps) {
  const { projectId, filter, fields, values, found } = loaderData;
  const download = (table: 'models' | 'pairs') =>
    `/projects/${projectId}/results.csv${resultsQuery(filter, table)}`;
  const ops = filter && !OPS.some((op) => op === filter.op) ? [...OPS, filter.op] : OPS;
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <Link
            to={`/projects/${projectId}/quality`}
            className="text-sm text-indigo-700 hover:underline"
          >
            Back to the quality page
          </Link>
          <h2 className="mt-1 text-lg font-semibold">Results by model</h2>
        </div>
        {found && found.results.answers > 0 && !found.results.tooMany && (
          <p className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
            <a href={download('models')} className="text-indigo-700 hover:underline">
              Download the order (CSV)
            </a>
            {found.kind === 'pairwise' && (
              <a href={download('pairs')} className="text-indigo-700 hover:underline">
                Download the pairs (CSV)
              </a>
            )}
          </p>
        )}
      </div>
      {!found ? (
        <EmptyState
          title="No columns named yet"
          action={
            <Link
              to={`/projects/${projectId}/settings`}
              className="text-sm font-medium text-indigo-700 hover:underline"
            >
              Name them in the settings
            </Link>
          }
        >
          Say which columns of the import file hold the model behind each response, and this page
          shows which model wins. The columns are hidden from annotators and reviewers.
        </EmptyState>
      ) : (
        <>
          {fields.length > 0 && (
            <Form
              // another filter is another form: what was typed before does not stay
              key={resultsQuery(filter)}
              method="get"
              aria-label="Only a part of the tasks"
              className="grid gap-3 rounded-lg bg-white p-4 shadow-sm ring-1 ring-slate-200 sm:grid-cols-[1fr_auto_1fr_auto] sm:items-end"
            >
              <Field label="Only tasks where" htmlFor="field">
                <select
                  id="field"
                  name="field"
                  defaultValue={filter?.field ?? fields[0]}
                  className={SELECT}
                >
                  {fields.map((field) => (
                    <option key={field}>{field}</option>
                  ))}
                </select>
              </Field>
              <Field label="Condition" htmlFor="op">
                <select id="op" name="op" defaultValue={filter?.op ?? 'is'} className={SELECT}>
                  {ops.map((op) => (
                    <option key={op} value={op}>
                      {FIELD_OP_LABELS[op]}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Value" htmlFor="value">
                <Input
                  id="value"
                  name="value"
                  list="field-values"
                  autoComplete="off"
                  defaultValue={filter?.value ?? ''}
                />
              </Field>
              <datalist id="field-values">
                {values.map((value) => (
                  <option key={value} value={value} />
                ))}
              </datalist>
              <div className="flex items-center gap-3">
                <Button type="submit" variant="secondary">
                  Show
                </Button>
                {filter && (
                  <Link
                    to={`/projects/${projectId}/results`}
                    className="text-sm text-indigo-700 hover:underline"
                  >
                    All tasks
                  </Link>
                )}
              </div>
            </Form>
          )}
          {found.results.answers === 0 ? (
            <EmptyState title={filter ? 'No answers to such tasks' : 'No accepted answers yet'}>
              {filter
                ? 'No task that fits has an accepted answer.'
                : 'Results appear once answers are accepted.'}
            </EmptyState>
          ) : (
            <Results {...found} />
          )}
        </>
      )}
    </div>
  );
}
