import type { ReactNode, Ref } from 'react';

import { plural, toolName } from '~/domain/moving/common';
import type { MovePreview } from '~/models/move.server';

import { MoveProblems } from './move-report';
import { Badge, cx } from './ui';

const LABELS_SHOWN = 40;

/** What a file holds and what would come of it, before anything is created. */
export function MovePreviewPanel({
  preview,
  isNew,
  heading,
  outdated,
  onChange,
}: {
  preview: MovePreview;
  isNew: boolean;
  heading: Ref<HTMLHeadingElement>;
  outdated: boolean;
  onChange: () => void;
}) {
  const { answered, open, leftOut, labels, problems, more, blank } = preview;
  const lost = problems.length + more;
  return (
    <section
      aria-labelledby="preview-title"
      className="space-y-4 rounded-lg bg-white p-5 text-sm shadow-sm ring-1 ring-slate-200"
    >
      <div>
        <h2
          id="preview-title"
          ref={heading}
          tabIndex={-1}
          className="text-base font-semibold focus:outline-none"
        >
          {toolName(preview.tool)}, {preview.kind.toLowerCase()}
        </h2>
        <p className={cx('mt-1', outdated && 'text-slate-500')}>
          {outdated && 'Before your last change: '}
          {plural(answered, 'task')} with an answer
          {open > 0 && `, ${open.toLocaleString('en')} without one`}
          {leftOut > 0 && `, ${leftOut.toLocaleString('en')} left out`}.
          {preview.merged > 0 &&
            ` ${plural(preview.merged, 'task')} had several answers, which became one.`}
        </p>
        {preview.notes.map((note) => (
          <p key={note} className="mt-1 break-words text-slate-600">
            {note}
          </p>
        ))}
      </div>

      {labels.length > 0 && (
        <Part title={isNew ? 'Labels of the new project' : 'Labels'}>
          <ul className="flex flex-wrap gap-2">
            {labels.slice(0, LABELS_SHOWN).map(({ label, count, known }) => (
              <li key={label} className="max-w-full break-words">
                <Badge tone={known ? 'slate' : 'rose'}>
                  <span className="min-w-0 break-all">
                    {label} · {count.toLocaleString('en')}
                    {!known && ' (not in the project)'}
                  </span>
                </Badge>
              </li>
            ))}
            {labels.length > LABELS_SHOWN && (
              <li className="text-slate-500">and {labels.length - LABELS_SHOWN} more</li>
            )}
          </ul>
        </Part>
      )}
      {preview.questions.length > 0 && (
        <Part title="Questions of the form">
          <ul className="list-disc pl-5">
            {preview.questions.map((question, i) => (
              <li key={i} className="break-words">
                {question}
              </li>
            ))}
          </ul>
        </Part>
      )}
      {preview.examples.length > 0 && (
        <Part title="Examples">
          <ul className="divide-y divide-slate-100">
            {preview.examples.map((example) => (
              <li key={example.line} className="py-1.5">
                <span className="block break-words">{example.text}</span>
                <span className="block break-words text-xs text-slate-500">
                  Answer: {example.answer}
                </span>
              </li>
            ))}
          </ul>
        </Part>
      )}

      {blank > 0 && (
        <fieldset className="space-y-1" onChange={onChange}>
          <legend className="mb-1 font-medium">
            {plural(blank, 'picture has', 'pictures have')} no box, and the file does not say why
          </legend>
          <label className="flex items-center gap-2">
            <input type="radio" name="blank" value="open" defaultChecked />
            Nobody has looked at them yet
          </label>
          <label className="flex items-center gap-2">
            <input type="radio" name="blank" value="nothing" />
            Nothing is on them: that is their answer
          </label>
        </fieldset>
      )}
      {(open > 0 || leftOut > 0) && (
        <fieldset className="space-y-1" onChange={onChange}>
          <legend className="mb-1 font-medium">Tasks without an answer</legend>
          <label className="flex items-center gap-2">
            <input type="radio" name="open" value="keep" defaultChecked />
            Take them in, to be labeled here
          </label>
          <label className="flex items-center gap-2">
            <input type="radio" name="open" value="leave" />
            Leave them out
          </label>
        </fieldset>
      )}

      {lost > 0 && (
        <Part title={`What does not come over (${lost.toLocaleString('en')})`}>
          <MoveProblems problems={problems} more={more} unit={preview.unit} />
        </Part>
      )}
    </section>
  );
}

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div>
      <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">{title}</h3>
      {children}
    </div>
  );
}
