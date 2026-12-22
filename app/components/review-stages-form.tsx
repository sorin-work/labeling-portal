import { useEffect, useRef, useState } from 'react';
import { Form } from 'react-router';

import {
  describeMove,
  MAX_REVIEW_STAGES,
  MAX_STAGE_NAME,
  toStageDraft,
  type ReviewStage,
  type StageDraft,
  type StageErrors,
} from '~/domain/review-stages';
import type { SaveStagesResult, StageReviewer } from '~/models/review-stages.server';

import { Alert, Button, Card, Field, Input } from './ui';

type Refused = Extract<SaveStagesResult, { ok: false }>;
type Row = StageDraft & { id: number };

const NAMES = ['First review', 'Second review', 'Third review'];

const selectClass =
  'block w-full rounded-md border-0 bg-white px-3 py-2 text-sm shadow-sm ring-1 ring-slate-300 focus:ring-2 focus:ring-indigo-600';

/**
 * The review stages of a project, on the settings page. It saves on its own.
 * When a save would move unfinished work, or leave a stage without anybody,
 * the server answers with what would happen instead of saving, and the second
 * button does it.
 */
export function ReviewStagesForm(props: {
  saved: ReviewStage[] | null;
  /** the saved list as the server wants it back, to notice a save by someone else */
  base: string;
  people: StageReviewer[];
  reviewRequired: boolean;
  samplePercent: number;
  result?: Refused;
  busy: boolean;
}) {
  // a saved list starts the form over from what was stored
  return <Editor key={props.base} {...props} />;
}

function Editor({
  saved,
  base,
  people,
  reviewRequired,
  samplePercent,
  result,
  busy,
}: Parameters<typeof ReviewStagesForm>[0]) {
  const nextId = useRef(saved?.length ?? 0);
  const [rows, setRows] = useState<Row[]>(() =>
    (saved ?? []).map((stage, id) => ({ ...toStageDraft(stage), id })),
  );
  // what the server answered is about the list that was posted: an edit takes it away
  const [answered, setAnswered] = useState<Refused | undefined>(undefined);
  useEffect(() => setAnswered(result), [result]);
  const errors: StageErrors | undefined =
    answered && 'errors' in answered ? answered.errors : undefined;
  const plan = answered && 'plan' in answered ? answered.plan : undefined;
  const stale = answered !== undefined && 'stale' in answered;

  // after adding, the cursor goes to the new stage; after removing, to "Add"
  const list = useRef<HTMLOListElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const planBox = useRef<HTMLDivElement>(null);
  const [focus, setFocus] = useState<number | 'add' | null>(null);
  useEffect(() => {
    if (focus === null) return;
    if (focus === 'add') addButton.current?.focus();
    else
      list.current
        ?.querySelector<HTMLElement>(`[data-stage="${focus}"] input:not([type="hidden"])`)
        ?.focus();
    setFocus(null);
  }, [focus]);
  useEffect(() => {
    if (plan) planBox.current?.focus();
  }, [plan]);

  const edit = (change: (all: Row[]) => Row[]) => {
    setAnswered(undefined);
    setRows(change);
  };
  const set = (id: number, part: Partial<StageDraft>) =>
    edit((all) => all.map((row) => (row.id === id ? { ...row, ...part } : row)));
  const move = (index: number, by: number) =>
    edit((all) => {
      const next = [...all];
      [next[index], next[index + by]] = [next[index + by], next[index]];
      return next;
    });
  const add = () => {
    if (rows.length >= MAX_REVIEW_STAGES) return;
    const id = nextId.current;
    nextId.current += 1;
    const taken = rows.map((r) => r.name);
    const name = NAMES.find((n, i) => i >= rows.length && !taken.includes(n)) ?? '';
    edit((all) => [
      ...all,
      { id, key: '', name, who: 'reviewers', userIds: [], share: '100', sendBack: 'annotator' },
    ]);
    setFocus(id);
  };
  const plain = (all: StageDraft[]) =>
    JSON.stringify(
      all.map((r) => [r.key, r.name, r.who, r.who === 'people' && r.userIds, r.share, r.sendBack]),
    );
  const dirty = plain(rows) !== plain((saved ?? []).map(toStageDraft));

  return (
    <Card>
      <Form method="post" id="review-stages" className="scroll-mt-4">
        <fieldset className="min-w-0 space-y-4">
          <legend className="text-sm font-semibold uppercase tracking-wide text-slate-500">
            Review stages
          </legend>
          <p className="text-sm text-slate-600">
            Work can go through up to {MAX_REVIEW_STAGES} reviews in order. It is accepted, and can
            be paid, when it leaves the last one. Nobody reviews the same work in two stages. A
            stage of a share looks at that part of what reaches it, and the rest goes on without it.
          </p>
          {!reviewRequired && (
            <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900 ring-1 ring-amber-200">
              This project does not require review, so new work is accepted without going through
              any stage. Work that already waits still goes through them.
            </p>
          )}
          <input type="hidden" name="base" value={base} />
          <input type="hidden" name="stages" value={rows.length} />
          {errors?.list && (
            <p className="text-sm text-rose-700" role="alert">
              {errors.list}
            </p>
          )}
          {rows.length === 0 && (
            <p className="text-sm text-slate-500">
              No stages: one review, by anyone who can review this project.
            </p>
          )}
          <ol ref={list} className="space-y-3">
            {rows.map((row, i) => (
              <StageRow
                key={row.id}
                row={row}
                index={i}
                count={rows.length}
                before={rows[i - 1]?.name}
                people={people}
                samplePercent={samplePercent}
                errors={errors?.rows[i]}
                onChange={(part) => set(row.id, part)}
                onMove={(by) => move(i, by)}
                onRemove={() => {
                  edit((all) => all.filter((r) => r.id !== row.id));
                  setFocus('add');
                }}
              />
            ))}
          </ol>
          <Button
            ref={addButton}
            type="button"
            variant="secondary"
            aria-disabled={rows.length >= MAX_REVIEW_STAGES}
            onClick={add}
          >
            Add a stage
          </Button>
          {rows.length >= MAX_REVIEW_STAGES && (
            <p className="text-xs text-slate-500">
              A project has at most {MAX_REVIEW_STAGES} review stages.
            </p>
          )}
          {stale && (
            <Alert>
              Someone else changed the review stages since you opened this page, and nothing was
              saved. Reload the page to see them, then make your change again.
            </Alert>
          )}
          {plan && (
            <div
              ref={planBox}
              tabIndex={-1}
              role="alert"
              className="space-y-2 rounded-md bg-amber-50 px-4 py-3 text-sm text-amber-900 ring-1 ring-amber-200"
            >
              <p className="font-medium">Nothing is saved yet. Saving this does the following:</p>
              <ul className="list-disc space-y-1 pl-5">
                {plan.moves.map((m) => (
                  <li key={`${m.from} ${m.to}`}>{describeMove(m)}</li>
                ))}
                {plan.unstaffed && (
                  <li>
                    Nobody is left for “{plan.unstaffed}”: everyone who may work on it is needed in
                    another stage. Work will wait there until you add someone.
                  </li>
                )}
              </ul>
              {plan.moves.length > 0 && (
                <p>
                  No work is accepted or paid by this. A reviewer who has one of these open has to
                  start again. Accepted work stays as it is.
                </p>
              )}
              <input type="hidden" name="agree" value={plan.agree} />
              <Button name="intent" value="stages" disabled={busy}>
                Save it like this
              </Button>
            </div>
          )}
          {!plan && (
            <div className="flex flex-wrap items-center gap-3 border-t border-slate-100 pt-4">
              <Button name="intent" value="stages" disabled={busy}>
                Save the review stages
              </Button>
              {dirty && <span className="text-sm text-slate-600">Not saved yet.</span>}
            </div>
          )}
        </fieldset>
      </Form>
    </Card>
  );
}

function StageRow({
  row,
  index,
  count,
  before,
  people,
  samplePercent,
  errors,
  onChange,
  onMove,
  onRemove,
}: {
  row: Row;
  index: number;
  count: number;
  /** the name of the stage before it */
  before?: string;
  people: StageReviewer[];
  samplePercent: number;
  errors?: StageErrors['rows'][number];
  onChange: (part: Partial<StageDraft>) => void;
  onMove: (by: number) => void;
  onRemove: () => void;
}) {
  const id = `stage-${row.id}`;
  const called = row.name || `stage ${index + 1}`;
  // people who were picked and can no longer review stay in sight, and are not posted
  const gone = row.userIds.filter((u) => !people.some((p) => p.userId === u)).length;
  return (
    <li data-stage={row.id}>
      <fieldset className="min-w-0 space-y-3 rounded-md p-4 ring-1 ring-slate-200">
        <legend className="px-1 text-sm font-medium text-slate-700">Stage {index + 1}</legend>
        <input type="hidden" name={`key.${index}`} value={row.key} />
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Name" htmlFor={`${id}-name`} error={errors?.name}>
            <Input
              id={`${id}-name`}
              name={`name.${index}`}
              maxLength={MAX_STAGE_NAME}
              value={row.name}
              onChange={(e) => onChange({ name: e.target.value })}
            />
          </Field>
          <Field label="Who works on it" htmlFor={`${id}-who`} error={errors?.who}>
            <select
              id={`${id}-who`}
              name={`who.${index}`}
              value={row.who}
              onChange={(e) => onChange({ who: e.target.value as StageDraft['who'] })}
              className={selectClass}
            >
              <option value="reviewers">Everyone who can review this project</option>
              <option value="managers">Admins and project managers</option>
              <option value="people">The people I pick</option>
            </select>
          </Field>
          {row.who === 'people' && (
            <div
              role="group"
              aria-label={`People on ${called}`}
              className="max-h-48 space-y-1 overflow-y-auto text-sm sm:col-span-2"
            >
              {people.map((person) => (
                <label key={person.userId} className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    name={`people.${index}`}
                    value={person.userId}
                    checked={row.userIds.includes(person.userId)}
                    onChange={(e) =>
                      onChange({
                        userIds: e.target.checked
                          ? [...row.userIds, person.userId]
                          : row.userIds.filter((u) => u !== person.userId),
                      })
                    }
                  />
                  <span className="min-w-0 break-words">{person.name}</span>
                </label>
              ))}
              {gone > 0 && (
                <p className="text-amber-800">
                  {gone === 1 ? 'One person' : `${gone} people`} picked before can no longer review
                  this project. Saving takes them off.
                </p>
              )}
            </div>
          )}
          {index === 0 ? (
            <p className="text-sm text-slate-600 sm:col-span-2">
              It looks at the work that “Share to review” above asks for, now {samplePercent}%, with
              the first submissions of new annotators and all of flagged ones. “Send back” returns
              the work to the annotator.
            </p>
          ) : (
            <>
              <Field
                label="Share it looks at (%)"
                htmlFor={`${id}-share`}
                error={errors?.share}
                hint="Of the work that reaches this stage."
              >
                <Input
                  id={`${id}-share`}
                  name={`share.${index}`}
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={100}
                  step={1}
                  value={row.share}
                  onChange={(e) => onChange({ share: e.target.value })}
                />
              </Field>
              <Field label="“Send back” returns it to" htmlFor={`${id}-back`}>
                <select
                  id={`${id}-back`}
                  name={`sendBack.${index}`}
                  value={row.sendBack}
                  onChange={(e) => onChange({ sendBack: e.target.value as StageDraft['sendBack'] })}
                  className={selectClass}
                >
                  <option value="annotator">The annotator</option>
                  <option value="previous">The stage before{before && `: ${before}`}</option>
                </select>
              </Field>
            </>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          {index > 0 && (
            <Button
              type="button"
              variant="ghost"
              onClick={() => onMove(-1)}
              aria-label={`Move ${called} up`}
            >
              Move up
            </Button>
          )}
          {index < count - 1 && (
            <Button
              type="button"
              variant="ghost"
              onClick={() => onMove(1)}
              aria-label={`Move ${called} down`}
            >
              Move down
            </Button>
          )}
          <Button type="button" variant="ghost" onClick={onRemove} aria-label={`Remove ${called}`}>
            Remove
          </Button>
        </div>
      </fieldset>
    </li>
  );
}
