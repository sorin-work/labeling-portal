import { carriedLines, carriedValues, type CarriedSetup } from '~/domain/project-setup';

/**
 * The settings of a template that the project form has no field for, inside
 * that form. They have pages of their own once the project exists, so here
 * they can only be taken or left. The server reads them like any other post.
 */
export function TemplateExtras({
  template,
  setup,
  ticked,
}: {
  template: string;
  setup: CarriedSetup;
  /** what was ticked in a post that was refused; left out, everything is */
  ticked?: string[];
}) {
  const lines = carriedLines(setup);
  return (
    <>
      <input type="hidden" name="template" value={template} />
      {lines.length > 0 && (
        <fieldset className="space-y-2 rounded-md p-4 ring-1 ring-slate-200">
          <legend className="px-1 text-sm font-medium text-slate-700">Also in the template</legend>
          <input type="hidden" name="carried" value={JSON.stringify(carriedValues(setup))} />
          {lines.map(({ part, text }) => (
            <label key={part} className="flex items-start gap-2 text-sm text-slate-700">
              <input
                type="checkbox"
                name="carry"
                value={part}
                defaultChecked={ticked?.includes(part) ?? true}
                className="mt-1"
              />
              <span className="min-w-0 break-words">{text}</span>
            </label>
          ))}
          <p className="text-xs text-slate-500">
            You can change these in the settings once the project is created. One that does not fit
            the task page above is left out.
          </p>
        </fieldset>
      )}
    </>
  );
}
