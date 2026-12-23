import type { ReactNode } from 'react';
import { Form, Link, useNavigation } from 'react-router';

import { Button, Card, cx } from '~/components/ui';
import type { StartListData } from '~/models/start-list.server';

const LINK = 'font-medium text-indigo-700 hover:underline';

/** What to do first in a new organisation, on the dashboard of its admins. */
export function StartList({ list }: { list: StartListData }) {
  const navigation = useNavigation();
  const { into } = list;
  const steps: Array<{ key: string; done: boolean; title: ReactNode; text: string }> = [
    {
      key: 'people',
      done: list.people,
      title: (
        <Link to="/people" className={LINK}>
          Add people
        </Link>
      ),
      text: 'Who labels, who reviews and who runs projects.',
    },
    {
      key: 'project',
      done: list.project,
      title: (
        <Link to="/projects/new" className={LINK}>
          Start a project from a template
        </Link>
      ),
      text: 'A template fills in the task page and the instructions. You can change both.',
    },
    {
      key: 'import',
      done: list.import,
      title: into ? (
        <Link to={`/projects/${into.id}/batches/new`} className={cx(LINK, 'break-words')}>
          Import a file into {into.name}
        </Link>
      ) : (
        <span className="font-medium">Import a file</span>
      ),
      text: into ? 'CSV or JSON, one task per row.' : 'This needs a project first.',
    },
  ];
  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">
          First steps
        </h2>
        <Form
          method="post"
          action="/?index"
          // the button goes away with the list, and the keyboard would be left nowhere
          onSubmit={() => document.getElementById('main')?.focus({ preventScroll: true })}
        >
          <Button
            variant="ghost"
            name="intent"
            value="start-list-away"
            disabled={navigation.formData?.get('intent') === 'start-list-away'}
          >
            Put this list away
          </Button>
        </Form>
      </div>
      <ol className="mt-2 space-y-3 text-sm">
        {steps.map((step) => (
          <li key={step.key} className="flex gap-3">
            <span
              aria-hidden
              className={cx(
                'mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-xs font-bold',
                step.done ? 'bg-emerald-700 text-white' : 'ring-1 ring-slate-400 ring-inset',
              )}
            >
              {step.done && '✓'}
            </span>
            <div className="min-w-0">
              {step.title}
              {step.done && <span className="sr-only"> (done)</span>}
              <p className="text-slate-600">{step.text}</p>
            </div>
          </li>
        ))}
      </ol>
    </Card>
  );
}
