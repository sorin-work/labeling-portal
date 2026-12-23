import { Form, Link } from 'react-router';

import { Button } from '~/components/ui';
import {
  GROUP_CHOICES,
  NUMBER_COLUMNS,
  STATUS_CHOICES,
  type NumberColumn,
  type NumbersView,
} from '~/domain/project-numbers';

const selectClass =
  'max-w-full block rounded-md border-0 py-2 pl-2 pr-8 text-sm ring-1 ring-slate-300';

function Choice({
  label,
  name,
  value,
  options,
}: {
  label: string;
  name: string;
  value: string;
  options: ReadonlyArray<readonly [value: string, label: string]>;
}) {
  return (
    <label className="max-w-full text-sm">
      <span className="mb-1 block text-slate-600">{label}</span>
      <select name={name} defaultValue={value} className={selectClass}>
        {options.map(([key, text]) => (
          <option key={key} value={key}>
            {text}
          </option>
        ))}
      </select>
    </label>
  );
}

/** What is chosen stays in the list when no project has it any more, or the form would drop it. */
const names = (all: string, known: readonly string[], chosen: string) =>
  [
    ['', all],
    ...known.map((name) => [name, name]),
    ...(chosen && !known.includes(chosen) ? [[chosen, `${chosen} (no project)`]] : []),
  ] as Array<[string, string]>;

/** Which projects, and under what. It writes the address, so a view can be sent to somebody. */
export function NumbersFilters({
  view,
  clients,
  labels,
}: {
  view: NumbersView;
  clients: string[];
  labels: string[];
}) {
  const { status, client, label, group, sort } = view;
  return (
    // the fields start over whenever the address changes
    <Form
      key={JSON.stringify([status, client, label, group])}
      className="flex flex-wrap items-end gap-3"
    >
      <Choice
        label="Status"
        name="status"
        value={status}
        options={Object.entries(STATUS_CHOICES)}
      />
      {(clients.length > 0 || client) && (
        <Choice
          label="Client"
          name="client"
          value={client}
          options={names('All clients', clients, client)}
        />
      )}
      {(labels.length > 0 || label) && (
        <Choice
          label="Label"
          name="label"
          value={label}
          options={names('All labels', labels, label)}
        />
      )}
      {(clients.length > 0 || labels.length > 0 || group !== 'none') && (
        <Choice
          label="Add up by"
          name="group"
          value={group}
          options={Object.entries(GROUP_CHOICES)}
        />
      )}
      <input type="hidden" name="sort" value={sort.key} />
      <input type="hidden" name="dir" value={sort.desc ? 'desc' : 'asc'} />
      <Button variant="secondary">Show</Button>
      <Link to="/projects/numbers" className="py-2 text-sm text-slate-600 hover:text-slate-800">
        Clear
      </Link>
    </Form>
  );
}

/** Which columns the table has. The choice is kept for the person, on every device. */
export function ColumnChoice({
  offered,
  chosen,
}: {
  offered: NumberColumn[];
  chosen: NumberColumn[];
}) {
  return (
    // closed again after a save
    <details key={chosen.join()} className="text-sm">
      <summary className="w-fit cursor-pointer text-indigo-700">
        Columns ({chosen.length} of {offered.length})
      </summary>
      <Form
        method="post"
        className="mt-2 rounded-lg bg-white p-4 shadow-sm ring-1 ring-slate-200"
        preventScrollReset
      >
        <fieldset>
          <legend className="mb-2 text-slate-600">
            Kept for you. With none ticked you get all of them.
          </legend>
          <div className="grid gap-2 sm:grid-cols-3 lg:grid-cols-5">
            {offered.map((key) => (
              <label key={key} className="flex items-start gap-2">
                <input
                  type="checkbox"
                  name="column"
                  value={key}
                  defaultChecked={chosen.includes(key)}
                  className="mt-1"
                />
                {NUMBER_COLUMNS[key]}
              </label>
            ))}
          </div>
        </fieldset>
        <Button name="intent" value="columns" variant="secondary" className="mt-3">
          Save columns
        </Button>
      </Form>
    </details>
  );
}
