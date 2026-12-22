import { Link } from 'react-router';

import { cx } from '~/components/ui';
import { TASK_DISPLAYS, type TaskDisplay, type TaskView } from '~/domain/task-filters';

/** Table, board or gallery: links, so the choice is in the address like the filters. */
export function DisplaySwitch({
  displays,
  current,
  href,
}: {
  /** the ones this project has */
  displays: TaskDisplay[];
  current: TaskDisplay;
  href: (change: Partial<TaskView>) => string;
}) {
  return (
    <nav aria-label="How to show the tasks" className="rounded-md bg-slate-100 p-1">
      <ul className="flex gap-1">
        {displays.map((show) => (
          <li key={show}>
            <Link
              to={href({ show })}
              preventScrollReset
              aria-current={show === current ? 'true' : undefined}
              className={cx(
                'block rounded px-3 py-1 text-sm',
                show === current
                  ? 'bg-white font-medium text-indigo-700 shadow-sm ring-1 ring-slate-200'
                  : 'text-slate-700 hover:text-indigo-700',
              )}
            >
              {TASK_DISPLAYS[show]}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
