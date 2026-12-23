import { useState } from 'react';
import { data, Form, Link, useNavigation } from 'react-router';

import { ExplanationField, RightAnswerField } from '~/components/practice/fields';
import { Alert, Button, Card, Field } from '~/components/ui';
import { parseAnswerJson, type Answer } from '~/domain/answers';
import { parseImport } from '~/domain/import';
import { imageFields, requiredFields } from '~/domain/task-schema';
import { requireUser } from '~/lib/auth.server';
import { internalImageHosts } from '~/lib/env.server';
import { redirectWithFlash } from '~/lib/flash.server';
import { projectTitle } from '~/lib/meta';
import { writePractice } from '~/models/practice-make.server';
import { projectSchema, requireProject } from '~/models/projects.server';

import type { Route } from './+types/practice-task-new';

export function meta({ matches }: Route.MetaArgs) {
  return projectTitle(matches, 'New practice task');
}

export async function loader({ request, params }: Route.LoaderArgs) {
  const current = await requireUser(request);
  const project = await requireProject(current, params.projectId, 'manageProjects');
  return {
    projectId: project.id,
    schema: projectSchema(project),
    internalImageHosts: internalImageHosts(),
  };
}

export async function action({ request, params }: Route.ActionArgs) {
  const current = await requireUser(request);
  const project = await requireProject(current, params.projectId, 'manageProjects');
  const form = await request.formData();
  const fields = requiredFields(projectSchema(project));
  const written = await writePractice(current, project, {
    data: Object.fromEntries(fields.map((f) => [f, String(form.get(`field:${f}`) ?? '')])),
    answer: parseAnswerJson(form.get('answer')),
    explanation: String(form.get('explanation') ?? ''),
  });
  if (!written.ok) return data({ error: written.error }, { status: written.status });
  return redirectWithFlash(
    request,
    `/projects/${project.id}/practice-tasks`,
    'Added the practice task.',
  );
}

/**
 * Two steps on one page: what the task shows, then the answer on it. Other
 * words would leave marks in the wrong place, so changing the task starts the
 * answer again.
 */
export default function NewPracticeTask({ loaderData, actionData }: Route.ComponentProps) {
  const { projectId, schema, internalImageHosts } = loaderData;
  const fields = requiredFields(schema);
  const pictures = imageFields(schema);
  const [texts, setTexts] = useState<Record<string, string>>({});
  const [shown, setShown] = useState<Record<string, unknown> | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [answer, setAnswer] = useState<Answer | null>(null);
  const busy = useNavigation().state !== 'idle';

  const show = () => {
    // read as an import reads it, so a conversation is a list from here on
    const read = parseImport(JSON.stringify(texts), 'JSONL', schema, { internalImageHosts });
    const row = read.rows.at(0);
    setProblem(row ? null : `${read.errors.at(0)?.message ?? 'This cannot be read'}.`);
    setShown(row?.data ?? null);
    setAnswer(null);
  };
  return (
    <div className="space-y-6">
      <div>
        <Link
          to={`/projects/${projectId}/practice-tasks`}
          className="text-sm text-indigo-700 hover:underline"
        >
          Back to the practice tasks
        </Link>
        <h2 className="mt-1 text-lg font-semibold">New practice task</h2>
      </div>
      {actionData?.error && <Alert>{actionData.error}</Alert>}
      {problem && <Alert>{problem}</Alert>}
      <Form method="post" className="space-y-6">
        <Card className="space-y-4">
          <h3 className="text-sm font-semibold uppercase tracking-wide text-slate-500">
            What the task shows
          </h3>
          {fields.map((field) => (
            <Field
              key={field}
              label={field}
              htmlFor={`field-${field}`}
              hint={
                schema.kind === 'conversation'
                  ? 'The conversation as JSON, like in an import: [{"role": "user", "text": "Hello"}, {"role": "assistant", "text": "Hi"}]'
                  : pictures.includes(field)
                    ? 'The address of a picture. For one from your computer, import a file with the picture beside it.'
                    : undefined
              }
            >
              <textarea
                id={`field-${field}`}
                name={`field:${field}`}
                rows={pictures.includes(field) ? 1 : 4}
                required
                value={texts[field] ?? ''}
                onChange={(event) => {
                  setTexts({ ...texts, [field]: event.target.value });
                  setShown(null);
                  setAnswer(null);
                }}
                className="block w-full rounded-md border-0 px-3 py-2 text-sm shadow-sm ring-1 ring-slate-300 focus:ring-2 focus:ring-indigo-600"
              />
            </Field>
          ))}
          {!shown && (
            <Button type="button" variant="secondary" onClick={show}>
              Go on to the right answer
            </Button>
          )}
        </Card>
        {shown && (
          <>
            <Card className="min-w-0">
              <h3 className="mb-3 text-sm font-semibold uppercase tracking-wide text-slate-500">
                Right answer
              </h3>
              <RightAnswerField
                schema={schema}
                data={shown}
                value={answer}
                onChange={setAnswer}
                viewKey="new-practice-task"
              />
            </Card>
            <Card className="space-y-4">
              <ExplanationField />
              <Button disabled={busy || !answer}>Add the practice task</Button>
            </Card>
          </>
        )}
      </Form>
    </div>
  );
}
