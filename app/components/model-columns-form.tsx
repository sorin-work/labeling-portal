import { Form, Link } from 'react-router';

import {
  columnInput,
  type ColumnErrors,
  type ModelColumns,
  type Side,
} from '~/domain/model-columns';

import { Button, Card, Field, Input } from './ui';

/** The columns that say which model wrote each side, on the settings page. It saves on its own. */
export function ModelColumnsForm({
  sides,
  saved,
  fields,
  projectId,
  errors,
}: {
  sides: Side[];
  saved: ModelColumns | null;
  /** columns of the imported rows that could be meant */
  fields: string[];
  projectId: string;
  errors?: ColumnErrors;
}) {
  return (
    <Card>
      <Form method="post">
        <fieldset className="space-y-4">
          <legend className="text-sm font-semibold uppercase tracking-wide text-slate-500">
            Results by model
          </legend>
          <p className="text-sm text-slate-600">
            Name the columns of your import file that say which model wrote each response, and{' '}
            <Link
              to={`/projects/${projectId}/results`}
              className="font-medium text-indigo-700 hover:underline"
            >
              the results
            </Link>{' '}
            say which model wins. From then on these columns are hidden from annotators and
            reviewers, and they are not sent to a language model. Name them before people start:
            what somebody has seen already cannot be taken back.
          </p>
          <div className="grid gap-4 sm:grid-cols-2">
            {sides.map(({ key, name }) => (
              <Field
                key={key}
                label={`Column with the model of ${name}`}
                htmlFor={columnInput(key)}
                error={errors?.[key]}
              >
                <Input
                  id={columnInput(key)}
                  name={columnInput(key)}
                  list="model-column-names"
                  autoComplete="off"
                  placeholder="none"
                  defaultValue={saved?.[key] ?? ''}
                />
              </Field>
            ))}
          </div>
          <datalist id="model-column-names">
            {fields.map((field) => (
              <option key={field} value={field} />
            ))}
          </datalist>
          <Button name="intent" value="model-columns" variant="secondary">
            Save the columns
          </Button>
        </fieldset>
      </Form>
    </Card>
  );
}
