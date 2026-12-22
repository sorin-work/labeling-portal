import { LAYOUT_NAMES, WORK_LAYOUTS, type WorkLayout } from '~/domain/work-layout';

import { Field } from './ui';

/** The part of the project form about the labeling page: its layout, and whether it is fixed. */
export function WorkLayoutFields({
  layout,
  locked,
  error,
}: {
  layout: WorkLayout;
  locked: boolean;
  error?: string;
}) {
  return (
    <fieldset className="grid gap-4 rounded-md p-4 ring-1 ring-slate-200 sm:grid-cols-2">
      <legend className="px-1 text-sm font-medium text-slate-700">Labeling page</legend>
      <Field
        label="Layout"
        htmlFor="workLayout"
        error={error}
        hint="Standard has the instructions beside the task, wide has them under it. Focus shows only the task, with the instructions behind a button. Split puts the source on the left and the answer on the right."
      >
        <select
          id="workLayout"
          name="workLayout"
          defaultValue={layout}
          className="block w-full rounded-md border-0 px-3 py-2 text-sm ring-1 ring-slate-300"
        >
          {WORK_LAYOUTS.map((name) => (
            <option key={name} value={name}>
              {LAYOUT_NAMES[name]}
            </option>
          ))}
        </select>
      </Field>
      <label className="flex items-center gap-2 self-center text-sm text-slate-700">
        <input type="checkbox" name="workLayoutLocked" defaultChecked={locked} />
        Everyone uses this layout. Without this, annotators can choose their own. Text size and
        spacing stay theirs either way
      </label>
    </fieldset>
  );
}
