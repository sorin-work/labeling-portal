import type { MyCategories } from '~/models/error-categories.server';

import { Card } from './ui';

/** What reviewers found in someone's own work lately, on "My work". */
export function MyCategoriesCard({ found, days }: { found: MyCategories; days: number }) {
  if (found.length === 0) return null;
  return (
    <Card className="mb-6">
      <h2 className="text-sm font-semibold">What reviewers found</h2>
      <p className="mt-1 text-sm text-slate-600">
        In your work that came back or was corrected in the last {days} days, most frequent first.
      </p>
      <dl className="mt-3 space-y-2 text-sm">
        {found.map((project) => (
          <div key={project.projectId} className="sm:flex sm:gap-3">
            <dt className="min-w-0 break-words font-medium sm:w-48 sm:shrink-0">
              {project.projectName}
            </dt>
            <dd className="min-w-0">
              <ul className="flex flex-wrap gap-x-4 gap-y-1">
                {project.categories.map((c) => (
                  <li key={c.key} className="min-w-0 break-words">
                    {c.label} <span className="text-slate-500">({c.count})</span>
                  </li>
                ))}
              </ul>
            </dd>
          </div>
        ))}
      </dl>
    </Card>
  );
}
