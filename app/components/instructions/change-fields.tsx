import { MAX_CHANGE_NOTE } from '~/domain/instructions';
import { sameText } from '~/domain/text-diff';

import { Field, Input } from '../ui';

/**
 * What the manager says about new instructions, on the project form. It is
 * there only while the text differs from the saved one, so a save that is
 * about something else asks nothing.
 */
export function InstructionChangeFields({
  saved,
  text,
}: {
  /** the text as it is saved; null for a new project, whose first text is no change */
  saved: string | null;
  text: string;
}) {
  if (saved === null || sameText(saved, text)) return null;
  return (
    <fieldset className="space-y-4 rounded-md p-4 ring-1 ring-slate-200">
      <legend className="px-1 text-sm font-medium text-slate-700">
        This change to the instructions
      </legend>
      <Field
        label="What changed (optional)"
        htmlFor="instructionsNote"
        hint="One line for the people on the project. The page they read also shows the comparison with the earlier text."
      >
        <Input
          id="instructionsNote"
          name="instructionsNote"
          maxLength={MAX_CHANGE_NOTE}
          placeholder="Irony now counts as negative"
        />
      </Field>
      <div className="flex gap-2">
        <input
          type="checkbox"
          id="instructionsConfirm"
          name="instructionsConfirm"
          aria-describedby="instructionsConfirm-hint"
          className="mt-0.5 h-4 w-4 shrink-0"
        />
        <div>
          <label htmlFor="instructionsConfirm" className="text-sm text-slate-700">
            Annotators have to confirm that they have read it
          </label>
          <p id="instructionsConfirm-hint" className="text-xs text-slate-500">
            Nobody gets a new task here before they have. Tasks they hold and work that was sent
            back are not held up. Leave it off for a typo.
          </p>
        </div>
      </div>
    </fieldset>
  );
}
