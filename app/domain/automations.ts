/**
 * Automations: "When ..., if ..., then ...". What can start one, what it can
 * ask, what it can do, how a rule is read from the form and from the
 * database, and the sentences the pages, the notifications and the audit
 * trail say about it. Nothing here reads or writes data
 * (models/automations.server.ts does).
 */
import { z } from 'zod';

import { round } from './geometry';
import { MIN_GOLD_ATTEMPTS } from './gold';
import { MAX_BATCH_PRIORITY } from './queue-order';

// What starts one ---------------------------------------------------------------

/** Every trigger: how the form names it, and what an event of it is about. */
export const TRIGGERS = {
  'batch.completed': { title: 'a batch is done', batch: true, person: false },
  'task.adjudication': { title: 'a task goes to adjudication', batch: true, person: false },
  'submission.sent_back': { title: 'a submission is sent back', batch: true, person: true },
  'gold.accuracy': { title: 'someone’s gold accuracy drops', batch: false, person: true },
  'queue.low': { title: 'the queue is nearly empty', batch: false, person: false },
  time: { title: 'the time is', batch: false, person: false },
} as const;

export type TriggerKind = keyof typeof TRIGGERS;
export const TRIGGER_KINDS = Object.keys(TRIGGERS) as TriggerKind[];

export function isTrigger(value: unknown): value is TriggerKind {
  return typeof value === 'string' && Object.hasOwn(TRIGGERS, value);
}

/** The days a time of day counts on. 1 is Monday, as in ISO weeks. */
export const DAYS = {
  every: 'every day',
  workdays: 'Monday to Friday',
  '1': 'Mondays',
  '2': 'Tuesdays',
  '3': 'Wednesdays',
  '4': 'Thursdays',
  '5': 'Fridays',
  '6': 'Saturdays',
  '7': 'Sundays',
} as const;

export type Days = keyof typeof DAYS;

export type Trigger =
  | { kind: 'batch.completed' | 'task.adjudication' | 'submission.sent_back' }
  | {
      kind: 'gold.accuracy';
      /** percent */
      under: number;
      /** gold tasks that must be scored before the accuracy means anything */
      scored: number;
    }
  | { kind: 'queue.low'; under: number }
  | { kind: 'time'; at: string; days: Days };

export const MAX_SCORED = 100;
export const MAX_QUEUE_LEFT = 10_000;

// What it can ask ---------------------------------------------------------------

type NumberFact = {
  type: 'number';
  label: string;
  unit?: '%';
  min: number;
  max: number;
  triggers: readonly TriggerKind[];
};
type NamedFact = {
  type: 'batch' | 'person';
  label: string;
  triggers: readonly TriggerKind[];
};

const COUNT = { type: 'number', min: 0, max: 1_000_000 } as const;
const AT_ANY = TRIGGER_KINDS;

/**
 * What a condition can be about. The first group belongs to the event and is
 * kept as it was then; the counts of the project are taken when the run's
 * turn comes, a moment later.
 */
export const FACTS = {
  batch: {
    type: 'batch',
    label: 'the batch',
    triggers: ['batch.completed', 'task.adjudication', 'submission.sent_back'],
  },
  person: {
    type: 'person',
    label: 'the annotator',
    triggers: ['submission.sent_back', 'gold.accuracy'],
  },
  batchTasks: {
    ...COUNT,
    label: 'the number of tasks in the batch',
    triggers: ['batch.completed'],
  },
  agreement: {
    type: 'number',
    label: 'the agreement of the answers',
    unit: '%',
    min: 0,
    max: 100,
    triggers: ['task.adjudication'],
  },
  qaScore: {
    type: 'number',
    label: 'the QA score',
    min: 1,
    max: 5,
    triggers: ['submission.sent_back'],
  },
  timesSentBack: {
    ...COUNT,
    label: 'how often this submission was sent back',
    triggers: ['submission.sent_back'],
  },
  sentBackLately: {
    ...COUNT,
    label: 'how often the annotator’s work was sent back in the last 7 days',
    triggers: ['submission.sent_back'],
  },
  toReview: { ...COUNT, label: 'the number of submissions waiting for review', triggers: AT_ANY },
  toAdjudicate: {
    ...COUNT,
    label: 'the number of tasks waiting for adjudication',
    triggers: AT_ANY,
  },
  tasksLeft: { ...COUNT, label: 'the number of tasks left to hand out', triggers: AT_ANY },
} as const satisfies Record<string, NumberFact | NamedFact>;

export type FactName = keyof typeof FACTS;
/** The facts that are counted when the run's turn comes. */
export const COUNTED_FACTS = ['toReview', 'toAdjudicate', 'tasksLeft'] as const;

export function factsFor(trigger: TriggerKind): FactName[] {
  return (Object.keys(FACTS) as FactName[]).filter((name) =>
    (FACTS[name].triggers as readonly TriggerKind[]).includes(trigger),
  );
}

export const OPERATORS = {
  at_least: 'is at least',
  at_most: 'is at most',
  is: 'is',
  is_not: 'is not',
} as const;

export type Operator = keyof typeof OPERATORS;

export function operatorsFor(fact: FactName): Operator[] {
  return FACTS[fact].type === 'number' ? ['at_least', 'at_most'] : ['is', 'is_not'];
}

export type Condition = { fact: FactName; op: Operator; value: number | string };

/**
 * What is known about one event. `accuracy` is a share from 0 to 1, as the
 * quality page has it; `agreement` a whole percentage. Never an answer, and
 * never which task was gold.
 */
export type EventFacts = {
  batchId?: string;
  batchName?: string;
  batchTasks?: number;
  taskId?: string;
  position?: number;
  agreement?: number | null;
  userId?: string;
  userName?: string;
  qaScore?: number | null;
  timesSentBack?: number;
  sentBackLately?: number;
  accuracy?: number;
  scored?: number;
  under?: number;
  toReview?: number;
  toAdjudicate?: number;
  tasksLeft?: number;
  day?: string;
  at?: string;
};

function actual(fact: FactName, facts: EventFacts): number | string | null {
  if (fact === 'batch') return facts.batchId ?? null;
  if (fact === 'person') return facts.userId ?? null;
  return facts[fact] ?? null;
}

/** Whether a condition holds. What is not known never holds, whichever way it is asked. */
export function holds(condition: Condition, facts: EventFacts): boolean {
  const value = actual(condition.fact, facts);
  if (value === null) return false;
  switch (condition.op) {
    case 'at_least':
      return Number(value) >= Number(condition.value);
    case 'at_most':
      return Number(value) <= Number(condition.value);
    case 'is':
      return value === condition.value;
    case 'is_not':
      return value !== condition.value;
  }
}

/** The first condition that does not hold; null when all of them do. */
export function firstUnmet(conditions: Condition[], facts: EventFacts): Condition | null {
  return conditions.find((condition) => !holds(condition, facts)) ?? null;
}

// Crossing a value ----------------------------------------------------------------

/**
 * What a new reading means for something that is watched for dropping under a
 * value. It fires when it gets there, not while it stays there, and it can
 * fire again after it was back. A reading from too few scores says nothing:
 * neither that it dropped nor that it is back.
 */
export function crossing(
  reading: { value: number | null; count?: number },
  rule: { under: number; count?: number },
  wasUnder: boolean,
): 'fire' | 'back' | 'none' {
  if (reading.value === null || (reading.count ?? 0) < (rule.count ?? 0)) return 'none';
  const isUnder = reading.value < rule.under;
  if (isUnder === wasUnder) return 'none';
  return isUnder ? 'fire' : 'back';
}

// What it can do ------------------------------------------------------------------

/**
 * Every action. `person`: the event must be about one. A `proposal` acts on a
 * person, so the automation only proposes it and a manager decides. What goes
 * `outside` the portal is not offered for gold accuracy: nobody there may
 * learn that there is gold. A new action is a row here, its fields in `actionShape`,
 * `ActionDraft`, the form's `ActionFields`, and its code in `ACTION_RUNNERS`
 * (models/automation-actions.server.ts); TypeScript asks for all of them.
 */
export const ACTIONS = {
  notify: { title: 'tell', person: false, proposal: false, outside: false },
  batch_priority: { title: 'set the priority of', person: false, proposal: false, outside: false },
  batch_pause: { title: 'pause', person: false, proposal: false, outside: false },
  webhook: { title: 'call the webhook', person: false, proposal: false, outside: true },
  export: { title: 'write the scheduled export', person: false, proposal: false, outside: true },
  review_all: {
    title: 'propose to review all of their work',
    person: true,
    proposal: true,
    outside: false,
  },
  take_off_queue: {
    title: 'propose to give them no new tasks',
    person: true,
    proposal: true,
    outside: false,
  },
} as const;

export type ActionKind = keyof typeof ACTIONS;
export const ACTION_KINDS = Object.keys(ACTIONS) as ActionKind[];

export const PERSON_ACTIONS = ['review_all', 'take_off_queue'] as const;
export type PersonAction = (typeof PERSON_ACTIONS)[number];

export function isPersonAction(value: unknown): value is PersonAction {
  return (PERSON_ACTIONS as readonly unknown[]).includes(value);
}

/** The batch the event is about, in place of the id of one. */
export const THAT_BATCH = 'event';

/** Groups that can be told. Anyone else is `person:<id>`. Never annotators. */
export const RECIPIENTS = {
  managers: 'the admins and project managers',
  reviewers: 'the reviewers of the project',
  maker: 'whoever made this automation',
} as const;

export type Action =
  | { kind: 'notify'; to: string; message: string }
  | { kind: 'batch_priority'; batch: string; priority: number }
  | { kind: 'batch_pause'; batch: string }
  | { kind: 'webhook'; webhook: string }
  | { kind: 'export'; schedule: string }
  | { kind: 'review_all' }
  | { kind: 'take_off_queue' };

export function actionsFor(trigger: TriggerKind): ActionKind[] {
  return ACTION_KINDS.filter(
    (kind) =>
      (!ACTIONS[kind].person || TRIGGERS[trigger].person) &&
      !(ACTIONS[kind].outside && trigger === 'gold.accuracy'),
  );
}

export type Rule = { trigger: Trigger; conditions: Condition[]; actions: Action[] };

export const MAX_CONDITIONS = 5;
export const MAX_ACTIONS = 5;
export const MAX_MESSAGE = 300;
export const MAX_NAME = 80;

/** Runs, with what they did, and their jobs are removed after this. */
export const RUNS_KEPT_DAYS = 90;

/** Failed runs in a row after which an automation turns itself off. */
export const MAX_FAILURES = 3;

// Reading a rule ------------------------------------------------------------------

/** A number typed into a field; an empty field is no number, not zero. */
const typed = (min: number, max: number, what: string) => {
  const message = `${what} is a whole number from ${min} to ${max}`;
  return z.preprocess(
    (raw) => (typeof raw === 'string' ? (raw.trim() === '' ? NaN : Number(raw)) : raw),
    z.number({ error: message }).int(message).min(min, message).max(max, message),
  );
};

const daysShape = z.enum(Object.keys(DAYS) as [Days, ...Days[]], { error: 'Pick the days' });

const triggerShape = z.discriminatedUnion(
  'kind',
  [
    z.object({ kind: z.literal('batch.completed') }),
    z.object({ kind: z.literal('task.adjudication') }),
    z.object({ kind: z.literal('submission.sent_back') }),
    z.object({
      kind: z.literal('gold.accuracy'),
      under: typed(1, 100, 'The accuracy'),
      scored: typed(MIN_GOLD_ATTEMPTS, MAX_SCORED, 'The number of scored gold tasks'),
    }),
    z.object({
      kind: z.literal('queue.low'),
      under: typed(1, MAX_QUEUE_LEFT, 'The number of tasks left'),
    }),
    z.object({
      kind: z.literal('time'),
      at: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'The time is hours and minutes, as 08:00'),
      days: daysShape,
    }),
  ],
  { error: 'Pick what starts it' },
);

const batchShape = z.string({ error: 'Pick a batch' }).min(1, 'Pick a batch').max(100);

/** Every kind of action and its fields; the type makes sure none is missing. */
const actionShapes: { [K in ActionKind]: z.ZodType<Extract<Action, { kind: K }>> } = {
  notify: z.object({
    kind: z.literal('notify'),
    to: z.string({ error: 'Pick who is told' }).min(1, 'Pick who is told').max(100),
    message: z
      .string()
      .trim()
      .max(MAX_MESSAGE, `Keep the message under ${MAX_MESSAGE} characters`)
      .default(''),
  }) as z.ZodType<Extract<Action, { kind: 'notify' }>>,
  batch_priority: z.object({
    kind: z.literal('batch_priority'),
    batch: batchShape,
    priority: typed(-MAX_BATCH_PRIORITY, MAX_BATCH_PRIORITY, 'The priority'),
  }) as z.ZodType<Extract<Action, { kind: 'batch_priority' }>>,
  batch_pause: z.object({ kind: z.literal('batch_pause'), batch: batchShape }),
  webhook: z.object({
    kind: z.literal('webhook'),
    webhook: z.string({ error: 'Pick a webhook' }).min(1, 'Pick a webhook').max(100),
  }),
  export: z.object({
    kind: z.literal('export'),
    schedule: z.string({ error: 'Pick an export' }).min(1, 'Pick an export').max(100),
  }),
  review_all: z.object({ kind: z.literal('review_all') }),
  take_off_queue: z.object({ kind: z.literal('take_off_queue') }),
};

type Read<T> = { ok: true; value: T } | { ok: false; error: string };

const field = (raw: unknown, name: string): unknown =>
  typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>)[name] : undefined;

function read<T>(shape: z.ZodType<T>, raw: unknown): Read<T> {
  const parsed = shape.safeParse(raw);
  return parsed.success
    ? { ok: true, value: parsed.data }
    : { ok: false, error: parsed.error.issues[0].message };
}

function readCondition(raw: unknown, trigger: TriggerKind): Read<Condition> {
  const fact = field(raw, 'fact') as FactName;
  if (!factsFor(trigger).includes(fact)) {
    return { ok: false, error: 'This cannot be asked about what starts the automation' };
  }
  const op = field(raw, 'op') as Operator;
  if (!operatorsFor(fact).includes(op)) return { ok: false, error: 'Pick how to compare' };
  const about: NumberFact | NamedFact = FACTS[fact];
  if (about.type !== 'number') {
    const value = field(raw, 'value');
    if (typeof value !== 'string' || value === '' || value.length > 100) {
      return { ok: false, error: about.type === 'batch' ? 'Pick a batch' : 'Pick a person' };
    }
    return { ok: true, value: { fact, op, value } };
  }
  const number = read(typed(about.min, about.max, 'The value'), field(raw, 'value'));
  return number.ok ? { ok: true, value: { fact, op, value: number.value } } : number;
}

function readAction(raw: unknown, trigger: TriggerKind): Read<Action> {
  const kind = field(raw, 'kind') as ActionKind;
  if (!actionsFor(trigger).includes(kind)) {
    return { ok: false, error: 'This cannot be done about what starts the automation' };
  }
  const action = read<Action>(actionShapes[kind], raw);
  if (action.ok && batchOf(action.value) === THAT_BATCH && !TRIGGERS[trigger].batch) {
    return { ok: false, error: 'Pick a batch: what starts the automation is not about one' };
  }
  return action;
}

function batchOf(action: Action): string | null {
  return 'batch' in action ? action.batch : null;
}

/** What a rule may name, so that it cannot name another project's batches or people. */
export type Known = {
  batches: ReadonlySet<string>;
  annotators: ReadonlySet<string>;
  recipients: ReadonlySet<string>;
  webhooks: ReadonlySet<string>;
  exports: ReadonlySet<string>;
};

/** Errors by place: `trigger`, `name`, `list`, and the number of a condition or an action. */
export type RuleErrors = {
  name?: string;
  trigger?: string;
  list?: string;
  conditions: Record<number, string>;
  actions: Record<number, string>;
};

/**
 * Reads a rule. With `known` it is one that someone typed, and what it names
 * has to be there; without, it comes from the database, where a batch or a
 * person may have gone since.
 */
export function parseRule(
  raw: unknown,
  known?: Known,
): { ok: true; rule: Rule } | { ok: false; errors: RuleErrors } {
  const errors: RuleErrors = { conditions: {}, actions: {} };
  const trigger = read(triggerShape, field(raw, 'trigger'));
  if (!trigger.ok) return { ok: false, errors: { ...errors, trigger: trigger.error } };
  const kind = trigger.value.kind;

  const lists = { conditions: field(raw, 'conditions'), actions: field(raw, 'actions') };
  if (!Array.isArray(lists.conditions) || !Array.isArray(lists.actions)) {
    return { ok: false, errors: { ...errors, list: 'The automation could not be read' } };
  }
  if (lists.conditions.length > MAX_CONDITIONS || lists.actions.length > MAX_ACTIONS) {
    errors.list = `At most ${MAX_CONDITIONS} conditions and ${MAX_ACTIONS} actions`;
  } else if (lists.actions.length === 0) {
    errors.list = 'Add at least one thing to do';
  }

  const conditions: Condition[] = [];
  for (const [i, item] of lists.conditions.slice(0, MAX_CONDITIONS).entries()) {
    const condition = readCondition(item, kind);
    if (!condition.ok) {
      errors.conditions[i] = condition.error;
      continue;
    }
    const { fact, value } = condition.value;
    if (known && fact === 'batch' && !known.batches.has(String(value))) {
      errors.conditions[i] = 'That batch is not in the project any more';
    }
    if (known && fact === 'person' && !known.annotators.has(String(value))) {
      errors.conditions[i] = 'That person is not in the organisation any more';
    }
    conditions.push(condition.value);
  }

  const actions: Action[] = [];
  for (const [i, item] of lists.actions.slice(0, MAX_ACTIONS).entries()) {
    const action = readAction(item, kind);
    if (!action.ok) {
      errors.actions[i] = action.error;
      continue;
    }
    const batch = batchOf(action.value);
    if (known && batch !== null && batch !== THAT_BATCH && !known.batches.has(batch)) {
      errors.actions[i] = 'That batch is not in the project any more';
    }
    if (
      known &&
      action.value.kind === 'notify' &&
      !Object.hasOwn(RECIPIENTS, action.value.to) &&
      !known.recipients.has(action.value.to.replace(/^person:/, ''))
    ) {
      errors.actions[i] = 'Only admins, project managers and reviewers can be told';
    }
    if (known && action.value.kind === 'webhook' && !known.webhooks.has(action.value.webhook)) {
      errors.actions[i] = 'That webhook is not in the project any more';
    }
    if (known && action.value.kind === 'export' && !known.exports.has(action.value.schedule)) {
      errors.actions[i] = 'That export is not in the project any more';
    }
    if (actions.some((other) => JSON.stringify(other) === JSON.stringify(action.value))) {
      errors.actions[i] = 'This is in the list twice';
    }
    actions.push(action.value);
  }

  const wrong =
    errors.list || Object.keys(errors.conditions).length || Object.keys(errors.actions).length;
  if (wrong) return { ok: false, errors };
  return { ok: true, rule: { trigger: trigger.value, conditions, actions } };
}

/** Reads what the form posted: a name and the rule as JSON. */
export function parseAutomationForm(
  form: FormData,
  known: Known,
):
  | { ok: true; value: { name: string; rule: Rule; enabled: boolean } }
  | { ok: false; errors: RuleErrors } {
  let raw: unknown = null;
  try {
    raw = JSON.parse(String(form.get('rule') ?? ''));
  } catch {
    // not JSON: parseRule says that it cannot be read
  }
  const name = String(form.get('name') ?? '').trim();
  const parsed = parseRule(raw, known);
  const long = name.length > MAX_NAME ? `Keep the name under ${MAX_NAME} characters` : undefined;
  if (!parsed.ok) return { ok: false, errors: { ...parsed.errors, name: long } };
  if (long) return { ok: false, errors: { conditions: {}, actions: {}, name: long } };
  return { ok: true, value: { name, rule: parsed.rule, enabled: form.get('enabled') === 'on' } };
}

/** The columns of a stored automation as a rule; null when they no longer make one. */
export function storedRule(row: {
  trigger: string;
  settings: unknown;
  conditions: unknown;
  actions: unknown;
}): Rule | null {
  const settings = typeof row.settings === 'object' ? row.settings : {};
  const parsed = parseRule({
    trigger: { ...settings, kind: row.trigger },
    conditions: row.conditions,
    actions: row.actions,
  });
  return parsed.ok ? parsed.rule : null;
}

// The form ------------------------------------------------------------------------

/** What the fields of the form hold: text, so that a half-typed number is no problem. */
export type ConditionDraft = { id: string; fact: FactName; op: Operator; value: string };
export type ActionDraft = {
  id: string;
  kind: ActionKind;
  to: string;
  message: string;
  batch: string;
  priority: string;
  webhook: string;
  schedule: string;
};
export type RuleDraft = {
  trigger: { kind: TriggerKind; under: string; scored: string; at: string; days: Days };
  conditions: ConditionDraft[];
  actions: ActionDraft[];
};

/** The settings a trigger starts with in the form. */
const START: Record<TriggerKind, { under: string; scored: string }> = {
  'batch.completed': { under: '', scored: '' },
  'task.adjudication': { under: '', scored: '' },
  'submission.sent_back': { under: '', scored: '' },
  'gold.accuracy': { under: '70', scored: '5' },
  'queue.low': { under: '20', scored: '' },
  time: { under: '', scored: '' },
};

export function newCondition(trigger: TriggerKind, id: string): ConditionDraft {
  const fact = factsFor(trigger)[0];
  return { id, fact, op: operatorsFor(fact)[0], value: '' };
}

export function newAction(kind: ActionKind, trigger: TriggerKind, id: string): ActionDraft {
  return {
    id,
    kind,
    to: 'managers',
    message: '',
    batch: TRIGGERS[trigger].batch ? THAT_BATCH : '',
    priority: '',
    webhook: '',
    schedule: '',
  };
}

/** The form for a new automation. */
export function emptyDraft(trigger: TriggerKind = 'batch.completed'): RuleDraft {
  return {
    trigger: { kind: trigger, ...START[trigger], at: '08:00', days: 'every' },
    conditions: [],
    actions: [newAction('notify', trigger, 'a1')],
  };
}

/** Ready-made starts for the form, for the first things people ask for. */
export const EXAMPLES: Record<string, { title: string; draft: () => RuleDraft }> = {
  'batch-done': {
    title: 'When a batch is done, tell the managers',
    draft: () => emptyDraft('batch.completed'),
  },
  'low-gold': {
    title:
      'When someone’s gold accuracy drops, propose to review all of their work and to stop giving them tasks',
    draft: () => ({
      ...emptyDraft('gold.accuracy'),
      actions: [
        newAction('review_all', 'gold.accuracy', 'a1'),
        newAction('take_off_queue', 'gold.accuracy', 'a2'),
      ],
    }),
  },
  morning: {
    title: 'In the morning, tell the reviewers when much is waiting',
    draft: () => {
      const start = emptyDraft('time');
      return {
        trigger: { ...start.trigger, days: 'workdays' },
        conditions: [{ id: 'c1', fact: 'toReview', op: 'at_least', value: '50' }],
        actions: [{ ...start.actions[0], to: 'reviewers' }],
      };
    },
  },
};

/**
 * The form after another trigger was picked: what does not fit it is left
 * out, and `dropped` says how many parts that were.
 */
export function withTrigger(
  draft: RuleDraft,
  kind: TriggerKind,
): { draft: RuleDraft; dropped: number } {
  const conditions = draft.conditions.filter((c) => factsFor(kind).includes(c.fact));
  const actions = draft.actions
    .filter((a) => actionsFor(kind).includes(a.kind))
    .map((a) => (a.batch === THAT_BATCH && !TRIGGERS[kind].batch ? { ...a, batch: '' } : a));
  const dropped =
    draft.conditions.length - conditions.length + (draft.actions.length - actions.length);
  return {
    draft: { trigger: { ...draft.trigger, kind, ...START[kind] }, conditions, actions },
    dropped,
  };
}

/** What the form posts: only the fields the chosen kinds have. */
export function fromRuleDraft(draft: RuleDraft): unknown {
  const { kind, under, scored, at, days } = draft.trigger;
  const trigger = (): object => {
    switch (kind) {
      case 'batch.completed':
      case 'task.adjudication':
      case 'submission.sent_back':
        return { kind };
      case 'gold.accuracy':
        return { kind, under, scored };
      case 'queue.low':
        return { kind, under };
      case 'time':
        return { kind, at, days };
    }
  };
  const action = (a: ActionDraft): object => {
    switch (a.kind) {
      case 'notify':
        return { kind: a.kind, to: a.to, message: a.message };
      case 'batch_priority':
        return { kind: a.kind, batch: a.batch, priority: a.priority };
      case 'batch_pause':
        return { kind: a.kind, batch: a.batch };
      case 'webhook':
        return { kind: a.kind, webhook: a.webhook };
      case 'export':
        return { kind: a.kind, schedule: a.schedule };
      case 'review_all':
      case 'take_off_queue':
        return { kind: a.kind };
    }
  };
  return {
    trigger: trigger(),
    conditions: draft.conditions.map(({ fact, op, value }) => ({ fact, op, value })),
    actions: draft.actions.map(action),
  };
}

export function toRuleDraft(rule: Rule): RuleDraft {
  const start = emptyDraft(rule.trigger.kind).trigger;
  const text = Object.fromEntries(
    Object.entries(rule.trigger).map(([name, value]) => [name, String(value)]),
  );
  return {
    trigger: { ...start, ...text } as RuleDraft['trigger'],
    conditions: rule.conditions.map((c, i) => ({ ...c, id: `c${i}`, value: String(c.value) })),
    actions: rule.actions.map((action, i) => ({
      ...newAction(action.kind, rule.trigger.kind, `a${i}`),
      ...(Object.fromEntries(
        Object.entries(action).map(([name, value]) => [name, String(value)]),
      ) as Partial<ActionDraft>),
    })),
  };
}

// Sentences -----------------------------------------------------------------------

/** The names of the batches, people, webhooks (their hosts) and exports a rule mentions, by id. */
export type Names = {
  batches: Record<string, string>;
  people: Record<string, string>;
  webhooks: Record<string, string>;
  exports: Record<string, string>;
};

const plural = (n: number, one: string, many = `${one}s`) =>
  `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/** A share as the percentage people compare with a limit: 69.96%, not 70%. */
export function sharePercent(share: number): string {
  return `${round(share * 100, 2)}%`;
}

export function describeTrigger(trigger: Trigger): string {
  switch (trigger.kind) {
    case 'batch.completed':
    case 'task.adjudication':
    case 'submission.sent_back':
      return TRIGGERS[trigger.kind].title;
    case 'gold.accuracy':
      return `someone’s gold accuracy drops under ${trigger.under}%, with at least ${trigger.scored} gold tasks scored`;
    case 'queue.low':
      return trigger.under === 1
        ? 'no task is left to hand out'
        : `fewer than ${plural(trigger.under, 'task')} are left to hand out`;
    case 'time':
      return `it is ${trigger.at} UTC, ${DAYS[trigger.days]}`;
  }
}

const quoted = (name: string) => `“${name}”`;

export function describeCondition(condition: Condition, names: Names): string {
  const about: NumberFact | NamedFact = FACTS[condition.fact];
  const id = String(condition.value);
  const value = (): string => {
    switch (about.type) {
      case 'number':
        return `${Number(condition.value).toLocaleString('en-US')}${about.unit ?? ''}`;
      case 'batch':
        return Object.hasOwn(names.batches, id)
          ? quoted(names.batches[id])
          : 'a batch that is gone';
      case 'person':
        return Object.hasOwn(names.people, id) ? names.people[id] : 'someone who is gone';
    }
  };
  return `${about.label} ${OPERATORS[condition.op]} ${value()}`;
}

function describeBatch(batch: string, names: Names): string {
  if (batch === THAT_BATCH) return 'that batch';
  return Object.hasOwn(names.batches, batch)
    ? quoted(names.batches[batch])
    : 'a batch that is gone';
}

export function describeRecipients(to: string, names: Names): string {
  if (Object.hasOwn(RECIPIENTS, to)) return RECIPIENTS[to as keyof typeof RECIPIENTS];
  const id = to.replace(/^person:/, '');
  return Object.hasOwn(names.people, id) ? names.people[id] : 'someone who is gone';
}

export function describeAction(action: Action, names: Names): string {
  switch (action.kind) {
    case 'notify':
      return `tell ${describeRecipients(action.to, names)}`;
    case 'batch_priority':
      return `set the priority of ${describeBatch(action.batch, names)} to ${action.priority}`;
    case 'batch_pause':
      return `pause ${describeBatch(action.batch, names)}`;
    case 'webhook':
      return Object.hasOwn(names.webhooks, action.webhook)
        ? `call the webhook to ${names.webhooks[action.webhook]}`
        : 'call a webhook that is gone';
    case 'export':
      return Object.hasOwn(names.exports, action.schedule)
        ? `write the scheduled export ${quoted(names.exports[action.schedule])}`
        : 'write a scheduled export that is gone';
    case 'review_all':
    case 'take_off_queue':
      return ACTIONS[action.kind].title;
  }
}

/** The whole rule as the sentence the form was. */
export function describeRule(rule: Rule, names: Names): string {
  const conditions = rule.conditions.map((c) => describeCondition(c, names));
  const actions = rule.actions.map((a) => describeAction(a, names));
  return `When ${describeTrigger(rule.trigger)},${
    conditions.length ? ` if ${conditions.join(' and ')},` : ''
  } then ${actions.join(', and ')}.`;
}

/** The name an automation gets when nobody gave it one. */
export function defaultName(rule: Rule): string {
  const text = describeTrigger(rule.trigger);
  return `When ${text}`.slice(0, MAX_NAME);
}

/**
 * What happened, for a notification: who and what, and no measured number,
 * since a notice can be read long after its reader lost the role that sees
 * them.
 */
export function describeEvent(trigger: string, facts: EventFacts): string {
  const batch = facts.batchName ? `the batch ${quoted(facts.batchName)}` : 'a batch';
  const task = facts.position === undefined ? 'a task' : `task #${facts.position}`;
  const who = facts.userName ?? 'someone';
  switch (trigger as TriggerKind) {
    case 'batch.completed':
      return `${batch} is done`;
    case 'task.adjudication':
      return `${task} went to adjudication`;
    case 'submission.sent_back':
      return `the work of ${who} on ${task} was sent back`;
    case 'gold.accuracy':
      return `the gold accuracy of ${who} dropped under ${facts.under ?? '?'}%`;
    case 'queue.low':
      return facts.under === 1
        ? 'no task is left to hand out'
        : `fewer than ${facts.under ?? '?'} tasks are left to hand out`;
    case 'time':
      return `it was ${facts.at ?? '?'} UTC on ${facts.day ?? 'that day'}`;
    default:
      return 'something happened';
  }
}

/** The numbers of an event, for the run history and for whoever decides on a proposal. */
export function describeNumbers(facts: EventFacts): string[] {
  const parts: string[] = [];
  if (facts.accuracy !== undefined) {
    parts.push(
      `gold accuracy ${sharePercent(facts.accuracy)} over ${plural(facts.scored ?? 0, 'scored gold task')}`,
    );
  }
  if (facts.batchTasks !== undefined)
    parts.push(`${plural(facts.batchTasks, 'task')} in the batch`);
  if (facts.agreement != null) parts.push(`agreement ${facts.agreement}%`);
  if (facts.qaScore != null) parts.push(`QA score ${facts.qaScore}`);
  if (facts.timesSentBack !== undefined) {
    parts.push(`this submission sent back ${plural(facts.timesSentBack, 'time')}`);
  }
  if (facts.sentBackLately !== undefined) {
    parts.push(`${plural(facts.sentBackLately, 'send-back')} for them in 7 days`);
  }
  if (facts.tasksLeft !== undefined) {
    parts.push(`${plural(facts.tasksLeft, 'task')} left to hand out`);
  }
  if (facts.toReview !== undefined) parts.push(`${facts.toReview} waiting for review`);
  if (facts.toAdjudicate !== undefined) {
    parts.push(`${facts.toAdjudicate} waiting for adjudication`);
  }
  return parts;
}

/** The numbers that may leave the portal: about work and never about a person. */
const OUTSIDE = [
  'batchTasks',
  'agreement',
  'qaScore',
  'timesSentBack',
  'tasksLeft',
  'toReview',
  'toAdjudicate',
] as const;

export function outsideNumbers(facts: EventFacts): Record<string, number> {
  return Object.fromEntries(
    OUTSIDE.flatMap((name) => (facts[name] == null ? [] : [[name, facts[name]]])),
  );
}

/** What a proposal asks for, about a person, after "to". */
export function describeProposal(kind: PersonAction, who: string): string {
  switch (kind) {
    case 'review_all':
      return `review all of the work of ${who} from now on`;
    case 'take_off_queue':
      return `give ${who} no new tasks`;
  }
}

export type ActionResult = { kind: string; ok: boolean; text: string };

/** The day of a date in UTC as ISO counts it, 1 for Monday, and whether it is one of `days`. */
export function countsOn(days: Days, day: string): boolean {
  if (days === 'every') return true;
  const weekday = new Date(`${day}T00:00:00Z`).getUTCDay() || 7;
  return days === 'workdays' ? weekday <= 5 : Number(days) === weekday;
}
