import { Form } from 'react-router';

import type { LimitErrors } from '~/domain/project-limits';

import { Button, Field, Input } from './ui';

/** The optional due date and budget on the settings page. It saves on its own. */
export function ProjectLimitsForm({
  defaults,
  errors,
}: {
  /** as the fields hold them: a day and an amount, or empty */
  defaults: { dueDate: string; budget: string };
  errors?: LimitErrors;
}) {
  return (
    <Form method="post" className="border-t border-slate-100 pt-3">
      <fieldset className="space-y-3">
        <legend className="text-sm font-semibold uppercase tracking-wide text-slate-500">
          Due date and budget
        </legend>
        <p className="text-sm text-slate-600">
          Both are optional. Admins and project managers get one notification when the forecast on
          the Progress tab passes either.
        </p>
        <Field
          label="Due date"
          htmlFor="dueDate"
          error={errors?.dueDate}
          hint="The last day that is in time, in UTC."
        >
          <Input id="dueDate" name="dueDate" type="date" defaultValue={defaults.dueDate} />
        </Field>
        <Field
          label="Budget (USD)"
          htmlFor="budget"
          error={errors?.budget}
          hint="What the annotators' work may cost in all. Work goes on when it is reached."
        >
          <Input
            id="budget"
            name="budget"
            inputMode="decimal"
            placeholder="none"
            defaultValue={defaults.budget}
          />
        </Field>
        <Button name="intent" value="limits" variant="secondary">
          Save due date and budget
        </Button>
      </fieldset>
    </Form>
  );
}
