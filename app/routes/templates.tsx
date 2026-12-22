import { useEffect, useRef } from 'react';
import { data, Form, Link, useNavigation } from 'react-router';

import { Alert, Badge, Button, Card, EmptyState, Field, Input, PageHeader } from '~/components/ui';
import {
  MAX_TEMPLATE_BYTES,
  MAX_TEMPLATE_DESCRIPTION,
  MAX_TEMPLATE_NAME,
  MIN_TEMPLATE_NAME,
  setupPictureHosts,
  TOO_LARGE,
  type LabelErrors,
} from '~/domain/template-file';
import { requireRole } from '~/lib/auth.server';
import { redirectWithFlash } from '~/lib/flash.server';
import { formatDate, KIND_NAMES } from '~/lib/format';
import { badRequest } from '~/lib/http';
import { readBoundedForm } from '~/lib/upload.server';
import {
  changeTemplate,
  importTemplate,
  ownTemplates,
  removeTemplate,
} from '~/models/templates.server';

import type { Route } from './+types/templates';

const MANAGERS = ['ADMIN', 'PROJECT_MANAGER'] as const;
/** The file, and room for the name and the framing of the form. */
const MAX_FORM_BYTES = MAX_TEMPLATE_BYTES + 64 * 1024;

type ActionResult = {
  /** what is wrong with an uploaded file */
  problems?: string[];
  /** problems beyond the listed ones */
  more?: number;
  /** what is wrong with a new name, and of which template */
  changed?: { id: string; errors: LabelErrors };
};

export function meta() {
  return [{ title: 'Project templates · Labeling Portal' }];
}

export async function loader({ request }: Route.LoaderArgs) {
  const { membership } = await requireRole(request, [...MANAGERS]);
  return { templates: await ownTemplates(membership.orgId) };
}

export async function action({ request }: Route.ActionArgs) {
  const { membership, user } = await requireRole(request, [...MANAGERS]);
  const { orgId } = membership;
  const form = await readBoundedForm(request, MAX_FORM_BYTES);
  if (form === 'too_large') {
    return data<ActionResult>({ problems: [TOO_LARGE] }, { status: 413 });
  }
  const id = String(form.get('templateId') ?? '');
  const gone = () => redirectWithFlash(request, '/templates', 'That template is gone already.');

  switch (String(form.get('intent'))) {
    case 'import': {
      const file = form.get('file');
      if (!(file instanceof File) || file.size === 0) {
        return data<ActionResult>(
          { problems: ['Choose a template file to import.'] },
          { status: 400 },
        );
      }
      const result = await importTemplate(
        orgId,
        {
          bytes: new Uint8Array(await file.arrayBuffer()),
          name: String(form.get('name') ?? ''),
        },
        user.id,
      );
      if (!result.ok) {
        const { problems, more } = result;
        return data<ActionResult>({ problems, more }, { status: 400 });
      }
      const hosts = setupPictureHosts(result.setup);
      return redirectWithFlash(
        request,
        '/templates',
        `Imported “${result.name}”.${
          hosts.length > 0
            ? ` Its texts show pictures from ${hosts.slice(0, 3).join(', ')}${
                hosts.length > 3 ? ` and ${hosts.length - 3} more` : ''
              }: make sure you trust them before annotators open it.`
            : ''
        }`,
      );
    }
    case 'change': {
      const result = await changeTemplate(
        orgId,
        id,
        { name: form.get('name'), description: form.get('description') },
        user.id,
      );
      if (result === 'missing') return gone();
      if (!result.ok) {
        return data<ActionResult>({ changed: { id, errors: result.errors } }, { status: 400 });
      }
      return redirectWithFlash(request, '/templates', `Saved “${result.name}”.`);
    }
    case 'remove':
      return (await removeTemplate(orgId, id, user.id))
        ? redirectWithFlash(request, '/templates', 'Template removed.')
        : gone();
    default:
      throw badRequest('Unknown action');
  }
}

export default function Templates({ loaderData, actionData }: Route.ComponentProps) {
  const { templates } = loaderData;
  const result = actionData as ActionResult | undefined;
  const busy = useNavigation().state !== 'idle';
  const heading = useRef<HTMLHeadingElement>(null);

  // the button that removed a template is gone with it
  const count = useRef(templates.length);
  useEffect(() => {
    if (templates.length < count.current) heading.current?.focus();
    count.current = templates.length;
  }, [templates.length]);

  return (
    <div>
      <PageHeader
        title="Project templates"
        subtitle="Setups your organisation keeps for its next projects. Projects made from one keep what they have when it changes or goes."
        actions={
          <Link
            to="/projects/new"
            className="rounded-md bg-indigo-600 px-3 py-2 text-sm font-medium text-white shadow-sm hover:bg-indigo-500"
          >
            New project
          </Link>
        }
      />
      <div className="grid gap-6 lg:grid-cols-3">
        <section aria-labelledby="own-templates" className="min-w-0 space-y-3 lg:col-span-2">
          <h2
            id="own-templates"
            ref={heading}
            tabIndex={-1}
            className="text-sm font-semibold uppercase tracking-wide text-slate-500 focus:outline-none"
          >
            Your organisation
          </h2>
          {templates.length === 0 ? (
            <EmptyState title="No templates yet">
              Open the settings of a project that works well and choose “Save as template”, or
              import a file. The templates that come with the app are on the{' '}
              <Link to="/projects/new" className="text-indigo-700 underline">
                new project page
              </Link>
              .
            </EmptyState>
          ) : (
            <ul className="divide-y divide-slate-200 rounded-lg bg-white shadow-sm ring-1 ring-slate-200">
              {templates.map((template) => (
                <TemplateRow
                  key={template.id}
                  template={template}
                  errors={result?.changed?.id === template.id ? result.changed.errors : undefined}
                  busy={busy}
                />
              ))}
            </ul>
          )}
        </section>
        <Card className="h-fit">
          <Form method="post" encType="multipart/form-data" className="space-y-3">
            <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">
              Import a template
            </h2>
            {result?.problems && (
              <Alert>
                <p className="font-medium">The file was not imported.</p>
                <ul className="mt-1 list-disc space-y-1 break-words pl-5">
                  {result.problems.map((problem, i) => (
                    <li key={i}>{problem}</li>
                  ))}
                  {(result.more ?? 0) > 0 && <li>and {result.more} more</li>}
                </ul>
              </Alert>
            )}
            <Field
              label="File"
              htmlFor="template-file"
              hint="A .template.json file from “Download”, up to 2 MB. Every setting is checked, and one that is not known stops the import."
            >
              <input
                id="template-file"
                name="file"
                type="file"
                accept=".json,application/json"
                className="block w-full text-sm"
                required
              />
            </Field>
            <Field label="Name" htmlFor="import-name" hint="Empty takes the name in the file.">
              <Input id="import-name" name="name" maxLength={MAX_TEMPLATE_NAME} />
            </Field>
            <Button name="intent" value="import" variant="secondary" disabled={busy}>
              Import
            </Button>
          </Form>
        </Card>
      </div>
    </div>
  );
}

function TemplateRow({
  template,
  errors,
  busy,
}: {
  template: Route.ComponentProps['loaderData']['templates'][number];
  errors?: LabelErrors;
  busy: boolean;
}) {
  const { id, name, description, kind, createdAt, createdBy } = template;
  return (
    <li className="px-5 py-4">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1 basis-64">
          <h3 className="break-words font-medium">{name}</h3>
          {description && <p className="break-words text-sm text-slate-600">{description}</p>}
          <p className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-500">
            <Badge>{KIND_NAMES[kind]}</Badge>
            saved {formatDate(createdAt)}
            {createdBy && ` by ${createdBy.name}`}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
          <Link
            to={`/projects/new?template=${id}`}
            className="text-indigo-700 hover:underline"
            aria-label={`New project from ${name}`}
          >
            New project
          </Link>
          <a
            href={`/templates/${id}/export`}
            className="text-indigo-700 hover:underline"
            aria-label={`Download ${name}`}
          >
            Download
          </a>
          <Form
            method="post"
            onSubmit={(event) => {
              if (!confirm(`Remove the template “${name}”? Projects made from it do not change.`)) {
                event.preventDefault();
              }
            }}
          >
            <input type="hidden" name="templateId" value={id} />
            <button
              name="intent"
              value="remove"
              disabled={busy}
              aria-label={`Remove ${name}`}
              className="text-rose-700 hover:underline"
            >
              Remove
            </button>
          </Form>
        </div>
      </div>
      <details className="mt-2" open={errors ? true : undefined}>
        <summary className="w-fit cursor-pointer text-sm text-slate-600">
          Rename<span className="sr-only"> {name}</span>
        </summary>
        <Form method="post" className="mt-2 max-w-xl space-y-3">
          <input type="hidden" name="templateId" value={id} />
          <Field label="Name" htmlFor={`name-${id}`} error={errors?.name}>
            <Input
              id={`name-${id}`}
              name="name"
              defaultValue={name}
              minLength={MIN_TEMPLATE_NAME}
              maxLength={MAX_TEMPLATE_NAME}
              required
            />
          </Field>
          <Field label="What it is for" htmlFor={`about-${id}`} error={errors?.description}>
            <Input
              id={`about-${id}`}
              name="description"
              defaultValue={description}
              maxLength={MAX_TEMPLATE_DESCRIPTION}
            />
          </Field>
          <Button name="intent" value="change" variant="secondary" disabled={busy}>
            Save
          </Button>
        </Form>
      </details>
    </li>
  );
}
