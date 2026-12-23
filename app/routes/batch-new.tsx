import { useState } from 'react';
import { data, Form, Link, useNavigation } from 'react-router';

import { AudienceFields } from '~/components/audience-fields';
import { useInDemo } from '~/components/demo';
import { DuplicateQuestion, PartlyCompared } from '~/components/duplicate-question';
import { noImplicitSubmit } from '~/components/no-implicit-submit';
import { PictureUploads } from '~/components/picture-uploads';
import { Alert, Button, Card, Field, Input } from '~/components/ui';
import { readAudience } from '~/domain/audience';
import { duplicateNote, parseDuplicateChoice, type DuplicateReport } from '~/domain/duplicates';
import { MAX_UPLOAD_BYTES, type ImportError } from '~/domain/import';
import { savedColumns } from '~/domain/model-columns';
import { DEMO_IMPORT_BYTES, DEMO_IMPORT_ROWS } from '~/domain/public-demo';
import { requiredFields } from '~/domain/task-schema';
import { fileNote } from '~/domain/template';
import { requireUser } from '~/lib/auth.server';
import { redirectWithFlash } from '~/lib/flash.server';
import { readBoundedForm } from '~/lib/upload.server';
import { audienceOptions } from '~/models/audience.server';
import { followTaskHashes } from '~/models/duplicates.server';
import { takesFiles } from '~/models/files.server';
import { importFile } from '~/models/import.server';
import { projectSchema, requireProject } from '~/models/projects.server';

import type { Route } from './+types/batch-new';

type ActionResult = {
  error?: string;
  errors?: ImportError[];
  /** problems beyond the listed ones */
  more?: number;
  unit?: 'line' | 'item';
  validRows?: number;
  /** rows that are there already: the page asks what to do with them */
  duplicates?: DuplicateReport;
};

export function meta() {
  return [{ title: 'Import tasks · Labeling Portal' }];
}

export async function loader({ request, params }: Route.LoaderArgs) {
  const current = await requireUser(request);
  const project = await requireProject(current, params.projectId, 'manageProjects');
  const schema = projectSchema(project);
  return {
    projectId: project.id,
    fields: requiredFields(schema),
    about: fileNote(schema),
    models: savedColumns(project),
    takesFiles: takesFiles(schema),
    audience: await audienceOptions(project),
    // null once every task can be compared with the rows of a file
    compared: await followTaskHashes(project),
  };
}

/**
 * Wires the upload to the reader in `domain/import.ts` and stores what it
 * returns. A file is imported completely or not at all. Rows that are there
 * already stop it once, and the page asks; the answer comes with the same
 * form, sent again.
 */
export async function action({ request, params }: Route.ActionArgs) {
  const current = await requireUser(request);
  // who may import is checked here first, before the body is read, and again
  // by `importFile`, which the API calls too
  await requireProject(current, params.projectId, 'manageProjects');
  const form = await readBoundedForm(request, MAX_UPLOAD_BYTES);
  if (form === 'too_large') {
    return data<ActionResult>({ error: 'Files can be at most 5 MB.' }, { status: 413 });
  }
  const file = form.get('file');
  if (!(file instanceof File) || file.size === 0) {
    return data<ActionResult>(
      { error: 'Choose a CSV, TSV, JSON or JSON Lines file to upload.' },
      { status: 400 },
    );
  }
  const audience = readAudience(form);
  if (!audience.ok) return data<ActionResult>({ error: audience.error }, { status: 400 });
  const result = await importFile(current, params.projectId, {
    bytes: new Uint8Array(await file.arrayBuffer()),
    filename: file.name,
    name: String(form.get('name') ?? ''),
    qualification: form.get('qualification') === 'on',
    audience: audience.choice,
    duplicates: parseDuplicateChoice(form.get('duplicates')) ?? 'stop',
    uploads: String(form.get('uploads') ?? '')
      .split(' ')
      .filter(Boolean),
  });
  if (!result.ok) {
    const { status, ...body } = result;
    return data<ActionResult>(body, { status });
  }
  const { models } = result;
  const about = !models
    ? ''
    : models.unnamed === 0
      ? ` Annotators and reviewers do not see ${models.columns.a} and ${models.columns.b}.`
      : ` ${models.unnamed} ${models.unnamed === 1 ? 'row of the file does' : 'rows of the file do'} not say in ${models.columns.a} and ${models.columns.b} which models wrote the two sides, so the results by model leave ${models.unnamed === 1 ? 'it' : 'them'} out. Annotators and reviewers do not see the two columns.`;
  return redirectWithFlash(
    request,
    `/projects/${params.projectId}/batches/${result.batch.id}`,
    `Imported ${result.tasks} ${result.tasks === 1 ? 'task' : 'tasks'}.${duplicateNote(result.duplicates)}${
      result.unusedFiles
        ? ` Left out, because no row names them: ${result.unusedFiles} file${result.unusedFiles === 1 ? '' : 's'} of the upload.`
        : ''
    }${about}`,
  );
}

export default function NewBatch({ loaderData, actionData }: Route.ComponentProps) {
  const { projectId, fields, about, compared, models } = loaderData;
  const navigation = useNavigation();
  const [sending, setSending] = useState(false);
  const result = actionData as ActionResult | undefined;
  // the question is about one file: with another one it is asked again
  const [settled, setSettled] = useState<ActionResult | undefined>();
  const question = result === settled ? undefined : result?.duplicates;
  const outdated = () => setSettled(result);
  const busy = navigation.state === 'submitting';
  const most = useInDemo()
    ? `${DEMO_IMPORT_ROWS} rows and ${DEMO_IMPORT_BYTES / 1024} KB in this demo`
    : '5,000 rows and 5 MB';
  const more = result?.more ?? 0;
  const problems = (result?.errors?.length ?? 0) + more;

  return (
    <div className="grid gap-6 lg:grid-cols-3">
      <Form
        method="post"
        encType="multipart/form-data"
        className="min-w-0 space-y-4 lg:col-span-2"
        // while the question is open, Enter in a field does not answer it
        onKeyDown={question ? noImplicitSubmit : undefined}
      >
        {result?.error && !result.duplicates && <Alert>{result.error}</Alert>}
        {compared && <PartlyCompared {...compared} />}
        {result?.errors && result.errors.length > 0 && (
          <div className="rounded-md bg-white p-4 text-sm ring-1 ring-rose-200">
            <p className="mb-2 font-medium text-rose-700">
              {problems} problem{problems === 1 ? '' : 's'}
              {result.validRows
                ? `, ${result.validRows === 1 ? '1 row is' : `${result.validRows} rows are`} fine`
                : ''}
            </p>
            <ul className="max-h-60 space-y-1 overflow-y-auto font-mono text-xs">
              {result.errors.map((e, i) => (
                <li key={i}>
                  {e.line > 0 && (
                    <span className="text-slate-500">
                      {result.unit ?? 'line'} {e.line}:{' '}
                    </span>
                  )}
                  {e.message}
                </li>
              ))}
              {more > 0 && <li className="text-slate-500">and {more} more</li>}
            </ul>
          </div>
        )}
        <Field
          label="File"
          htmlFor="file"
          hint={`CSV or TSV with a header row, JSON Lines (.jsonl), or a JSON array (.json). Up to ${most}.`}
        >
          <input
            id="file"
            name="file"
            type="file"
            accept=".csv,.tsv,.jsonl,.ndjson,.json,text/csv,text/tab-separated-values,application/json,application/x-ndjson"
            className="block w-full text-sm"
            required
            onChange={outdated}
          />
        </Field>
        {loaderData.takesFiles && (
          <PictureUploads
            projectId={projectId}
            used={result?.error !== undefined}
            onBusy={setSending}
          />
        )}
        <Field label="Batch name" htmlFor="name" hint="Defaults to the file name.">
          <Input id="name" name="name" />
        </Field>
        <label className="flex items-center gap-2 text-sm text-slate-700">
          <input type="checkbox" name="qualification" onChange={outdated} />
          This batch is the qualification test (every row needs a <code>_gold</code> answer)
        </label>
        <AudienceFields options={loaderData.audience} />
        {question ? (
          <DuplicateQuestion
            report={question}
            projectId={projectId}
            busy={busy || sending}
            onStop={outdated}
          />
        ) : (
          <div className="flex gap-2">
            <Button type="submit" disabled={busy || sending}>
              {busy ? 'Importing…' : sending ? 'Waiting for the pictures…' : 'Import'}
            </Button>
            <Link to={`/projects/${projectId}/batches`}>
              <Button type="button" variant="secondary">
                Cancel
              </Button>
            </Link>
          </div>
        )}
      </Form>
      <Card className="h-fit text-sm text-slate-600">
        <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-slate-500">
          File format
        </h2>
        <p>Every row needs these fields:</p>
        <ul className="my-2 list-disc pl-5 font-mono text-xs">
          {fields.map((f) => (
            <li key={f}>{f}</li>
          ))}
        </ul>
        {about && <p className="mb-2">{about}</p>}
        {loaderData.takesFiles && (
          <p className="mb-2">
            A picture is an address, or the name of a file: one you send along, or one this project
            has already. When you zip a folder, the name without the folder will do.
          </p>
        )}
        <p>
          An optional <code className="font-mono">id</code> column is kept as the task&apos;s
          external id and included in exports. Other columns are stored with the task.
        </p>
        {models && (
          <p className="mt-2">
            <code className="font-mono break-words">{models.a}</code> and{' '}
            <code className="font-mono break-words">{models.b}</code> say which model wrote each
            side. They are kept for the results and hidden from annotators and reviewers. Any other
            column with a model&apos;s name in it is not hidden.
          </p>
        )}
        <p className="mt-2">
          Add a <code className="font-mono">_gold</code> column with the correct answer to make a
          row a gold task.
        </p>
        <p className="mt-2">
          Examples to learn from are not imported here but under{' '}
          <Link
            to={`/projects/${projectId}/practice-tasks`}
            className="text-indigo-700 hover:underline"
          >
            practice tasks
          </Link>
          .
        </p>
        <p className="mt-2">
          A file is imported completely or not at all. One row with a problem stops the import, and
          the problems are listed with their lines.
        </p>
        {fields.length > 0 && (
          <p className="mt-2">
            If rows are in the project already, or in the file twice, you are asked whether to leave
            them out. What counts is{' '}
            {fields.length === 1 ? 'the field above' : 'the fields above, all of them'}; upper and
            lower case, spaces and other columns do not. Rows with a gold answer and qualification
            questions are not compared.
          </p>
        )}
        <p className="mt-2">
          A JSON Lines or CSV export of this portal can be imported too: each task comes back with
          its data, and its consensus answer as the gold answer.
        </p>
        <p className="mt-3 flex gap-3">
          <a
            href={`/projects/${projectId}/example?format=csv`}
            className="text-indigo-700 hover:underline"
          >
            Example CSV
          </a>
          <a
            href={`/projects/${projectId}/example?format=jsonl`}
            className="text-indigo-700 hover:underline"
          >
            Example JSONL
          </a>
        </p>
      </Card>
    </div>
  );
}
