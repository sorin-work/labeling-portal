import { data, Form, Link, useNavigation } from 'react-router';

import { PracticeImportForm, type PracticeImportProblem } from '~/components/practice/import-form';
import { PracticePayForm } from '~/components/practice/pay-form';
import { Alert, Badge, Button, Card, EmptyState } from '~/components/ui';
import { MAX_UPLOAD_BYTES } from '~/domain/import';
import {
  describeFirstTries,
  describePractice,
  MIN_TRIED,
  mostGetItWrong,
  type NotReady,
} from '~/domain/practice';
import { requiredFields } from '~/domain/task-schema';
import { requireUser } from '~/lib/auth.server';
import { redirectWithFlash } from '~/lib/flash.server';
import { formatDate } from '~/lib/format';
import { badRequest, notFound } from '~/lib/http';
import { wakeJobs } from '~/lib/jobs.server';
import { projectTitle } from '~/lib/meta';
import { readBoundedForm } from '~/lib/upload.server';
import { takesFiles } from '~/models/files.server';
import { importPractice } from '~/models/practice-make.server';
import { practiceReport, setPracticePaid, setPracticeRemoved } from '~/models/practice.server';
import { projectSchema, requireProject } from '~/models/projects.server';

import type { Route } from './+types/practice-tasks';

export function meta({ matches }: Route.MetaArgs) {
  return projectTitle(matches, 'Practice tasks');
}

export async function loader({ request, params }: Route.LoaderArgs) {
  const current = await requireUser(request);
  const project = await requireProject(current, params.projectId, 'manageProjects');
  const schema = projectSchema(project);
  return {
    projectId: project.id,
    archived: project.status === 'ARCHIVED',
    fields: requiredFields(schema),
    takesFiles: takesFiles(schema),
    paid: project.practicePaid,
    rate: { payMode: project.payMode, rateCents: project.rateCents },
    ...(await practiceReport(project)),
  };
}

type Result = { error?: string; problem?: PracticeImportProblem };

export async function action({ request, params }: Route.ActionArgs) {
  const current = await requireUser(request);
  const project = await requireProject(current, params.projectId, 'manageProjects');
  const form = await readBoundedForm(request, MAX_UPLOAD_BYTES);
  if (form === 'too_large') {
    const problem = { error: 'Files can be at most 5 MB.' };
    return data<Result>({ problem }, { status: 413 });
  }
  const here = `/projects/${project.id}/practice-tasks`;
  switch (form.get('intent')) {
    case 'import': {
      const file = form.get('file');
      if (!(file instanceof File) || file.size === 0) {
        const problem = { error: 'Choose a CSV, TSV, JSON or JSON Lines file to upload.' };
        return data<Result>({ problem }, { status: 400 });
      }
      const result = await importPractice(current, project, {
        bytes: new Uint8Array(await file.arrayBuffer()),
        filename: file.name,
        uploads: String(form.get('uploads') ?? '')
          .split(' ')
          .filter(Boolean),
      });
      if (!result.ok) {
        const { status, error, errors, more, unit } = result;
        return data<Result>({ problem: { error, errors, more, unit } }, { status });
      }
      return redirectWithFlash(
        request,
        here,
        `Added ${result.tasks} practice task${result.tasks === 1 ? '' : 's'}.`,
      );
    }
    case 'pay': {
      const paid = form.get('paid') === 'on';
      await setPracticePaid(project, current.user.id, paid);
      return redirectWithFlash(
        request,
        here,
        paid ? 'First tries are paid from now on.' : 'Practice is not paid.',
      );
    }
    case 'remove':
    case 'restore': {
      const removed = form.get('intent') === 'remove';
      const id = String(form.get('id') ?? '');
      const done = await setPracticeRemoved(project, id, current.user.id, removed);
      if (!done.ok) {
        if (done.status === 404) throw notFound(done.error);
        return data<Result>({ error: done.error }, { status: done.status });
      }
      if (done.deleted) wakeJobs();
      return redirectWithFlash(
        request,
        here,
        !removed
          ? 'The practice task is back.'
          : done.deleted
            ? 'The practice task is deleted.'
            : 'The practice task is taken out. What people answered is kept.',
      );
    }
    default:
      throw badRequest('Unknown action');
  }
}

const STATES: Record<NotReady, { label: string; tone: 'slate' | 'amber' }> = {
  removed: { label: 'Taken out', tone: 'slate' },
  no_explanation: { label: 'Needs an explanation', tone: 'amber' },
  does_not_fit: { label: 'Answer does not fit the schema', tone: 'amber' },
};

const versionName = (version: number | null) =>
  version === null ? 'before there were instructions' : `version ${version}`;

type Task = Route.ComponentProps['loaderData']['tasks'][number];

function TaskItem({ task, projectId, busy }: { task: Task; projectId: string; busy: boolean }) {
  const { notReady, position } = task;
  const removed = notReady === 'removed';
  return (
    <li className="space-y-1 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <Link
          to={`/projects/${projectId}/practice-tasks/${task.id}`}
          className="font-medium text-indigo-700 hover:underline"
        >
          Practice task {position}
        </Link>
        {notReady && <Badge tone={STATES[notReady].tone}>{STATES[notReady].label}</Badge>}
        {mostGetItWrong(task) && <Badge tone="rose">Most get it wrong</Badge>}
        <Form method="post" className="ml-auto">
          <input type="hidden" name="id" value={task.id} />
          <Button
            name="intent"
            value={removed ? 'restore' : 'remove'}
            variant="ghost"
            className="py-1"
            disabled={busy}
            aria-label={`${removed ? 'Bring back' : 'Take out'} practice task ${position}`}
          >
            {removed ? 'Bring back' : 'Take out'}
          </Button>
        </Form>
      </div>
      <p className="line-clamp-2 break-words text-slate-700">{task.preview}</p>
      <p className="line-clamp-2 break-words text-slate-500">Right answer: {task.answer}</p>
      <p className="text-slate-600">
        {describeFirstTries(task)}
        {task.byVersion.length === 1 &&
          `, with the instructions as in ${versionName(task.byVersion[0].version)}`}
      </p>
      {task.byVersion.length > 1 && (
        <ul className="list-disc pl-5 text-slate-600">
          {task.byVersion.map((of) => (
            <li key={of.version ?? 0}>
              Instructions {versionName(of.version)}: {describeFirstTries(of)}
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

const heading = 'mb-2 text-sm font-semibold uppercase tracking-wide text-slate-500';

export default function PracticeTasks({ loaderData, actionData }: Route.ComponentProps) {
  const { projectId, tasks, people, of, archived } = loaderData;
  const result = actionData as Result | undefined;
  const busy = useNavigation().state !== 'idle';
  const waiting = tasks.filter((t) => t.notReady && t.notReady !== 'removed').length;
  // what people stumble over first, then in the order of the round
  const hard = tasks.filter((t) => t.notReady !== 'removed' && mostGetItWrong(t));
  return (
    <div className="space-y-6">
      <div>
        <Link
          to={`/projects/${projectId}/settings`}
          className="text-sm text-indigo-700 hover:underline"
        >
          Back to the settings
        </Link>
        <div className="mt-1 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg font-semibold">Practice tasks</h2>
          <Link to={`/projects/${projectId}/practice`} className="text-sm text-indigo-700">
            See them as people do
          </Link>
        </div>
        <p className="mt-1 max-w-prose text-sm text-slate-600">
          Examples to learn from. After an answer people see what was right, what was not and your
          explanation. Practice is in no quality number, no export and no progress, and a gold task
          can never be practice as well.
        </p>
      </div>
      {result?.error && <Alert>{result.error}</Alert>}
      {waiting > 0 && (
        <Alert tone="info">
          {waiting === 1 ? 'One practice task is' : `${waiting} practice tasks are`} not shown to
          people yet. Open {waiting === 1 ? 'it' : 'them'} to write what is missing.
        </Alert>
      )}
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="min-w-0 space-y-6 lg:col-span-2">
          <Card>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold uppercase tracking-wide text-slate-500">
                The round
              </h3>
              {!archived && (
                <Link
                  to={`/projects/${projectId}/practice-tasks/new`}
                  className="text-sm font-medium text-indigo-700 hover:underline"
                >
                  Write one by hand
                </Link>
              )}
            </div>
            {hard.length > 0 && (
              <p className="mt-2 text-sm text-slate-700">
                Most people get{' '}
                {hard.map((task, i) => (
                  <span key={task.id}>
                    {i > 0 && (i === hard.length - 1 ? ' and ' : ', ')}
                    <Link
                      to={`/projects/${projectId}/practice-tasks/${task.id}`}
                      className="text-indigo-700 hover:underline"
                    >
                      practice task {task.position}
                    </Link>
                  </span>
                ))}{' '}
                wrong at first. The instructions may not say enough about{' '}
                {hard.length === 1 ? 'it' : 'them'}.
              </p>
            )}
            {tasks.length === 0 ? (
              <div className="mt-3">
                <EmptyState title="No practice tasks yet">
                  Import a file, write one by hand, or pick finished tasks in the task table and use
                  them for practice.
                </EmptyState>
              </div>
            ) : (
              <ol className="mt-1 divide-y divide-slate-100 text-sm">
                {tasks.map((task) => (
                  <TaskItem key={task.id} task={task} projectId={projectId} busy={busy} />
                ))}
              </ol>
            )}
          </Card>
          <Card>
            <h3 className={heading}>Who practised</h3>
            {people.length === 0 ? (
              <p className="text-sm text-slate-600">Nobody has practised yet.</p>
            ) : (
              <ul className="divide-y divide-slate-100 text-sm">
                {people.map((person) => (
                  <li key={person.userId} className="flex flex-wrap justify-between gap-x-4 py-2">
                    <span className="min-w-0 break-words font-medium">{person.name}</span>
                    <span className="text-slate-600">
                      {describePractice({ ...person, of })}, last on {formatDate(person.lastAt)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            <p className="mt-2 text-xs text-slate-500">
              Only the first try counts here. A task is called out once {MIN_TRIED} people have
              tried it. Managers who try the round are not in these numbers.
            </p>
          </Card>
        </div>
        <div className="min-w-0 space-y-6">
          {!archived && (
            <Card>
              <h3 className={heading}>Import practice tasks</h3>
              <PracticeImportForm
                projectId={projectId}
                fields={loaderData.fields}
                takesFiles={loaderData.takesFiles}
                busy={busy}
                problem={result?.problem}
              />
            </Card>
          )}
          <Card>
            <h3 className={heading}>Pay</h3>
            <PracticePayForm paid={loaderData.paid} rate={loaderData.rate} busy={busy} />
          </Card>
        </div>
      </div>
    </div>
  );
}
