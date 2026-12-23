import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Form, Link } from 'react-router';

import {
  ACTIONS,
  actionsFor,
  DAYS,
  describeRule,
  FACTS,
  factsFor,
  fromRuleDraft,
  isPersonAction,
  MAX_ACTIONS,
  MAX_CONDITIONS,
  MAX_FAILURES,
  MAX_MESSAGE,
  MAX_NAME,
  MAX_QUEUE_LEFT,
  MAX_SCORED,
  newAction,
  newCondition,
  OPERATORS,
  operatorsFor,
  parseRule,
  RECIPIENTS,
  THAT_BATCH,
  TRIGGER_KINDS,
  TRIGGERS,
  withTrigger,
  type ActionDraft,
  type ActionKind,
  type ConditionDraft,
  type Days,
  type FactName,
  type Names,
  type Operator,
  type RuleDraft,
  type RuleErrors,
  type TriggerKind,
} from '~/domain/automations';
import { MIN_GOLD_ATTEMPTS } from '~/domain/gold';
import { MAX_BATCH_PRIORITY } from '~/domain/queue-order';

import { Button, cx, Input } from './ui';

/** The way in from the settings page. */
export function AutomationsLink({ projectId }: { projectId: string }) {
  return (
    <div className="space-y-2 border-t border-slate-100 pt-3">
      <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">Automations</h2>
      <p className="text-sm text-slate-600">
        “When a batch is done, tell the managers”: things the project does by itself, and what it
        proposes about people for you to decide.
      </p>
      <Link
        to={`/projects/${projectId}/automations`}
        className="text-sm font-medium text-indigo-700 hover:underline"
      >
        Open the automations
      </Link>
    </div>
  );
}

type Named = { id: string; name: string };
export type FormChoices = {
  batches: Named[];
  annotators: Named[];
  recipients: Named[];
  webhooks: Named[];
  exports: Named[];
};

const selectClass =
  'block w-full min-w-0 rounded-md border-0 px-3 py-2 text-sm shadow-sm ring-1 ring-slate-300 focus:ring-2 focus:ring-indigo-600';

/** Only tells rows of one form apart. */
const freshId = () => Math.random().toString(36).slice(2, 12).padEnd(10, '0');

/** A labelled control that is part of a sentence: its label is for screen readers. */
function Part({ label, id, children }: { label: string; id: string; children: ReactNode }) {
  return (
    <span className="min-w-0 max-w-full">
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      {children}
    </span>
  );
}

function NumberPart({
  id,
  label,
  value,
  min,
  max,
  error,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  min: number;
  max: number;
  error?: string;
  onChange: (value: string) => void;
}) {
  return (
    <Part label={label} id={id}>
      <Input
        id={id}
        type="number"
        inputMode="numeric"
        min={min}
        max={max}
        step={1}
        required
        value={value}
        aria-describedby={error}
        onChange={(event) => onChange(event.target.value)}
        className="w-24"
      />
    </Part>
  );
}

/** A select of batches or people. One that is gone stays in sight until another is picked. */
function NamedPart({
  id,
  label,
  empty,
  value,
  options,
  first,
  error,
  onChange,
}: {
  id: string;
  label: string;
  empty: string;
  value: string;
  options: Named[];
  first?: Named;
  error?: string;
  onChange: (value: string) => void;
}) {
  const all = first ? [first, ...options] : options;
  return (
    <Part label={label} id={id}>
      <select
        id={id}
        required
        value={value}
        aria-describedby={error}
        onChange={(event) => onChange(event.target.value)}
        className={selectClass}
      >
        <option value="">{empty}</option>
        {value !== '' && !all.some((o) => o.id === value) && (
          <option value={value}>(not there any more)</option>
        )}
        {all.map((option) => (
          <option key={option.id} value={option.id}>
            {option.name}
          </option>
        ))}
      </select>
    </Part>
  );
}

const word = 'font-semibold text-slate-900';
const line = 'flex min-w-0 flex-wrap items-center gap-2 text-sm text-slate-700';

/**
 * The form of an automation, laid out as the sentence it makes: "When ...,
 * if ..., then ...". What can be asked and done follows from what starts it.
 * It posts the rule as JSON in one field; the server reads it with the same
 * `parseRule` as the preview below the form.
 */
export function AutomationForm({
  initial,
  choices,
  names,
  requestKey,
  errors,
  busy,
}: {
  initial: { name: string; enabled: boolean; draft: RuleDraft };
  choices: FormChoices;
  names: Names;
  /** on the form that makes one: a second post of it makes no second one */
  requestKey?: string;
  errors: RuleErrors | null;
  busy: boolean;
}) {
  const [draft, setDraft] = useState(initial.draft);
  const [adding, setAdding] = useState<ActionKind>('notify');
  const [dropped, setDropped] = useState(0);
  // errors name places in the lists that were posted; an edited row loses its error
  const [posted, setPosted] = useState<RuleDraft | null>(null);
  const conditionError = (c: ConditionDraft) =>
    errors?.conditions[posted?.conditions.indexOf(c) ?? -1];
  const actionError = (a: ActionDraft) => errors?.actions[posted?.actions.indexOf(a) ?? -1];

  // after adding, the cursor goes to the new row; after removing, to the button that adds
  const form = useRef<HTMLFormElement>(null);
  const [focus, setFocus] = useState<string | null>(null);
  useEffect(() => {
    if (focus === null) return;
    form.current?.querySelector<HTMLElement>(`[data-row="${focus}"]`)?.focus();
    setFocus(null);
  }, [focus]);

  const { trigger, conditions, actions } = draft;
  const kinds = actionsFor(trigger.kind);
  const toAdd = kinds.includes(adding) ? adding : kinds[0];
  const setTrigger = (edit: Partial<RuleDraft['trigger']>) =>
    setDraft((d) => ({ ...d, trigger: { ...d.trigger, ...edit } }));
  const setCondition = (id: string, edit: Partial<ConditionDraft>) =>
    setDraft((d) => ({
      ...d,
      conditions: d.conditions.map((c) => (c.id === id ? { ...c, ...edit } : c)),
    }));
  const setAction = (id: string, edit: Partial<ActionDraft>) =>
    setDraft((d) => ({
      ...d,
      actions: d.actions.map((a) => (a.id === id ? { ...a, ...edit } : a)),
    }));

  const value = fromRuleDraft(draft);
  const preview = parseRule(value);

  return (
    <Form method="post" ref={form} className="space-y-6" onSubmit={() => setPosted(draft)}>
      {errors?.list && (
        <p className="text-sm text-rose-700" role="alert">
          {errors.list}
        </p>
      )}

      <fieldset className="min-w-0 space-y-2">
        <legend className={cx(word, 'mb-2')}>When</legend>
        <div className={line}>
          <Part label="What starts it" id="trigger">
            <select
              id="trigger"
              value={trigger.kind}
              onChange={(event) => {
                const next = withTrigger(draft, event.target.value as TriggerKind);
                setDraft(next.draft);
                setDropped(next.dropped);
              }}
              className={selectClass}
            >
              {TRIGGER_KINDS.map((kind) => (
                <option key={kind} value={kind}>
                  {TRIGGERS[kind].title}
                </option>
              ))}
            </select>
          </Part>
          <TriggerFields trigger={trigger} error={errors?.trigger} onChange={setTrigger} />
        </div>
        {errors?.trigger && (
          <p id="trigger-error" className="text-sm text-rose-700" role="alert">
            {errors.trigger}
          </p>
        )}
        <p role="status" className="text-sm text-amber-800">
          {dropped > 0 &&
            `${dropped === 1 ? 'One part' : `${dropped} parts`} of the rule did not fit this start and ${dropped === 1 ? 'was' : 'were'} taken out.`}
        </p>
      </fieldset>

      <fieldset className="min-w-0 space-y-3">
        <legend className={cx(word, 'mb-2')}>
          If <span className="font-normal text-slate-600">(all of these hold)</span>
        </legend>
        {conditions.length === 0 && (
          <p className="text-sm text-slate-600">No conditions: it runs every time.</p>
        )}
        {conditions.length > 0 && (
          <ol className="space-y-2">
            {conditions.map((condition, i) => (
              <ConditionRow
                key={condition.id}
                condition={condition}
                number={i + 1}
                trigger={trigger.kind}
                choices={choices}
                error={conditionError(condition)}
                onChange={(edit) => setCondition(condition.id, edit)}
                onRemove={() => {
                  setDraft((d) => ({
                    ...d,
                    conditions: d.conditions.filter((c) => c.id !== condition.id),
                  }));
                  setFocus('add-condition');
                }}
              />
            ))}
          </ol>
        )}
        <Button
          type="button"
          variant="secondary"
          data-row="add-condition"
          aria-disabled={conditions.length >= MAX_CONDITIONS}
          onClick={() => {
            if (conditions.length >= MAX_CONDITIONS) return;
            const id = freshId();
            setDraft((d) => ({
              ...d,
              conditions: [...d.conditions, newCondition(trigger.kind, id)],
            }));
            setFocus(id);
          }}
        >
          Add a condition
        </Button>
        {conditions.length >= MAX_CONDITIONS && (
          <p className="text-xs text-slate-500">At most {MAX_CONDITIONS} conditions.</p>
        )}
      </fieldset>

      <fieldset className="min-w-0 space-y-3">
        <legend className={cx(word, 'mb-2')}>Then</legend>
        <ol className="space-y-2">
          {actions.map((action, i) => (
            <ActionRow
              key={action.id}
              action={action}
              number={i + 1}
              trigger={trigger.kind}
              choices={choices}
              error={actionError(action)}
              onChange={(edit) => setAction(action.id, edit)}
              onRemove={() => {
                setDraft((d) => ({ ...d, actions: d.actions.filter((a) => a.id !== action.id) }));
                setFocus('add-action');
              }}
            />
          ))}
        </ol>
        <div className={line}>
          <Part label="What to add" id="add-action">
            <select
              id="add-action"
              value={toAdd}
              onChange={(event) => setAdding(event.target.value as ActionKind)}
              className={selectClass}
            >
              {kinds.map((kind) => (
                <option key={kind} value={kind}>
                  {ACTION_OPTIONS[kind]}
                </option>
              ))}
            </select>
          </Part>
          <Button
            type="button"
            variant="secondary"
            data-row="add-action"
            aria-disabled={actions.length >= MAX_ACTIONS}
            onClick={() => {
              if (actions.length >= MAX_ACTIONS) return;
              const id = freshId();
              setDraft((d) => ({
                ...d,
                actions: [...d.actions, newAction(toAdd, trigger.kind, id)],
              }));
              setFocus(id);
            }}
          >
            Add
          </Button>
        </div>
        {actions.length >= MAX_ACTIONS && (
          <p className="text-xs text-slate-500">At most {MAX_ACTIONS} things to do.</p>
        )}
        {actions.some((a) => isPersonAction(a.kind)) && (
          <p className="text-sm text-slate-600">
            What is about a person only becomes a proposal. A manager sees the numbers and accepts
            or declines it.
          </p>
        )}
      </fieldset>

      <div className="space-y-4 border-t border-slate-100 pt-4">
        <p className="break-words rounded-md bg-slate-50 px-4 py-3 text-sm text-slate-800 ring-1 ring-slate-200">
          {preview.ok
            ? describeRule(preview.rule, names)
            : 'Fill in what is missing to read the whole sentence here.'}
        </p>
        <div className="space-y-1">
          <label htmlFor="name" className="block text-sm font-medium text-slate-700">
            Name
          </label>
          <Input
            id="name"
            name="name"
            defaultValue={initial.name}
            maxLength={MAX_NAME}
            aria-describedby={errors?.name ? 'name-error' : 'name-hint'}
          />
          <p id="name-hint" className="text-xs text-slate-500">
            For the list and the activity log. Left empty, it is called after what starts it.
          </p>
          {errors?.name && (
            <p id="name-error" className="text-xs text-rose-700" role="alert">
              {errors.name}
            </p>
          )}
        </div>
        <label className="flex items-start gap-2 text-sm text-slate-700">
          <input
            type="checkbox"
            name="enabled"
            defaultChecked={initial.enabled}
            className="mt-0.5"
          />
          <span>
            On. It turns itself off after {MAX_FAILURES} failed runs in a row and tells the person
            who made it.
          </span>
        </label>
        <input type="hidden" name="rule" value={JSON.stringify(value)} />
        {requestKey && <input type="hidden" name="requestKey" value={requestKey} />}
        <Button name="intent" value="save" disabled={busy}>
          Save
        </Button>
      </div>
    </Form>
  );
}

/** What the list to add from calls each action. */
const ACTION_OPTIONS: Record<ActionKind, string> = {
  notify: 'tell someone',
  batch_priority: 'set the priority of a batch',
  batch_pause: 'pause a batch',
  webhook: 'call a webhook',
  export: 'write a scheduled export',
  review_all: ACTIONS.review_all.title,
  take_off_queue: ACTIONS.take_off_queue.title,
};

function TriggerFields({
  trigger,
  error,
  onChange,
}: {
  trigger: RuleDraft['trigger'];
  error?: string;
  onChange: (edit: Partial<RuleDraft['trigger']>) => void;
}) {
  const describedBy = error ? 'trigger-error' : undefined;
  switch (trigger.kind) {
    case 'batch.completed':
    case 'task.adjudication':
    case 'submission.sent_back':
      return null;
    case 'gold.accuracy':
      return (
        <>
          <span>under</span>
          <NumberPart
            id="under"
            label="Percent of gold accuracy"
            value={trigger.under}
            min={1}
            max={100}
            error={describedBy}
            onChange={(under) => onChange({ under })}
          />
          <span>%, with at least</span>
          <NumberPart
            id="scored"
            label="Gold tasks scored at least"
            value={trigger.scored}
            min={MIN_GOLD_ATTEMPTS}
            max={MAX_SCORED}
            error={describedBy}
            onChange={(scored) => onChange({ scored })}
          />
          <span>gold tasks scored</span>
        </>
      );
    case 'queue.low':
      return (
        <>
          <span>with fewer than</span>
          <NumberPart
            id="under"
            label="Tasks left to hand out"
            value={trigger.under}
            min={1}
            max={MAX_QUEUE_LEFT}
            error={describedBy}
            onChange={(under) => onChange({ under })}
          />
          <span>tasks left to hand out</span>
        </>
      );
    case 'time':
      return (
        <>
          <Part label="Time, in UTC" id="at">
            <Input
              id="at"
              type="time"
              required
              value={trigger.at}
              aria-describedby={describedBy}
              onChange={(event) => onChange({ at: event.target.value })}
              className="w-32"
            />
          </Part>
          <span>UTC,</span>
          <Part label="Days" id="days">
            <select
              id="days"
              value={trigger.days}
              onChange={(event) => onChange({ days: event.target.value as Days })}
              className={selectClass}
            >
              {/* the keys that look like numbers would come first in an object */}
              {(['every', 'workdays', '1', '2', '3', '4', '5', '6', '7'] as const).map((days) => (
                <option key={days} value={days}>
                  {DAYS[days]}
                </option>
              ))}
            </select>
          </Part>
        </>
      );
  }
}

function Row({
  id,
  what,
  number,
  error,
  onRemove,
  children,
}: {
  id: string;
  what: string;
  number: number;
  error?: string;
  onRemove: () => void;
  children: ReactNode;
}) {
  return (
    <li>
      <div
        role="group"
        aria-label={`${what} ${number}`}
        tabIndex={-1}
        data-row={id}
        className={cx(line, 'rounded-md p-3 ring-1 ring-slate-200')}
      >
        {number > 1 && <span>and</span>}
        {children}
        <Button
          type="button"
          variant="ghost"
          onClick={onRemove}
          aria-label={`Remove ${what.toLowerCase()} ${number}`}
          className="ml-auto"
        >
          Remove
        </Button>
      </div>
      {error && (
        <p id={`${id}-error`} className="mt-2 text-sm text-rose-700" role="alert">
          {error}
        </p>
      )}
    </li>
  );
}

function ConditionRow({
  condition,
  number,
  trigger,
  choices,
  error,
  onChange,
  onRemove,
}: {
  condition: ConditionDraft;
  number: number;
  trigger: TriggerKind;
  choices: FormChoices;
  error?: string;
  onChange: (edit: Partial<ConditionDraft>) => void;
  onRemove: () => void;
}) {
  const { id, fact, op, value } = condition;
  const about = FACTS[fact];
  const errorId = error ? `${id}-error` : undefined;
  const unit = 'unit' in about ? about.unit : null;
  return (
    <Row id={id} what="Condition" number={number} error={error} onRemove={onRemove}>
      <Part label="What to look at" id={`${id}-fact`}>
        <select
          id={`${id}-fact`}
          value={fact}
          onChange={(event) => {
            const next = event.target.value as FactName;
            onChange({ fact: next, op: operatorsFor(next)[0], value: '' });
          }}
          className={selectClass}
        >
          {factsFor(trigger).map((name) => (
            <option key={name} value={name}>
              {FACTS[name].label}
            </option>
          ))}
        </select>
      </Part>
      <Part label="How to compare" id={`${id}-op`}>
        <select
          id={`${id}-op`}
          value={op}
          onChange={(event) => onChange({ op: event.target.value as Operator })}
          className={selectClass}
        >
          {operatorsFor(fact).map((name) => (
            <option key={name} value={name}>
              {OPERATORS[name]}
            </option>
          ))}
        </select>
      </Part>
      {about.type === 'number' ? (
        <NumberPart
          id={`${id}-value`}
          label={unit ? `Value, in ${unit}` : 'Value'}
          value={value}
          min={about.min}
          max={about.max}
          error={errorId}
          onChange={(next) => onChange({ value: next })}
        />
      ) : (
        <NamedPart
          id={`${id}-value`}
          label={about.type === 'batch' ? 'Batch' : 'Annotator'}
          empty={about.type === 'batch' ? 'Pick a batch' : 'Pick a person'}
          value={value}
          options={about.type === 'batch' ? choices.batches : choices.annotators}
          error={errorId}
          onChange={(next) => onChange({ value: next })}
        />
      )}
      {unit && <span>{unit}</span>}
    </Row>
  );
}

function ActionRow({
  action,
  number,
  error,
  onChange,
  onRemove,
  ...about
}: {
  action: ActionDraft;
  number: number;
  trigger: TriggerKind;
  choices: FormChoices;
  error?: string;
  onChange: (edit: Partial<ActionDraft>) => void;
  onRemove: () => void;
}) {
  const errorId = error ? `${action.id}-error` : undefined;
  return (
    <Row id={action.id} what="Action" number={number} error={error} onRemove={onRemove}>
      <ActionFields action={action} errorId={errorId} onChange={onChange} {...about} />
    </Row>
  );
}

/** The fields of each kind of action. The switch has every kind and no default. */
function ActionFields({
  action,
  trigger,
  choices,
  errorId,
  onChange,
}: {
  action: ActionDraft;
  trigger: TriggerKind;
  choices: FormChoices;
  errorId?: string;
  onChange: (edit: Partial<ActionDraft>) => void;
}) {
  const { id } = action;
  const batch = (
    <NamedPart
      id={`${id}-batch`}
      label="Batch"
      empty="Pick a batch"
      value={action.batch}
      options={choices.batches}
      first={TRIGGERS[trigger].batch ? { id: THAT_BATCH, name: 'that batch' } : undefined}
      error={errorId}
      onChange={(next) => onChange({ batch: next })}
    />
  );
  switch (action.kind) {
    case 'notify':
      return (
        <>
          <span>tell</span>
          <Part label="Who is told" id={`${id}-to`}>
            <select
              id={`${id}-to`}
              value={action.to}
              aria-describedby={errorId}
              onChange={(event) => onChange({ to: event.target.value })}
              className={selectClass}
            >
              {Object.entries(RECIPIENTS).map(([to, label]) => (
                <option key={to} value={to}>
                  {label}
                </option>
              ))}
              {action.to.startsWith('person:') &&
                !choices.recipients.some((r) => `person:${r.id}` === action.to) && (
                  <option value={action.to}>(someone who can no longer be told)</option>
                )}
              {choices.recipients.map((person) => (
                <option key={person.id} value={`person:${person.id}`}>
                  {person.name}
                </option>
              ))}
            </select>
          </Part>
          <span className="w-full min-w-0">
            <label htmlFor={`${id}-message`} className="block text-xs text-slate-600">
              A sentence of your own, after what happened (optional)
            </label>
            <Input
              id={`${id}-message`}
              value={action.message}
              maxLength={MAX_MESSAGE}
              onChange={(event) => onChange({ message: event.target.value })}
            />
          </span>
        </>
      );
    case 'batch_priority':
      return (
        <>
          <span>set the priority of</span>
          {batch}
          <span>to</span>
          <NumberPart
            id={`${id}-priority`}
            label="Priority"
            value={action.priority}
            min={-MAX_BATCH_PRIORITY}
            max={MAX_BATCH_PRIORITY}
            error={errorId}
            onChange={(priority) => onChange({ priority })}
          />
        </>
      );
    case 'batch_pause':
      return (
        <>
          <span>pause</span>
          {batch}
        </>
      );
    case 'webhook':
      return (
        <>
          <span>{ACTIONS.webhook.title}</span>
          <NamedPart
            id={`${id}-webhook`}
            label="Webhook"
            empty={
              choices.webhooks.length > 0
                ? 'Pick a webhook'
                : 'No webhooks yet: make one in the settings'
            }
            value={action.webhook}
            options={choices.webhooks}
            error={errorId}
            onChange={(next) => onChange({ webhook: next })}
          />
        </>
      );
    case 'export':
      return (
        <>
          <span>{ACTIONS.export.title}</span>
          <NamedPart
            id={`${id}-schedule`}
            label="Scheduled export"
            empty={
              choices.exports.length > 0
                ? 'Pick an export'
                : 'No scheduled exports yet: make one on the Export tab'
            }
            value={action.schedule}
            options={choices.exports}
            error={errorId}
            onChange={(next) => onChange({ schedule: next })}
          />
        </>
      );
    case 'review_all':
    case 'take_off_queue':
      return <span>{ACTIONS[action.kind].title}</span>;
  }
}
