import { Form } from 'react-router';

import { MAX_LINE_REASON, type PayLineErrors } from '~/domain/pay-lines';
import { centsToDecimal, formatCents } from '~/domain/payouts';

import { Button, Card, Field, Input } from './ui';

const selectClass =
  'block w-full rounded-md border-0 px-3 py-2 text-sm shadow-sm ring-1 ring-slate-300 focus:ring-2 focus:ring-indigo-600';

export type PayLineFormData = {
  requestKey: string;
  today: string;
  /** without the admin who is looking: nobody makes a line for themselves */
  people: Array<{ id: string; name: string; email: string; left: boolean }>;
  projects: Array<{ id: string; name: string }>;
  /** what the form starts with when it puts another line right */
  start: {
    userId: string;
    direction: 'add' | 'take';
    amount: string;
    projectId: string;
    reason: string;
  } | null;
};

/** The form for a bonus or a correction. */
export function PayLineForm({
  form,
  limitCents,
  errors,
  busy,
}: {
  form: PayLineFormData;
  limitCents: number | null;
  errors?: PayLineErrors;
  busy: boolean;
}) {
  const { people, projects, start } = form;
  return (
    <Card>
      <Form
        method="post"
        className="space-y-4"
        onSubmit={(event) => {
          const text =
            'Make this line? It cannot be changed or removed afterwards, only put right with another line.';
          if (!confirm(text)) event.preventDefault();
        }}
      >
        <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">
          {start ? 'Put a line right' : 'New line'}
        </h2>
        <input type="hidden" name="requestKey" value={form.requestKey} />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label="Person"
            htmlFor="userId"
            error={errors?.userId}
            hint="You are not in the list: another admin makes a line for you."
          >
            <select
              id="userId"
              name="userId"
              required
              defaultValue={start?.userId ?? ''}
              className={selectClass}
            >
              <option value="">Choose a person</option>
              {people.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.email}){p.left ? ', no longer here' : ''}
                </option>
              ))}
            </select>
          </Field>
          <Field
            label="Project"
            htmlFor="projectId"
            hint="It goes into the cost of the project you name."
          >
            <select
              id="projectId"
              name="projectId"
              defaultValue={start?.projectId ?? ''}
              className={selectClass}
            >
              <option value="">No project</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </Field>
          <fieldset>
            <legend className="text-sm font-medium text-slate-700">What it does</legend>
            <div className="mt-2 flex flex-wrap gap-4 text-sm">
              {(
                [
                  ['add', 'Adds to the pay'],
                  ['take', 'Takes off the pay'],
                ] as const
              ).map(([value, label]) => (
                <label key={value} className="flex items-center gap-2">
                  <input
                    type="radio"
                    name="direction"
                    value={value}
                    required
                    defaultChecked={start?.direction === value}
                  />
                  {label}
                </label>
              ))}
            </div>
            {errors?.direction && (
              <p className="mt-1 text-xs text-rose-700" role="alert">
                {errors.direction}
              </p>
            )}
          </fieldset>
          <Field
            label="Amount (USD)"
            htmlFor="amount"
            error={errors?.amount}
            hint={
              limitCents === null
                ? 'Without a sign.'
                : `Without a sign. Over ${formatCents(limitCents)} it waits for a second admin.`
            }
          >
            <Input
              id="amount"
              name="amount"
              inputMode="decimal"
              required
              defaultValue={start?.amount}
            />
          </Field>
          <Field
            label="Counts on"
            htmlFor="day"
            error={errors?.day}
            hint="The day that puts it into a pay period, in UTC. A day of a closed run counts today instead."
          >
            <Input id="day" name="day" type="date" max={form.today} defaultValue={form.today} />
          </Field>
        </div>
        <Field
          label="Reason"
          htmlFor="reason"
          error={errors?.reason}
          hint="The person reads this, and so does whoever opens the file of the run."
        >
          <Input
            id="reason"
            name="reason"
            required
            maxLength={MAX_LINE_REASON}
            defaultValue={start?.reason}
          />
        </Field>
        <Button name="intent" value="make" disabled={busy}>
          Make the line
        </Button>
      </Form>
    </Card>
  );
}

/** The amount from which a line needs a second admin, and what that means with one admin. */
export function PayLineLimitForm({
  limitCents,
  otherAdmins,
  error,
  busy,
}: {
  limitCents: number | null;
  /** admins besides the one who is looking */
  otherAdmins: number;
  error?: string;
  busy: boolean;
}) {
  return (
    <Card>
      <Form method="post" className="space-y-3">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">
          Second admin
        </h2>
        <Field
          label="Needed for lines over (USD)"
          htmlFor="limit"
          error={error}
          hint="Either way, added or taken off. 0 is every line, empty is none."
        >
          <Input
            id="limit"
            name="limit"
            inputMode="decimal"
            placeholder="never"
            defaultValue={limitCents === null ? '' : centsToDecimal(limitCents)}
          />
        </Field>
        {otherAdmins === 0 && (
          <p className="text-sm text-slate-600">
            You are the only admin.{' '}
            {limitCents === null
              ? 'Nobody else looks at the lines you make.'
              : `Nobody could approve a line over ${formatCents(limitCents)}, so none can be made: make someone else an admin on the People page, or raise the amount.`}
          </p>
        )}
        <p className="text-sm text-slate-600">
          A change is in the audit trail, and the other admins are told. Lines that wait already go
          on waiting.
        </p>
        <Button name="intent" value="limit" variant="secondary" disabled={busy}>
          Save the amount
        </Button>
      </Form>
    </Card>
  );
}
