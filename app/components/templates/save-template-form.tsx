import { Form, Link } from 'react-router';

import {
  MAX_TEMPLATE_DESCRIPTION,
  MAX_TEMPLATE_NAME,
  MIN_TEMPLATE_NAME,
  type LabelErrors,
} from '~/domain/template-file';

import { Button, Field, Input } from '../ui';

/** "Save as template" in the side panel of the settings page. */
export function SaveTemplateForm({
  project,
  errors,
}: {
  project: { name: string; description: string };
  errors?: LabelErrors;
}) {
  return (
    <Form method="post" className="space-y-3 border-t border-slate-100 pt-3">
      <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">Template</h2>
      <p className="text-sm text-slate-600">
        Keep this setup for the next project of its kind: the task page, the instructions, the
        settings, the checks and the rate, as they are saved. People, tasks, the due date and the
        budget stay here.
      </p>
      <Field label="Name of the template" htmlFor="template-name" error={errors?.name}>
        <Input
          id="template-name"
          name="name"
          defaultValue={project.name}
          minLength={MIN_TEMPLATE_NAME}
          maxLength={MAX_TEMPLATE_NAME}
          required
        />
      </Field>
      <Field label="What it is for" htmlFor="template-description" error={errors?.description}>
        <Input
          id="template-description"
          name="description"
          defaultValue={project.description}
          maxLength={MAX_TEMPLATE_DESCRIPTION}
        />
      </Field>
      <div className="flex flex-wrap items-center gap-3">
        <Button name="intent" value="template" variant="secondary">
          Save as template
        </Button>
        <Link to="/templates" className="text-sm text-indigo-700 hover:underline">
          All templates
        </Link>
      </div>
    </Form>
  );
}
