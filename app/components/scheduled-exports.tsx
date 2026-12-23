import { useState } from 'react';
import { Form, Link } from 'react-router';

import {
  DEFAULT_KEEP_DAYS,
  describeTimes,
  EXPORT_CONTENTS,
  EXPORT_DAYS,
  EXPORT_DAYS_ORDER,
  fileSize,
  hourText,
  isExportDays,
  MAX_EXPORT_NAME,
  MAX_KEEP_DAYS,
  nextTimes,
  type ExportContent,
  type ExportDays,
  type ExportErrors,
  type ExportInput,
  type ExportTimes,
} from '~/domain/scheduled-exports';
import { formatDateTime } from '~/lib/format';
// as types: the component gets what the loader read and nothing of the server
import type { ListedExport, ShownRun } from '~/models/scheduled-exports.server';

import {
  formatCount,
  linkButtonClass,
  selectClass,
  tasksWord,
  useRefreshWhile,
} from './dataset-versions';
import { Alert, Badge, Button, Field, Input } from './ui';

const weekday = new Intl.DateTimeFormat('en-GB', { weekday: 'long', timeZone: 'UTC' });
/** A time to come, with its weekday: Monday, 28 Dec, 06:00 UTC. */
const withWeekday = (at: Date | string) => `${weekday.format(new Date(at))}, ${formatDateTime(at)}`;

export function NoStorage() {
  return (
    <Alert tone="info">
      This server has no storage for files, so it cannot write exports by itself. Whoever runs it
      can set up a folder or an S3-compatible bucket. Until then, download the labels by hand.
    </Alert>
  );
}

// The lines of the list ----------------------------------------------------------------

const RUN_STATES = {
  WAITING: { label: 'Waiting', tone: 'slate' },
  RUNNING: { label: 'Being written', tone: 'sky' },
  DONE: { label: 'Written', tone: 'emerald' },
  FAILED: { label: 'Failed', tone: 'rose' },
} as const;

/** How a run went, in words. */
export function runResult(run: ShownRun): string {
  switch (run.state) {
    case 'WAITING':
      return 'Waits for its turn.';
    case 'RUNNING':
      return 'The file is being written.';
    case 'FAILED':
      return `${run.error ?? 'It failed'}.`;
    case 'DONE': {
      if (run.bytes === null) return 'Nothing was new, so there is no file.';
      const back = run.takenBack ? `, ${tasksWord(run.takenBack)} taken back` : '';
      return `${tasksWord(run.tasks ?? 0)}${back}, ${fileSize(run.bytes)}`;
    }
  }
}

function causeText(run: ShownRun): string {
  switch (run.cause) {
    case 'time':
      return 'On schedule';
    case 'hand':
      return `Started by ${run.causeName ?? 'somebody'}`;
    case 'automation':
      return `Started by the automation “${run.causeName ?? '?'}”`;
  }
}

function RunBadge({ run }: { run: ShownRun }) {
  const { label, tone } =
    run.state === 'DONE' && run.bytes === null
      ? { label: 'Nothing new', tone: 'slate' as const }
      : RUN_STATES[run.state];
  return <Badge tone={tone}>{label}</Badge>;
}

export function ExportRuns({ projectId, runs }: { projectId: string; runs: ShownRun[] }) {
  return (
    <ul className="divide-y divide-slate-100 rounded-lg bg-white text-sm shadow-sm ring-1 ring-slate-200">
      {runs.map((run) => {
        const href = `/projects/${projectId}/export/files/${run.id}`;
        const written = run.state === 'DONE' && run.bytes !== null;
        return (
          <li key={run.id} className="space-y-1 px-4 py-3">
            <div className="flex flex-wrap items-start gap-2">
              <span className="min-w-0 flex-1 basis-48 font-medium break-all">
                {written && !run.removed ? (
                  <a href={href} className="text-indigo-700 hover:underline">
                    {run.file}
                  </a>
                ) : written ? (
                  run.file
                ) : (
                  formatDateTime(run.createdAt)
                )}
              </span>
              <RunBadge run={run} />
            </div>
            <p className="break-words text-slate-600">{runResult(run)}</p>
            {written && !run.removed && !!run.takenBack && (
              <p>
                <a href={`${href}?part=taken-back`} className="text-indigo-700 hover:underline">
                  What was taken back
                </a>
              </p>
            )}
            {written && run.removed && (
              <p className="text-slate-500">The file was removed from the storage.</p>
            )}
            <p className="text-xs break-words text-slate-500">
              {causeText(run)}, {formatDateTime(run.finishedAt ?? run.createdAt)}
            </p>
          </li>
        );
      })}
    </ul>
  );
}

// On the Export tab ----------------------------------------------------------------------

/** The exports a project writes by itself: when each is due and how the last one went. */
export function ScheduledExportsPanel({
  projectId,
  exports,
  storage,
}: {
  projectId: string;
  exports: ListedExport[];
  storage: boolean;
}) {
  const going = (run: ShownRun | null) => run?.state === 'WAITING' || run?.state === 'RUNNING';
  useRefreshWhile(storage && exports.some((e) => going(e.lastRun)));
  const base = `/projects/${projectId}/export/schedules`;
  return (
    <section aria-labelledby="scheduled-exports" className="min-w-0 space-y-4 lg:col-span-2">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="max-w-2xl min-w-0">
          <h2 id="scheduled-exports" className="text-lg font-semibold">
            Exports on a schedule
          </h2>
          <p className="text-sm text-slate-600">
            The project writes a file to the storage of this server by itself, every Monday for
            example: everything, or only what is new since the last file.
          </p>
        </div>
        {storage && (
          <Link to={`${base}/new`} className={linkButtonClass}>
            Schedule an export
          </Link>
        )}
      </div>
      {!storage && <NoStorage />}
      {exports.length === 0 ? (
        storage && (
          <p className="rounded-lg border-2 border-dashed border-slate-200 px-4 py-8 text-center text-sm text-slate-600">
            Nothing is written by itself yet.
          </p>
        )
      ) : (
        <ul className="divide-y divide-slate-100 rounded-lg bg-white text-sm shadow-sm ring-1 ring-slate-200">
          {exports.map((item) => (
            <li key={item.id} className="space-y-1 px-4 py-3">
              <div className="flex flex-wrap items-start gap-2">
                <Link
                  to={`${base}/${item.id}`}
                  className="min-w-0 flex-1 basis-48 font-medium break-words hover:text-indigo-700"
                >
                  {item.name}
                </Link>
                {!item.enabled && <Badge>Off</Badge>}
                {item.lastRun && <RunBadge run={item.lastRun} />}
              </div>
              <p className="text-slate-600">
                {item.format && item.content
                  ? `${item.format}, ${EXPORT_CONTENTS[item.content].words}, ${describeTimes(item.times)}`
                  : 'The settings can no longer be read. Set it up again.'}
              </p>
              {item.lastRun && (
                <p className="break-words text-slate-600">
                  Last time, {formatDateTime(item.lastRun.finishedAt ?? item.lastRun.createdAt)}:{' '}
                  {runResult(item.lastRun)}
                </p>
              )}
              {item.nextAt && (
                <p className="text-xs text-slate-500">Next: {withWeekday(item.nextAt)}</p>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

// The form ---------------------------------------------------------------------------------

export function NextTimes({ times }: { times: Array<Date | string> }) {
  return (
    <ul className="list-inside list-disc text-sm text-slate-700">
      {times.map((at) => (
        <li key={new Date(at).toISOString()}>{withWeekday(at)}</li>
      ))}
    </ul>
  );
}

export type FormFormat = { name: string; label: string; hint: string; annotations: boolean };

export type ExportFormData = {
  formats: FormFormat[];
  /** null when the filter names several, or there is only one */
  batches: Array<{ id: string; name: string }> | null;
  batch: string;
  /** the filter but for the batch, as its address */
  filter: string;
  /** the same in words, the batch included; empty for none */
  filterText: string;
  /** tasks that match now */
  tasks: { finished: number; all: number };
  now: Date | string;
};

function matchText(content: ExportContent, tasks: ExportFormData['tasks']): string {
  const count = content === 'all' ? tasks.all : tasks.finished;
  const kind = content === 'all' ? '' : 'finished ';
  return `${formatCount(count)} ${kind}${count === 1 ? 'task matches' : 'tasks match'} now.`;
}

const legendClass = 'text-sm font-medium text-slate-700';

function Choice({
  name,
  value,
  checked,
  onChange,
  title,
  hint,
}: {
  name: string;
  value: string;
  checked: boolean;
  onChange: () => void;
  title: string;
  hint: string;
}) {
  return (
    <label className="flex items-start gap-2 text-sm">
      <input
        type="radio"
        name={name}
        value={value}
        checked={checked}
        onChange={onChange}
        className="mt-1"
      />
      <span>
        <span className="font-medium">{title}</span>
        <span className="block text-slate-500">{hint}</span>
      </span>
    </label>
  );
}

/** Makes an export or changes one. `initial` is null for a new one. */
export function ScheduledExportForm({
  projectId,
  initial,
  hidden,
  form,
  errors,
  busy,
}: {
  projectId: string;
  initial: ExportInput | null;
  /** what the form posts unseen: its key, or the version it was opened with */
  hidden: Record<string, string>;
  form: ExportFormData;
  errors: ExportErrors | null;
  busy: boolean;
}) {
  const [format, setFormat] = useState(initial?.settings.format ?? form.formats[0]?.name ?? '');
  const [content, setContent] = useState<ExportContent>(initial?.settings.content ?? 'complete');
  const [annotators, setAnnotators] = useState(initial?.settings.annotators ?? 'pseudonym');
  const [days, setDays] = useState<ExportDays>(initial?.times.days ?? '1');
  const [dayOfMonth, setDayOfMonth] = useState(String(initial?.times.dayOfMonth ?? 1));
  const [hour, setHour] = useState(initial?.times.hour ?? 6);
  const [filter, setFilter] = useState(form.filter);
  const [batch, setBatch] = useState(form.batch);
  const filtered = filter !== '' || batch !== '';
  const asCounted = filter === form.filter && batch === form.batch;

  const picked = form.formats.find((f) => f.name === format);
  const day = /^\d{1,2}$/.test(dayOfMonth.trim()) ? Number(dayOfMonth) : 0;
  const times: ExportTimes | null =
    days !== 'month' || (day >= 1 && day <= 31) ? { days, dayOfMonth: day, hour } : null;
  const next = times ? nextTimes(times, new Date(form.now)) : [];

  return (
    <Form method="post" className="space-y-5" noValidate>
      {Object.entries(hidden).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      <Field label="Name" htmlFor="export-name" error={errors?.name}>
        <Input
          id="export-name"
          name="name"
          maxLength={MAX_EXPORT_NAME}
          defaultValue={initial?.name ?? ''}
          aria-invalid={errors?.name ? true : undefined}
          placeholder="For the training team"
        />
      </Field>
      <Field label="Format" htmlFor="export-format" error={errors?.format} hint={picked?.hint}>
        <select
          id="export-format"
          name="format"
          value={format}
          onChange={(event) => setFormat(event.target.value)}
          className={selectClass}
        >
          {!picked && <option value={format}>Pick a format</option>}
          {form.formats.map((f) => (
            <option key={f.name} value={f.name}>
              {f.label}
            </option>
          ))}
        </select>
      </Field>
      <fieldset className="space-y-2">
        <legend className={legendClass}>What the files hold</legend>
        {(Object.keys(EXPORT_CONTENTS) as ExportContent[]).map((key) => (
          <Choice
            key={key}
            name="content"
            value={key}
            checked={content === key}
            onChange={() => setContent(key)}
            title={EXPORT_CONTENTS[key].label}
            hint={EXPORT_CONTENTS[key].hint}
          />
        ))}
        {errors?.content && <Problem>{errors.content}</Problem>}
      </fieldset>
      <fieldset className="space-y-2">
        <legend className={legendClass}>Which tasks</legend>
        <input type="hidden" name="filter" value={filter} />
        {form.batches && (
          <label className="block text-sm">
            <span className="mb-1 block">Batch</span>
            <select
              name="batch"
              value={batch}
              onChange={(event) => setBatch(event.target.value)}
              className={selectClass}
            >
              <option value="">Every batch</option>
              {form.batches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {!form.batches && batch && <input type="hidden" name="batch" value={batch} />}
        {asCounted && form.filterText && (
          <p className="text-sm break-words">
            <span className="font-medium">Filter:</span> {form.filterText}
          </p>
        )}
        <div role="status" className="text-sm text-slate-600">
          {asCounted
            ? matchText(content, form.tasks)
            : filtered
              ? 'The filter changed. The page of the export says what matches once it is saved.'
              : 'Every task of the project is looked at.'}
        </div>
        {filter !== '' && (
          <Button
            type="button"
            variant="secondary"
            onClick={() => {
              setFilter('');
              setBatch('');
            }}
          >
            Leave the filter out
          </Button>
        )}
        {!initial && filter === '' && (
          <p className="text-xs text-slate-500">
            To pick by review, dates, agreement or a field, filter the{' '}
            <Link to={`/projects/${projectId}/tasks`} className="text-indigo-700 underline">
              task table
            </Link>
            , select everything it finds and press Export. Gold tasks and the qualification test are
            never exported.
          </p>
        )}
        {errors?.filter && <Problem>{errors.filter}</Problem>}
      </fieldset>
      {picked?.annotations && (
        <fieldset className="space-y-2">
          <legend className={legendClass}>Annotators</legend>
          <Choice
            name="annotators"
            value="pseudonym"
            checked={annotators === 'pseudonym'}
            onChange={() => setAnnotators('pseudonym')}
            title="Pseudonyms"
            hint="The same names as in every export of this project. They say nothing about the person."
          />
          <Choice
            name="annotators"
            value="email"
            checked={annotators === 'email'}
            onChange={() => setAnnotators('email')}
            title="Email addresses"
            hint="Only when everybody who can read the storage may see who did the work."
          />
          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              name="versions"
              value="yes"
              defaultChecked={initial?.settings.versions ?? false}
              className="mt-1"
            />
            <span className="font-medium">With the version of the instructions</span>
          </label>
        </fieldset>
      )}
      <fieldset
        className="space-y-3"
        aria-describedby={errors?.times ? 'export-times-error' : undefined}
      >
        <legend className={legendClass}>When</legend>
        <div className="flex flex-wrap items-end gap-3">
          <label className="min-w-0 flex-1 basis-52 text-sm">
            <span className="mb-1 block">Days</span>
            <select
              name="days"
              value={days}
              onChange={(event) => {
                if (isExportDays(event.target.value)) setDays(event.target.value);
              }}
              className={selectClass}
            >
              {EXPORT_DAYS_ORDER.map((key) => (
                <option key={key} value={key}>
                  {EXPORT_DAYS[key]}
                </option>
              ))}
            </select>
          </label>
          {days === 'month' && (
            <label className="w-32 text-sm">
              <span className="mb-1 block">Day of the month</span>
              <Input
                name="dayOfMonth"
                inputMode="numeric"
                value={dayOfMonth}
                onChange={(event) => setDayOfMonth(event.target.value)}
              />
            </label>
          )}
          {days === 'never' ? (
            <input type="hidden" name="hour" value={hour} />
          ) : (
            <label className="w-32 text-sm">
              <span className="mb-1 block">Hour (UTC)</span>
              <select
                name="hour"
                value={hour}
                onChange={(event) => setHour(Number(event.target.value))}
                className={selectClass}
              >
                {Array.from({ length: 24 }, (_, h) => (
                  <option key={h} value={h}>
                    {hourText(h)}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
        {errors?.times && <Problem id="export-times-error">{errors.times}</Problem>}
        <div role="status" className="text-sm text-slate-600">
          {next.length > 0 ? (
            <>
              <p>The next three times:</p>
              <NextTimes times={next} />
              {days === 'month' && day > 28 && (
                <p className="mt-1">A shorter month has it on its last day.</p>
              )}
            </>
          ) : days === 'never' ? (
            'It is written when somebody presses the button on its page, or when an automation says so.'
          ) : (
            'The day of the month is a number from 1 to 31.'
          )}
        </div>
      </fieldset>
      <Field
        label="Keep each file for (days)"
        htmlFor="export-keep"
        error={errors?.keepDays}
        hint={`From 1 to ${MAX_KEEP_DAYS}. After that the file is removed from the storage.`}
      >
        <Input
          id="export-keep"
          name="keepDays"
          inputMode="numeric"
          defaultValue={initial?.keepDays ?? DEFAULT_KEEP_DAYS}
          aria-invalid={errors?.keepDays ? true : undefined}
          className="max-w-32"
        />
      </Field>
      <Button name="intent" value="save" disabled={busy}>
        {initial ? 'Save' : 'Schedule the export'}
      </Button>
    </Form>
  );
}

function Problem({ id, children }: { id?: string; children: string }) {
  return (
    <p id={id} role="alert" className="text-xs text-rose-700">
      {children}
    </p>
  );
}

/** What can be done with an export besides changing it. */
export function ExportActions({
  enabled,
  content,
  storage,
  timed,
  requestKey,
  busy,
}: {
  enabled: boolean;
  content: ExportContent | null;
  storage: boolean;
  /** has times of its own, so that on and off mean something */
  timed: boolean;
  requestKey: string;
  busy: boolean;
}) {
  return (
    <div className="flex flex-wrap gap-2">
      {storage && content && (
        <Form method="post">
          <input type="hidden" name="requestKey" value={requestKey} />
          <Button name="intent" value="write" disabled={busy}>
            Write a file now
          </Button>
        </Form>
      )}
      {(enabled || storage) && timed && (
        <Form method="post">
          <input type="hidden" name="on" value={enabled ? 'no' : 'yes'} />
          <Button name="intent" value="switch" variant="secondary" disabled={busy}>
            {enabled ? 'Turn off' : 'Turn on'}
          </Button>
        </Form>
      )}
      {content === 'new' && (
        <Form
          method="post"
          onSubmit={(event) => {
            if (!confirm('Let the next file hold every finished task again?')) {
              event.preventDefault();
            }
          }}
        >
          <Button name="intent" value="start-over" variant="secondary" disabled={busy}>
            Start over
          </Button>
        </Form>
      )}
      <Form
        method="post"
        onSubmit={(event) => {
          if (!confirm('Remove this export, its list and every file it wrote?')) {
            event.preventDefault();
          }
        }}
      >
        <Button name="intent" value="remove" variant="danger" disabled={busy}>
          Remove
        </Button>
      </Form>
    </div>
  );
}
