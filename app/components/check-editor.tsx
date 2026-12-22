import { useEffect, useRef, useState } from 'react';
import { Form } from 'react-router';

import { answerParts } from '~/domain/answer-parts';
import {
  CHECK_RULES,
  checkRulesFor,
  fromDraft,
  MAX_CHECKS,
  newDraft,
  toDraft,
  type Check,
  type CheckDraft,
  type CheckErrors,
  type CheckRuleName,
  type CheckSetting,
  type Severity,
} from '~/domain/checks';
import type { TaskSchema } from '~/domain/task-schema';

import { Button, Card, Field, Input } from './ui';

const fieldClass =
  'block w-full rounded-md border-0 px-3 py-2 text-sm shadow-sm ring-1 ring-slate-300 focus:ring-2 focus:ring-indigo-600';

const SEVERITIES: Array<{ value: Severity; label: string }> = [
  { value: 'warning', label: 'Warning: asks once, can be handed in anyway' },
  { value: 'block', label: 'Block: cannot be handed in' },
];

/** Not a secret and not unique by law; the server refuses two checks with one id. */
const freshId = () => Math.random().toString(36).slice(2, 12).padEnd(10, '0');

function errorsOf(result: unknown): CheckErrors | null {
  if (typeof result !== 'object' || result === null || !('checkErrors' in result)) return null;
  return result.checkErrors as CheckErrors;
}

/**
 * The project's rule checks, on the settings page: add a rule, set its
 * values, choose warning or block. The fields of a rule come from its entry
 * in `CHECK_RULES`, so a new rule needs nothing here. The list is saved by
 * its own button, apart from the settings form.
 */
export function CheckEditor(props: {
  checks: Check[];
  /** stored checks that do not run in the project as it is, by id, with why */
  idle: Record<string, string>;
  schema: TaskSchema;
  /** what the route's action answered */
  result: unknown;
  busy: boolean;
}) {
  // a saved list starts the editor over from what was stored
  return <Editor key={JSON.stringify(props.checks)} {...props} />;
}

function Editor({ checks, idle, schema, result, busy }: Parameters<typeof CheckEditor>[0]) {
  const [drafts, setDrafts] = useState<CheckDraft[]>(() => checks.map(toDraft));
  const rules = checkRulesFor(schema);
  const [adding, setAdding] = useState<CheckRuleName>(
    (rules[0]?.name ?? 'too_fast') as CheckRuleName,
  );
  // errors name places in the list that was posted; an edit takes a check's away
  const errors = errorsOf(result);
  const [posted, setPosted] = useState<CheckDraft[]>([]);
  const errorOf = (draft: CheckDraft) => {
    const at = posted.indexOf(draft);
    return at < 0 ? undefined : errors?.checks[at];
  };

  // after adding, the cursor goes to the new check; after removing, to "Add"
  const list = useRef<HTMLOListElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const [focus, setFocus] = useState<string | null>(null);
  useEffect(() => {
    if (focus === null) return;
    if (focus === '') addButton.current?.focus();
    else list.current?.querySelector<HTMLElement>(`[data-check="${focus}"]`)?.focus();
    setFocus(null);
  }, [focus]);

  const change = (id: string, edit: Partial<CheckDraft>) =>
    setDrafts((all) => all.map((d) => (d.id === id ? { ...d, ...edit } : d)));
  const value = JSON.stringify(drafts.map(fromDraft));
  const saved = JSON.stringify(checks.map(toDraft));
  const dirty = JSON.stringify(drafts) !== saved;

  return (
    <Card>
      <Form method="post" className="space-y-4" onSubmit={() => setPosted(drafts)}>
        <div>
          <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">
            Checks before a submission
          </h2>
          <p className="mt-1 text-sm text-slate-600">
            Rules that look at an answer when an annotator hands it in, revised work included. They
            apply to every task alike from the moment you save. What an annotator hands in over a
            warning is shown to the reviewer, and the quality page counts how often each check found
            something.
          </p>
        </div>
        {errors?.list && (
          <p className="text-sm text-rose-700" role="alert">
            {errors.list}
          </p>
        )}
        {drafts.length === 0 && (
          <p className="text-sm text-slate-500">No checks. Every valid answer can be handed in.</p>
        )}
        <ol ref={list} className="space-y-3">
          {drafts.map((draft, i) => (
            <CheckFields
              key={draft.id}
              draft={draft}
              number={i + 1}
              schema={schema}
              error={errorOf(draft)}
              idle={idle[draft.id]}
              onChange={(edit) => change(draft.id, edit)}
              onRemove={() => {
                setDrafts((all) => all.filter((d) => d.id !== draft.id));
                setFocus('');
              }}
            />
          ))}
        </ol>
        <div className="flex flex-wrap items-end gap-2">
          <div className="min-w-0 flex-1 basis-60">
            <Field label="Add a rule" htmlFor="check-rule">
              <select
                id="check-rule"
                value={adding}
                onChange={(event) => setAdding(event.target.value as CheckRuleName)}
                className={fieldClass}
              >
                {rules.map((rule) => (
                  <option key={rule.name} value={rule.name}>
                    {rule.title}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <Button
            ref={addButton}
            type="button"
            variant="secondary"
            aria-disabled={drafts.length >= MAX_CHECKS}
            onClick={() => {
              if (drafts.length >= MAX_CHECKS) return;
              const id = freshId();
              setDrafts((all) => [...all, newDraft(adding, id)]);
              setFocus(id);
            }}
          >
            Add
          </Button>
        </div>
        {drafts.length >= MAX_CHECKS && (
          <p className="text-xs text-slate-500">A project has at most {MAX_CHECKS} checks.</p>
        )}
        <input type="hidden" name="checks" value={value} />
        <div className="flex flex-wrap items-center gap-3 border-t border-slate-100 pt-4">
          <Button name="intent" value="checks" disabled={busy}>
            Save the checks
          </Button>
          {dirty && <span className="text-sm text-slate-600">Not saved yet.</span>}
        </div>
      </Form>
    </Card>
  );
}

function CheckFields({
  draft,
  number,
  schema,
  error,
  idle,
  onChange,
  onRemove,
}: {
  draft: CheckDraft;
  number: number;
  schema: TaskSchema;
  error?: string;
  idle?: string;
  onChange: (edit: Partial<CheckDraft>) => void;
  onRemove: () => void;
}) {
  const rule = CHECK_RULES[draft.rule];
  const id = `check-${draft.id}`;
  return (
    <li>
      <fieldset
        tabIndex={-1}
        data-check={draft.id}
        aria-describedby={error ? `${id}-about ${id}-error` : `${id}-about`}
        className="min-w-0 space-y-3 rounded-md p-4 ring-1 ring-slate-200"
      >
        <legend className="px-1 text-sm font-medium text-slate-700">
          {number}. {rule.title}
        </legend>
        <p id={`${id}-about`} className="text-xs text-slate-500">
          {rule.about}
        </p>
        {idle && (
          <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900 ring-1 ring-amber-200">
            This check is not running: {idle}. Correct it or remove it.
          </p>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          {rule.settings.map((setting: CheckSetting) => (
            <SettingField
              key={setting.name}
              id={`${id}-${setting.name}`}
              setting={setting}
              schema={schema}
              value={draft.fields[setting.name] ?? ''}
              onChange={(text) => onChange({ fields: { ...draft.fields, [setting.name]: text } })}
            />
          ))}
        </div>
        <div
          role="radiogroup"
          aria-label="What it does"
          className="flex flex-wrap gap-x-6 gap-y-1 text-sm text-slate-700"
        >
          {SEVERITIES.map(({ value, label }) => (
            <label key={value} className="flex items-center gap-2">
              <input
                type="radio"
                name={`${id}-severity`}
                checked={draft.severity === value}
                onChange={() => onChange({ severity: value })}
              />
              {label}
            </label>
          ))}
        </div>
        {error && (
          <p id={`${id}-error`} className="text-sm text-rose-700" role="alert">
            {error}
          </p>
        )}
        <Button
          type="button"
          variant="ghost"
          onClick={onRemove}
          aria-label={`Remove check ${number}, ${rule.title}`}
        >
          Remove
        </Button>
      </fieldset>
    </li>
  );
}

function SettingField({
  id,
  setting,
  schema,
  value,
  onChange,
}: {
  id: string;
  setting: CheckSetting;
  schema: TaskSchema;
  value: string;
  onChange: (text: string) => void;
}) {
  if (setting.type === 'words') {
    return (
      <div className="sm:col-span-2">
        <Field label={setting.label} htmlFor={id} hint={setting.hint}>
          <textarea
            id={id}
            rows={4}
            value={value}
            onChange={(event) => onChange(event.target.value)}
            spellCheck={false}
            className={fieldClass}
          />
        </Field>
      </div>
    );
  }
  if (setting.type === 'choice') {
    const options = setting.options(answerParts(schema));
    return (
      <Field label={setting.label} htmlFor={id} hint={setting.hint}>
        <select
          id={id}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          className={fieldClass}
        >
          <option value="">{setting.empty ?? 'Pick one'}</option>
          {/* a stored choice the schema has lost stays in sight until it is changed */}
          {value !== '' && !options.some((o) => o.key === value) && (
            <option value={value}>
              {value.replace(/^(choice|text):/, '')} (not in the schema)
            </option>
          )}
          {options.map((option) => (
            <option key={option.key} value={option.key}>
              {option.name}
            </option>
          ))}
        </select>
      </Field>
    );
  }
  return (
    <Field label={setting.label} htmlFor={id} hint={setting.hint}>
      <Input
        id={id}
        type="number"
        inputMode="numeric"
        min={setting.min}
        max={setting.max}
        step={1}
        required={!setting.optional}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </Field>
  );
}
