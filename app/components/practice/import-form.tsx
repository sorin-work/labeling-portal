import { useState } from 'react';
import { Form } from 'react-router';

import { PictureUploads } from '~/components/picture-uploads';
import { Alert, Button, Field } from '~/components/ui';
import type { ImportError } from '~/domain/import';

export type PracticeImportProblem = {
  error: string;
  errors?: ImportError[];
  /** problems beyond the listed ones */
  more?: number;
  unit?: 'line' | 'item';
};

/** A file of practice tasks: the columns of any import, with the answer and the reason. */
export function PracticeImportForm({
  projectId,
  fields,
  takesFiles,
  busy,
  problem,
}: {
  projectId: string;
  fields: string[];
  takesFiles: boolean;
  busy: boolean;
  problem?: PracticeImportProblem;
}) {
  const [sending, setSending] = useState(false);
  return (
    <Form method="post" encType="multipart/form-data" className="space-y-4">
      {problem && (
        <Alert>
          {problem.error}
          {problem.errors && problem.errors.length > 0 && (
            <ul className="mt-2 max-h-60 space-y-1 overflow-y-auto break-words text-xs">
              {problem.errors.map((e, i) => (
                <li key={i}>
                  {e.line > 0 && `${problem.unit ?? 'line'} ${e.line}: `}
                  {e.message}
                </li>
              ))}
              {(problem.more ?? 0) > 0 && <li>and {problem.more} more</li>}
            </ul>
          )}
        </Alert>
      )}
      <Field
        label="File"
        htmlFor="practice-file"
        hint="CSV or TSV with a header row, JSON Lines (.jsonl), or a JSON array (.json)."
      >
        <input
          id="practice-file"
          name="file"
          type="file"
          accept=".csv,.tsv,.jsonl,.ndjson,.json,text/csv,text/tab-separated-values,application/json,application/x-ndjson"
          className="block w-full text-sm"
          required
        />
      </Field>
      {takesFiles && (
        <PictureUploads projectId={projectId} used={problem !== undefined} onBusy={setSending} />
      )}
      <p className="text-sm text-slate-600">
        Every row needs{' '}
        {fields.map((field) => (
          <span key={field}>
            <code className="break-words font-mono text-xs">{field}</code>,{' '}
          </span>
        ))}
        the right answer in <code className="font-mono text-xs">_answer</code>, written like{' '}
        <code className="font-mono text-xs">_gold</code> in an import of tasks, and the reason in{' '}
        <code className="font-mono text-xs">_explanation</code>, in Markdown.
      </p>
      <Button name="intent" value="import" disabled={busy || sending}>
        {sending ? 'Waiting for the pictures…' : 'Import'}
      </Button>
    </Form>
  );
}
