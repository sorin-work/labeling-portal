import { Button, Card } from '../ui';

/** The download of the finished labels, on projects where the managers allow it. */
export function ClientDownload({
  projectId,
  formats,
  finished,
  batches,
}: {
  projectId: string;
  formats: Array<{ name: string; label: string; hint: string }>;
  finished: number;
  batches: Array<{ id: string; name: string; finished: number }>;
}) {
  const some = batches.filter((b) => b.finished > 0);
  return (
    <Card>
      <h2 className="text-sm font-semibold">Download the results</h2>
      {finished === 0 ? (
        <p className="mt-1 text-sm text-slate-600">There is nothing to download yet.</p>
      ) : (
        <form
          method="get"
          action={`/client/projects/${projectId}/download`}
          className="mt-3 space-y-4"
        >
          <fieldset className="space-y-2">
            <legend className="mb-1 text-sm font-medium">Format</legend>
            {formats.map((f, i) => (
              <label key={f.name} className="flex items-start gap-2 text-sm">
                <input
                  type="radio"
                  name="format"
                  value={f.name}
                  defaultChecked={i === 0}
                  className="mt-1"
                />
                <span>
                  <span className="font-medium">{f.label}</span>
                  <span className="block text-slate-600">{f.hint}</span>
                </span>
              </label>
            ))}
          </fieldset>
          {some.length > 1 && (
            <label className="block text-sm">
              <span className="mb-1 block font-medium">Batch</span>
              <select
                name="batch"
                defaultValue=""
                className="max-w-full rounded-md border-0 py-1.5 pl-2 pr-8 text-sm ring-1 ring-slate-300"
              >
                <option value="">All batches</option>
                {some.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <Button type="submit">
            Download {finished === 1 ? 'the finished task' : `the finished tasks`}
          </Button>
        </form>
      )}
    </Card>
  );
}
