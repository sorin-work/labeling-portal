import { useState } from 'react';
import { data, Form, Link, useNavigation } from 'react-router';

import { ExplanationField, RightAnswerField } from '~/components/practice/fields';
import { Alert, Button, Card } from '~/components/ui';
import { parseAnswerJson, type Answer } from '~/domain/answers';
import { notReady } from '~/domain/practice';
import { requireUser } from '~/lib/auth.server';
import { redirectWithFlash } from '~/lib/flash.server';
import { badRequest, notFound } from '~/lib/http';
import { projectTitle } from '~/lib/meta';
import { pageTaskData } from '~/models/files.server';
import { editPractice, practiceTask } from '~/models/practice.server';
import { projectSchema, requireProject } from '~/models/projects.server';

import type { Route } from './+types/practice-task';

export function meta({ matches }: Route.MetaArgs) {
  return projectTitle(matches, 'Practice task');
}

/** For managers only: this page has the right answer on it from the start. */
export async function loader({ request, params }: Route.LoaderArgs) {
  const current = await requireUser(request);
  const project = await requireProject(current, params.projectId, 'manageProjects');
  const task = await practiceTask(project.id, params.practiceId);
  if (!task) throw notFound('Practice task not found');
  const schema = projectSchema(project);
  const missing = notReady(schema, task);
  return {
    projectId: project.id,
    schema,
    missing,
    task: {
      id: task.id,
      position: task.position,
      data: await pageTaskData(current.user.id, project, task),
      // one that does not fit any more cannot be shown on the task
      answer: missing === 'does_not_fit' ? null : (task.answer as Answer),
      explanation: task.explanation,
    },
  };
}

export async function action({ request, params }: Route.ActionArgs) {
  const current = await requireUser(request);
  const project = await requireProject(current, params.projectId, 'manageProjects');
  if (project.status === 'ARCHIVED') throw badRequest('Archived projects cannot be changed.');
  const form = await request.formData();
  const saved = await editPractice(project, params.practiceId, current.user.id, {
    answer: parseAnswerJson(form.get('answer')),
    explanation: form.get('explanation'),
  });
  if (!saved.ok) {
    if (saved.status === 404) throw notFound(saved.error);
    return data({ error: saved.error }, { status: saved.status });
  }
  return redirectWithFlash(request, `/projects/${project.id}/practice-tasks`, 'Saved.');
}

export default function PracticeTaskPage({ loaderData, actionData }: Route.ComponentProps) {
  const { projectId, schema, task, missing } = loaderData;
  const [answer, setAnswer] = useState<Answer | null>(task.answer);
  const busy = useNavigation().state !== 'idle';
  return (
    <div className="space-y-6">
      <div>
        <Link
          to={`/projects/${projectId}/practice-tasks`}
          className="text-sm text-indigo-700 hover:underline"
        >
          Back to the practice tasks
        </Link>
        <h2 className="mt-1 text-lg font-semibold">Practice task {task.position}</h2>
      </div>
      {actionData?.error && <Alert>{actionData.error}</Alert>}
      {missing === 'removed' && (
        <Alert tone="info">This one is taken out, so people do not get it.</Alert>
      )}
      {missing === 'no_explanation' && (
        <Alert tone="info">
          People get this task once you have written why the answer is right.
        </Alert>
      )}
      {missing === 'does_not_fit' && (
        <Alert>
          The schema of the project was changed, and the right answer from before does not fit it.
          People do not get this task until you give another one.
        </Alert>
      )}
      <Form method="post" className="space-y-6">
        <Card className="min-w-0">
          <h3 className="mb-3 text-sm font-semibold uppercase tracking-wide text-slate-500">
            Right answer
          </h3>
          <RightAnswerField
            schema={schema}
            data={task.data}
            value={answer}
            onChange={setAnswer}
            viewKey={`${task.id}:edit`}
          />
        </Card>
        <Card className="space-y-4">
          <ExplanationField defaultValue={task.explanation} />
          <p className="text-sm text-slate-600">
            With another right answer, what people said before is held against the new one. Pay does
            not change.
          </p>
          <Button disabled={busy || !answer}>Save</Button>
        </Card>
      </Form>
    </div>
  );
}
