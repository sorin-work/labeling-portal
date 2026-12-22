import type { TimelineEvent } from '~/domain/quality-audit-timeline';
import { formatDateTime } from '~/lib/format';

import { Card, cx } from './ui';

/**
 * Everything that happened to a submission, oldest first. An event that left
 * an answer has a button that shows it in place of the audited one.
 */
export function QualityAuditTimeline({
  events,
  showing,
  onShow,
}: {
  events: TimelineEvent[];
  /** the key of the answer on the screen */
  showing: string;
  onShow: (answer: string) => void;
}) {
  return (
    <Card>
      <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-slate-500">
        What happened to this work
      </h2>
      <ol className="space-y-3 border-l-2 border-slate-200 pl-4 text-sm">
        {events.map((event) => (
          <li key={event.key}>
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              <span className={cx(event.key === 'drawn' ? 'font-semibold' : 'font-medium')}>
                {event.text}
                {event.afterDraw && (
                  <span className="font-normal text-slate-500"> · after the draw</span>
                )}
              </span>
              {event.answer && (
                <button
                  type="button"
                  aria-pressed={showing === event.answer}
                  onClick={() => onShow(event.answer!)}
                  className="rounded px-1.5 text-xs text-indigo-700 hover:underline aria-pressed:bg-indigo-50"
                >
                  {showing === event.answer ? 'On screen' : 'Show the answer'}
                  <span className="sr-only">: {event.text}</span>
                </button>
              )}
            </div>
            {event.note && (
              <p className="mt-0.5 whitespace-pre-wrap break-words text-slate-600">{event.note}</p>
            )}
            <div className="text-xs text-slate-500">{formatDateTime(event.at)}</div>
          </li>
        ))}
      </ol>
    </Card>
  );
}
