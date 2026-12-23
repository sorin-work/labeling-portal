import { randomUUID } from 'node:crypto';

import { useEffect, useRef, useState } from 'react';
import { data, Form, Link, useNavigation } from 'react-router';

import { DuplicateQuestion } from '~/components/duplicate-question';
import { MovePreviewPanel } from '~/components/move-preview';
import { noImplicitSubmit } from '~/components/no-implicit-submit';
import { PictureUploads } from '~/components/picture-uploads';
import { Alert, Button, Card, Field, Input, PageHeader } from '~/components/ui';
import { duplicateNote, parseDuplicateChoice } from '~/domain/duplicates';
import { MAX_MOVE_UPLOAD, plural, type Ask } from '~/domain/moving/common';
import { requireRole } from '~/lib/auth.server';
import { redirectWithFlash } from '~/lib/flash.server';
import { KIND_NAMES } from '~/lib/format';
import { readBoundedForm } from '~/lib/upload.server';
import { takesFiles } from '~/models/files.server';
import {
  movedNote,
  moveProjectOnly,
  moveWork,
  previewMove,
  type MoveFailure,
  type MoveInput,
  type MovePreview,
} from '~/models/move.server';
import { listProjects, projectSchema, requireProject } from '~/models/projects.server';

import type { Route } from './+types/project-move';

const MANAGERS = ['ADMIN', 'PROJECT_MANAGER'] as const;

type ActionResult = Partial<Omit<MoveFailure, 'ok' | 'status'>> & {
  preview?: MovePreview;
  /** the preview is another one than the one that was agreed to */
  changed?: boolean;
  /** a project was made for the pictures; the work is still to come */
  created?: { id: string; name: string };
};

export function meta() {
  return [{ title: 'Move work over · Labeling Portal' }];
}

export async function loader({ request }: Route.LoaderArgs) {
  const current = await requireRole(request, [...MANAGERS]);
  const wanted = new URL(request.url).searchParams.get('project');
  const project = wanted ? await requireProject(current, wanted, 'manageProjects') : null;
  const projects = (await listProjects(current)).filter((one) => one.status !== 'ARCHIVED');
  return {
    projects: projects.map(({ id, name, kind }) => ({ id, name, kind: KIND_NAMES[kind] })),
    target: project && project.status !== 'ARCHIVED' ? project.id : '',
    takesFiles: project !== null && takesFiles(projectSchema(project)),
    once: randomUUID(),
  };
}

/** Names on lines of their own, or with commas between them. */
function list(form: FormData, name: string): string[] {
  return String(form.get(name) ?? '')
    .split(/[\n,]/)
    .map((item) => item.trim())
    .filter(Boolean)
    .slice(0, 1000);
}

function readInput(form: FormData, file: File, bytes: Uint8Array): MoveInput {
  const text = (name: string) => String(form.get(name) ?? '').trim();
  const [width, height] = [Number(text('width')), Number(text('height'))];
  const as = text('as');
  return {
    bytes,
    filename: file.name,
    projectId: text('project') || null,
    projectName: text('projectName'),
    as: as === 'suggestion' || as === 'gold' ? as : 'done',
    review: form.get('review') === 'on',
    open: text('open') === 'leave' ? 'leave' : 'keep',
    blank: text('blank') === 'nothing' ? 'nothing' : 'open',
    pictures: text('pictures').slice(0, 2000),
    uploads: text('uploads').split(' ').filter(Boolean),
    duplicates: parseDuplicateChoice(form.get('duplicates')) ?? 'stop',
    once: text('once').slice(0, 64),
    plan: text('plan') || undefined,
    content: text('content') || undefined,
    label: text('label') || undefined,
    labelNames: list(form, 'labelNames'),
    moreLabels: list(form, 'moreLabels'),
    size: width > 0 && height > 0 ? { width, height } : null,
  };
}

/**
 * The same form is posted twice: once to look at the file, and once more to
 * move the work over. The server keeps nothing in between.
 */
export async function action({ request }: Route.ActionArgs) {
  const current = await requireRole(request, [...MANAGERS]);
  const form = await readBoundedForm(request, MAX_MOVE_UPLOAD);
  if (form === 'too_large') {
    return data<ActionResult>({ error: 'Files can be at most 20 MB.' }, { status: 413 });
  }
  const file = form.get('file');
  if (!(file instanceof File) || file.size === 0) {
    return data<ActionResult>({ error: 'Choose the file to move over.' }, { status: 400 });
  }
  const input = readInput(form, file, new Uint8Array(await file.arrayBuffer()));
  const refuse = ({ ok: _, status, ...body }: MoveFailure) => data<ActionResult>(body, { status });

  if (form.get('intent') === 'move-read') {
    const result = await previewMove(current, input);
    return result.ok ? data<ActionResult>({ preview: result.preview }) : refuse(result);
  }
  if (form.get('intent') === 'move-project') {
    const result = await moveProjectOnly(current, input);
    if (!result.ok) return refuse(result);
    const { id, name } = result.project;
    return data<ActionResult>({ created: { id, name } });
  }
  const result = await moveWork(current, input, String(form.get('seen') ?? ''));
  if (result.ok === 'look_again') {
    return data<ActionResult>({ preview: result.preview, changed: true }, { status: 409 });
  }
  if (!result.ok) return refuse(result);
  return redirectWithFlash(
    request,
    `/projects/${result.projectId}/batches/${result.batchId}`,
    `${result.created ? 'Created the project and moved' : 'Moved'} ${plural(result.tasks, 'task')} over.${movedNote(input.as, input.review, result.answered)}${duplicateNote(result.duplicates)}${result.created ? ' The project is a draft: look at its settings before you start it.' : ''}`,
  );
}

const AS = [
  {
    value: 'done',
    label: 'Finished work',
    hint: 'The answers count as results and are in every export. They count for nobody’s pay, speed or scores.',
  },
  {
    value: 'suggestion',
    label: 'Suggestions',
    hint: 'Annotators see them as a start and hand in their own answer.',
  },
  {
    value: 'gold',
    label: 'Gold',
    hint: 'Tasks with a known answer, to measure how well people label.',
  },
];

const textarea =
  'block w-full rounded-md border-0 px-3 py-2 text-sm shadow-sm ring-1 ring-slate-300 focus:ring-2 focus:ring-indigo-600';
const select = 'block w-full rounded-md border-0 py-2 pl-3 pr-8 text-sm ring-1 ring-slate-300';

export default function MoveWork({ loaderData, actionData }: Route.ComponentProps) {
  const { projects, once } = loaderData;
  const navigation = useNavigation();
  const result = actionData as ActionResult | undefined;
  const [target, setTarget] = useState(loaderData.target);
  const [as, setAs] = useState('done');
  const [fileName, setFileName] = useState('');
  const [asked, setAsked] = useState<Ask[]>([]);
  const [handled, setHandled] = useState<ActionResult | undefined>();
  // the last look at the file, and whether something was changed since
  const [preview, setPreview] = useState<MovePreview | null>(null);
  const [outdated, setOutdated] = useState(false);
  const [question, setQuestion] = useState<ActionResult['duplicates']>();
  const [sending, setSending] = useState(false);
  // pictures can only be sent into a project whose tasks show some
  const [picturesInto, setPicturesInto] = useState(loaderData.takesFiles ? loaderData.target : '');
  const heading = useRef<HTMLHeadingElement>(null);

  if (result !== handled) {
    setHandled(result);
    setQuestion(result?.duplicates);
    const asks = [...(result?.asks ?? []), ...(result?.preview?.asks ?? [])];
    setAsked((before) => [...new Set([...before, ...asks])]);
    if (result?.preview) {
      setPreview(result.preview);
      setOutdated(false);
      if (result.preview.canKeepPictures && result.preview.fields.length > 0) {
        setPicturesInto(target);
      }
    } else if (result?.error) setPreview(null);
    if (result?.created) {
      setTarget(result.created.id);
      setPicturesInto(result.created.id);
      setOutdated(true);
    }
  }
  const shownPreview = result?.preview;
  useEffect(() => {
    if (shownPreview) heading.current?.focus();
  }, [shownPreview]);

  const busy = navigation.state === 'submitting';
  const reading = busy && navigation.formData?.get('intent') === 'move-read';
  const changed = () => {
    setOutdated(true);
    setQuestion(undefined);
  };
  const columns = result?.columns ?? preview?.columns;
  const plans = preview?.plans;
  const ready = preview !== null && !outdated;
  const isNew = target === '';
  const tasks = preview ? preview.answered + preview.open : 0;
  const options =
    result?.created && !projects.some((one) => one.id === result.created?.id)
      ? [...projects, { ...result.created, kind: 'new' }]
      : projects;

  return (
    <div>
      <PageHeader
        title="Move work over"
        subtitle="Labels from another tool become tasks here with their answers. Nothing is created before you have seen what comes over."
      />
      <div className="grid gap-6 lg:grid-cols-3">
        <Form
          method="post"
          encType="multipart/form-data"
          className="min-w-0 space-y-5 lg:col-span-2"
          onKeyDown={noImplicitSubmit}
        >
          <input type="hidden" name="once" value={once} />
          <Field
            label="File"
            htmlFor="file"
            hint="The export of the other tool, up to 20 MB and 5,000 tasks. The file itself shows which tool it is from."
          >
            <input
              id="file"
              name="file"
              type="file"
              accept=".json,.jsonl,.ndjson,.csv,.tsv,.zip,.txt,.conll,.bio,.iob,.iob2"
              className="block w-full text-sm"
              required
              onChange={(event) => {
                setFileName(event.target.files?.[0]?.name ?? '');
                setPreview(null);
                setAsked([]);
                changed();
              }}
            />
          </Field>
          <Field label="Into" htmlFor="project">
            <select
              id="project"
              name="project"
              value={target}
              className={select}
              onChange={(event) => {
                setTarget(event.target.value);
                setPicturesInto('');
                changed();
              }}
            >
              <option value="">A new project</option>
              {options.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.name} ({project.kind.toLowerCase()})
                </option>
              ))}
            </select>
          </Field>
          <fieldset className="space-y-2 text-sm" onChange={changed}>
            <legend className="mb-1 font-medium text-slate-700">The answers become</legend>
            {AS.map((one) => (
              <div key={one.value} className="space-y-2">
                <label className="flex items-start gap-2">
                  <input
                    type="radio"
                    name="as"
                    value={one.value}
                    checked={as === one.value}
                    onChange={() => setAs(one.value)}
                    className="mt-1"
                  />
                  <span>
                    {one.label}
                    <span className="block text-xs text-slate-500">{one.hint}</span>
                  </span>
                </label>
                {one.value === 'done' && as === 'done' && (
                  <label className="flex items-start gap-2 pl-6">
                    <input type="checkbox" name="review" className="mt-1" />
                    <span>
                      A reviewer looks at each of them first
                      <span className="block text-xs text-slate-500">
                        They wait under Adjudication, where one keeps the answer or gives another.
                      </span>
                    </span>
                  </label>
                )}
              </div>
            ))}
          </fieldset>

          {columns && (
            <div className="grid gap-4 sm:grid-cols-2" onChange={changed}>
              {(['content', 'label'] as const).map((which) => (
                <Field
                  key={`${which}:${columns[which]}:${columns.all.join()}`}
                  label={
                    which === 'content'
                      ? 'Column with the text or picture'
                      : 'Column with the label'
                  }
                  htmlFor={which}
                >
                  <select id={which} name={which} defaultValue={columns[which]} className={select}>
                    {columns[which] === '' && <option value="">Choose one</option>}
                    {columns.all.map((name) => (
                      <option key={name}>{name}</option>
                    ))}
                  </select>
                </Field>
              ))}
            </div>
          )}
          {plans && (
            <Field
              label="Which question"
              htmlFor="plan"
              hint="A project asks one of these. For the others, move the same file over again into projects of their own."
            >
              <select
                key={plans.chosen}
                id="plan"
                name="plan"
                defaultValue={plans.chosen}
                className={select}
                onChange={changed}
              >
                {plans.all.map((plan) => (
                  <option key={plan.key} value={plan.key}>
                    {plan.label} ({plural(plan.tasks, 'task')})
                  </option>
                ))}
              </select>
            </Field>
          )}
          {asked.includes('names') && (
            <Field
              label="What the numbers stand for"
              htmlFor="labelNames"
              hint="The names of 0, 1, 2 and so on, in this order, one per line."
            >
              <textarea
                id="labelNames"
                name="labelNames"
                rows={4}
                className={textarea}
                onChange={changed}
              />
            </Field>
          )}
          {(asked.includes('labels') ||
            (isNew && preview !== null && preview.labels.length > 0)) && (
            <Field
              label="Further labels"
              htmlFor="moreLabels"
              hint="Labels that no answer in the file uses, one per line. The file does not say which there were."
            >
              <textarea
                id="moreLabels"
                name="moreLabels"
                rows={2}
                className={textarea}
                onChange={changed}
              />
            </Field>
          )}
          {asked.includes('size') && (
            <fieldset className="text-sm" onChange={changed}>
              <legend className="mb-1 font-medium text-slate-700">
                Size of the pictures the file says nothing about, in pixels
              </legend>
              <div className="flex items-center gap-2">
                <Input name="width" type="number" min={1} aria-label="Width" className="max-w-28" />
                ×
                <Input
                  name="height"
                  type="number"
                  min={1}
                  aria-label="Height"
                  className="max-w-28"
                />
              </div>
              <p className="mt-1 text-xs text-slate-500">
                Only right when all of them have the same size. Otherwise put the pictures into the
                zip{preview?.canKeepPictures ? ', or send them below' : ''}.
              </p>
            </fieldset>
          )}
          {(preview?.missingPictures ?? 0) > 0 || asked.includes('size') ? (
            <PictureQuestion
              preview={preview}
              isNew={isNew}
              canSend={picturesInto !== '' && picturesInto === target}
              onChange={changed}
            />
          ) : null}
          {result?.created && (
            <Alert tone="success">
              Created the project “{result.created.name}”. Send its pictures here, then look at the
              file again.
            </Alert>
          )}
          {picturesInto !== '' && picturesInto === target && (
            // a picture that is taken away changes what comes over
            <div onClick={changed}>
              <PictureUploads
                key={picturesInto}
                projectId={picturesInto}
                used={result?.error !== undefined}
                onBusy={(now) => {
                  setSending(now);
                  if (now) changed();
                }}
              />
            </div>
          )}

          {preview && (
            <MovePreviewPanel
              preview={preview}
              isNew={isNew}
              heading={heading}
              outdated={outdated}
              onChange={changed}
            />
          )}
          {preview && isNew && (
            <Field label="Name of the new project" htmlFor="projectName">
              <Input
                key={fileName}
                id="projectName"
                name="projectName"
                defaultValue={fileName.replace(/\.[^.]+$/, '')}
                maxLength={120}
                required
              />
            </Field>
          )}
          <input type="hidden" name="seen" value={preview?.seen ?? ''} />

          {/* next to the button that was pressed, which can be far down the page */}
          {result?.error && !question && <Alert>{result.error}</Alert>}
          {result?.changed && (
            <Alert>
              The outcome is another one than before, so nothing was created. Look at it again.
            </Alert>
          )}
          {result?.errors && (
            <ul className="space-y-1 rounded-md bg-white p-4 text-xs ring-1 ring-rose-200">
              {result.errors.map((one, i) => (
                <li key={i} className="break-words">
                  {one.message}
                </li>
              ))}
            </ul>
          )}
          {question && ready ? (
            <DuplicateQuestion
              report={question}
              projectId={target}
              busy={busy || sending}
              again={as === 'done' ? 'is in the project twice' : undefined}
              onStop={() => setQuestion(undefined)}
            />
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              {ready && tasks > 0 && (
                <Button type="submit" name="intent" value="move" disabled={busy || sending}>
                  {busy && !reading
                    ? 'Moving…'
                    : isNew
                      ? `Create the project with ${plural(tasks, 'task')}`
                      : `Move ${plural(tasks, 'task')} over`}
                </Button>
              )}
              {!ready && (
                <Button type="submit" name="intent" value="move-read" disabled={busy || sending}>
                  {reading
                    ? 'Reading…'
                    : sending
                      ? 'Waiting for the pictures…'
                      : preview
                        ? 'Look at the file again'
                        : 'Look at the file'}
                </Button>
              )}
              {isNew && preview && preview.missingPictures > 0 && preview.canKeepPictures && (
                <Button
                  type="submit"
                  name="intent"
                  value="move-project"
                  variant="secondary"
                  disabled={busy}
                >
                  Create the project without tasks, to send its pictures
                </Button>
              )}
              <Link to={isNew ? '/projects' : `/projects/${target}/batches`}>
                <Button type="button" variant="secondary">
                  Cancel
                </Button>
              </Link>
            </div>
          )}
        </Form>
        <WhatComesOver />
      </div>
    </div>
  );
}

/** Asked once a look at the file has shown that its pictures are only names. */
function PictureQuestion({
  preview,
  isNew,
  canSend,
  onChange,
}: {
  preview: MovePreview | null;
  isNew: boolean;
  canSend: boolean;
  onChange: () => void;
}) {
  const other = canSend
    ? ' Or send them below.'
    : preview?.canKeepPictures
      ? isNew
        ? ' Or create the project first and send them into it.'
        : ''
      : ' This installation keeps no pictures itself.';
  return (
    <Field
      label="Where the pictures are"
      htmlFor="pictures-at"
      hint={`The file only has their names. Give their web address, with {file} for the name or {name} for the name without its ending, such as https://pictures.example.com/{file}.${other}`}
    >
      <Input
        id="pictures-at"
        name="pictures"
        placeholder="https://pictures.example.com/{file}"
        onChange={onChange}
      />
    </Field>
  );
}

const TOOLS_READ = [
  ['Label Studio', 'the export as JSON, not JSON-MIN'],
  ['COCO', 'the .json file with images, categories and annotations'],
  ['YOLO', 'a zip with the label files and classes.txt or data.yaml'],
  ['CoNLL', 'a word and its tag per line'],
  ['Hugging Face', 'a data set saved as JSON Lines or CSV'],
  ['Labeling Portal', 'a JSON Lines or CSV export, into a project that is there'],
];

function WhatComesOver() {
  return (
    <Card className="h-fit text-sm text-slate-600">
      <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-slate-500">
        What is read
      </h2>
      <dl className="space-y-2">
        {TOOLS_READ.map(([tool, what]) => (
          <div key={tool}>
            <dt className="font-medium text-slate-800">{tool}</dt>
            <dd>{what}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-3">
        Who labeled a task in the other tool is not taken over. Several answers to one task become
        one, the way answers do here; when they do not agree, the task comes without an answer.
      </p>
    </Card>
  );
}
