import { useState } from 'react';
import { Form, Link } from 'react-router';

import { Button, cx, Input } from '~/components/ui';
import { MAX_VIEW_NAME } from '~/domain/task-filters';
import type { ListedView } from '~/models/task-views.server';

function ShareBox({ checked }: { checked: boolean }) {
  return (
    <label className="flex items-center gap-2 text-sm">
      <input type="checkbox" name="shared" defaultChecked={checked} />
      Share with everyone who can open these tasks
    </label>
  );
}

/**
 * The saved views as links, and what can be done with the one that is open.
 * A view is an address with a name. Changing the filters of an open view
 * changes nothing that is stored until it is saved.
 */
export function ViewsBar({
  views,
  activeId,
  query,
  mayShare,
}: {
  views: ListedView[];
  activeId: string | null;
  /** what the table shows now, as the address in its shortest form */
  query: string;
  mayShare: boolean;
}) {
  const [form, setForm] = useState<'new' | 'edit' | null>(null);
  const active = views.find((view) => view.id === activeId) ?? null;
  const changed = active !== null && active.query !== query;
  const tab = (current: boolean) =>
    cx(
      'block rounded-md px-3 py-1 text-sm',
      current ? 'bg-indigo-50 font-medium text-indigo-700' : 'text-slate-600 hover:bg-slate-100',
    );
  // forms start over for another view and close once the page has saved one
  const [formFor, setFormFor] = useState(`${activeId}/${views.length}/${active?.version}`);
  const now = `${activeId}/${views.length}/${active?.version}`;
  if (formFor !== now) {
    setFormFor(now);
    setForm(null);
  }

  return (
    <section className="mb-4" aria-label="Saved views">
      <div className="flex flex-wrap items-center gap-1">
        <ul className="flex min-w-0 flex-wrap gap-1">
          <li>
            <Link
              to="?"
              className={tab(!active && query === '')}
              aria-current={!active && query === '' ? 'page' : undefined}
            >
              All tasks
            </Link>
          </li>
          {views.map((view) => (
            <li key={view.id} className="min-w-0">
              <Link
                to={`?${new URLSearchParams([...new URLSearchParams(view.query), ['view', view.id]])}`}
                className={cx(tab(view.id === activeId), 'max-w-60 truncate')}
                aria-current={view.id === activeId ? 'page' : undefined}
                title={
                  view.shared ? `Shared by ${view.mine ? 'you' : view.owner}` : 'Only you see it'
                }
              >
                {view.name}
                {view.shared && <span className="ml-1 text-xs">(shared)</span>}
              </Link>
            </li>
          ))}
        </ul>
        <div className="ml-auto flex flex-wrap items-center gap-1">
          {changed && active.mayChange && (
            <Form method="post">
              <input type="hidden" name="viewId" value={active.id} />
              <input type="hidden" name="version" value={active.version} />
              <input type="hidden" name="query" value={query} />
              <Button name="intent" value="view-update" variant="secondary" className="py-1">
                Save to “{active.name.slice(0, 20)}”
              </Button>
            </Form>
          )}
          {active?.mayChange && (
            <Button
              type="button"
              variant="ghost"
              className="py-1"
              aria-expanded={form === 'edit'}
              onClick={() => setForm(form === 'edit' ? null : 'edit')}
            >
              Edit view
            </Button>
          )}
          <Button
            type="button"
            variant="ghost"
            className="py-1"
            aria-expanded={form === 'new'}
            onClick={() => setForm(form === 'new' ? null : 'new')}
          >
            Save as a view
          </Button>
        </div>
      </div>
      {changed && (
        <p className="mt-1 text-xs text-slate-500" role="status">
          The filters, the columns, the order or the way of showing differ from what “{active.name}”
          keeps.
        </p>
      )}
      {form === 'new' && (
        <Form
          method="post"
          className="mt-2 flex flex-wrap items-center gap-3 rounded-lg bg-white p-3 shadow-sm ring-1 ring-slate-200"
        >
          <input type="hidden" name="query" value={query} />
          <div className="w-60">
            <Input
              name="name"
              required
              autoFocus
              maxLength={MAX_VIEW_NAME}
              placeholder="Name"
              aria-label="Name of the new view"
            />
          </div>
          {mayShare && <ShareBox checked={false} />}
          <Button name="intent" value="view-create">
            Save view
          </Button>
        </Form>
      )}
      {form === 'edit' && active && (
        <Form
          method="post"
          className="mt-2 flex flex-wrap items-center gap-3 rounded-lg bg-white p-3 shadow-sm ring-1 ring-slate-200"
        >
          <input type="hidden" name="viewId" value={active.id} />
          <input type="hidden" name="version" value={active.version} />
          <input type="hidden" name="query" value={query} />
          <div className="w-60">
            <Input
              name="name"
              required
              maxLength={MAX_VIEW_NAME}
              defaultValue={active.name}
              aria-label="Name of the view"
            />
          </div>
          {mayShare && <ShareBox checked={active.shared} />}
          <Button name="intent" value="view-details">
            Save name{mayShare ? ' and sharing' : ''}
          </Button>
          <Button
            name="intent"
            value="view-delete"
            variant="ghost"
            className="text-rose-700"
            formNoValidate
            onClick={(event) => {
              const whose =
                active.shared && !active.mine ? ` It is ${active.owner}’s and shared.` : '';
              if (!confirm(`Delete the view “${active.name}”?${whose}`)) event.preventDefault();
            }}
          >
            Delete view
          </Button>
          {active.shared && !active.mine && (
            <p className="w-full text-xs text-slate-500">
              {active.owner} made this view. Without sharing, only they keep it.
            </p>
          )}
        </Form>
      )}
    </section>
  );
}
