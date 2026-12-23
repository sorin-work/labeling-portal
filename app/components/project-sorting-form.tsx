import { Form, Link } from 'react-router';

import { MAX_CLIENT_NAME, type SortingErrors } from '~/domain/project-labels';

import { Button, Field, Input } from './ui';

/** The client and the labels a project is listed under, on the settings page. It saves on its own. */
export function ProjectSortingForm({
  clientName,
  ownLabels,
  known,
  errors,
}: {
  clientName: string;
  /** with commas between them */
  ownLabels: string;
  /** what other projects have */
  known: { clients: string[]; labels: string[] };
  errors?: SortingErrors;
}) {
  return (
    <Form method="post" className="border-t border-slate-100 pt-3">
      <fieldset className="min-w-0 space-y-3">
        <legend className="text-sm font-semibold uppercase tracking-wide text-slate-500">
          Client and labels
        </legend>
        <p className="text-sm text-slate-600">
          <Link to="/projects/numbers" className="text-indigo-700 hover:underline">
            All projects in numbers
          </Link>{' '}
          can be filtered and added up by them. Only managers see them.
        </p>
        <Field label="Client" htmlFor="clientName" error={errors?.clientName}>
          <Input
            id="clientName"
            name="clientName"
            list="known-clients"
            autoComplete="off"
            maxLength={MAX_CLIENT_NAME}
            placeholder="none"
            defaultValue={clientName}
          />
        </Field>
        <datalist id="known-clients">
          {known.clients.map((name) => (
            <option key={name} value={name} />
          ))}
        </datalist>
        <Field
          label="Labels"
          htmlFor="ownLabels"
          error={errors?.ownLabels}
          hint={`With commas between them.${
            known.labels.length > 0
              ? ` Other projects have: ${known.labels.slice(0, 12).join(', ')}.`
              : ''
          }`}
        >
          <Input
            id="ownLabels"
            name="ownLabels"
            autoComplete="off"
            placeholder="pilot, medical"
            defaultValue={ownLabels}
          />
        </Field>
        <Button name="intent" value="sorting" variant="secondary">
          Save client and labels
        </Button>
      </fieldset>
    </Form>
  );
}
