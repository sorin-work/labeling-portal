import type { TaskKind } from '@prisma/client';
import { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router';

import { matchesTemplate } from '~/domain/template-search';
import { KIND_NAMES } from '~/lib/format';

import { Badge, cx, Input } from '../ui';

export type GalleryTemplate = {
  ref: string;
  name: string;
  description: string;
  kind: TaskKind;
  builtin: boolean;
};

/** With this many the gallery is searched rather than read. */
const SEARCH_FROM = 12;

/**
 * The templates above the form of a new project. Picking one is a link: it
 * fills the form and creates nothing. Once one is picked the gallery folds
 * down to its name, so that the form is in sight.
 */
export function TemplateGallery({
  templates,
  picked,
  mayLeave,
}: {
  templates: GalleryTemplate[];
  picked: { ref: string; name: string; pay: object | null } | null;
  /** asks before what was typed is replaced; false stays */
  mayLeave: () => boolean;
}) {
  const [open, setOpen] = useState(picked === null);
  const [query, setQuery] = useState('');
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);

  // The link that was pressed is folded away, so the focus goes to the line
  // that says what happened.
  const pickedRef = picked?.ref ?? null;
  const [last, setLast] = useState(pickedRef);
  if (last !== pickedRef) {
    setLast(pickedRef);
    setOpen(pickedRef === null);
    setQuery('');
  }
  const first = useRef(true);
  useEffect(() => {
    if (first.current) first.current = false;
    else heading.current?.focus({ preventScroll: true });
  }, [pickedRef]);

  const found = templates.filter((t) => matchesTemplate(query, { ...t, kind: KIND_NAMES[t.kind] }));
  const groups = [
    { title: 'Your organisation', items: found.filter((t) => !t.builtin) },
    { title: 'Come with the app', items: found.filter((t) => t.builtin) },
  ].filter((group) => group.items.length > 0);
  const leave = (event: { preventDefault: () => void }) => {
    if (!mayLeave()) event.preventDefault();
  };

  return (
    <section
      aria-labelledby={`${id}-title`}
      className="mb-6 rounded-lg bg-white p-4 shadow-sm ring-1 ring-slate-200"
    >
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <h2
          id={`${id}-title`}
          ref={heading}
          tabIndex={-1}
          className="min-w-0 break-words text-base font-semibold focus:outline-none"
        >
          {picked ? `Started from “${picked.name}”` : 'Start from a template'}
        </h2>
        <div className="ml-auto flex flex-wrap gap-x-4 text-sm">
          {picked && (
            <>
              <button
                type="button"
                aria-expanded={open}
                aria-controls={`${id}-list`}
                onClick={() => setOpen(!open)}
                className="text-indigo-700 hover:underline"
              >
                {open ? 'Hide the templates' : 'Choose another'}
              </button>
              <Link
                to="/projects/new"
                preventScrollReset
                onClick={leave}
                className="text-indigo-700 hover:underline"
              >
                Start empty
              </Link>
            </>
          )}
          <Link to="/templates" onClick={leave} className="text-indigo-700 hover:underline">
            Manage and import templates
          </Link>
        </div>
      </div>
      <p role="status" className="mt-1 text-sm text-slate-600">
        {picked
          ? `The form below is filled in. Change what you like; nothing is created until you press “Create project”. ${
              picked.pay
                ? 'Check the rate: it is the one the template was saved with.'
                : 'The template has no rate, so set one under Pay.'
            }`
          : 'Pick one to fill in the form below, or start with an empty form.'}
      </p>

      <div id={`${id}-list`} hidden={!open} className="mt-3 space-y-3">
        {templates.length > SEARCH_FROM && (
          <div className="flex flex-wrap items-center gap-3">
            <Input
              type="search"
              aria-label="Search the templates"
              placeholder="Search the templates"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              className="max-w-xs"
            />
            <p role="status" className="text-xs text-slate-600">
              {query.trim() !== '' &&
                `${found.length} of ${templates.length} template${templates.length === 1 ? '' : 's'}`}
            </p>
          </div>
        )}
        <div className="max-h-[32rem] space-y-3 overflow-y-auto p-0.5">
          {groups.length === 0 && (
            <p className="py-4 text-sm text-slate-600">No template has these words.</p>
          )}
          {groups.map((group) => (
            <div key={group.title}>
              <h3 className="mb-1.5 text-xs font-medium uppercase tracking-wide text-slate-500">
                {group.title}
              </h3>
              <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                {group.items.map((template) => (
                  <li key={template.ref} className="min-w-0">
                    <Link
                      to={`/projects/new?template=${encodeURIComponent(template.ref)}`}
                      preventScrollReset
                      onClick={leave}
                      aria-labelledby={`${id}-${template.ref}-name`}
                      aria-describedby={`${id}-${template.ref}-about`}
                      aria-current={template.ref === pickedRef || undefined}
                      className={cx(
                        'flex h-full flex-col gap-1 rounded-md p-3 ring-1',
                        template.ref === pickedRef
                          ? 'bg-indigo-50 ring-indigo-600'
                          : 'ring-slate-200 hover:bg-slate-50 hover:ring-slate-300',
                      )}
                    >
                      <span
                        id={`${id}-${template.ref}-name`}
                        className="break-words text-sm font-medium text-slate-900"
                      >
                        {template.name}
                      </span>
                      <span
                        id={`${id}-${template.ref}-about`}
                        className="flex flex-1 flex-col items-start justify-between gap-2"
                      >
                        <span className="line-clamp-3 break-words text-xs text-slate-600">
                          {template.description}
                        </span>
                        <Badge>{KIND_NAMES[template.kind]}</Badge>
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
