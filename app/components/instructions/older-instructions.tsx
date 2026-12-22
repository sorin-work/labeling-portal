import type { VersionComparison } from '~/models/instructions.server';

import { PanelSection } from '../review/side-panel';

import { TextDiffView } from './text-diff-view';

/** On the review page: the answer was made under instructions that have changed since. */
export function OlderInstructions({
  text,
  comparison,
}: {
  text: string;
  comparison: VersionComparison | null;
}) {
  return (
    <PanelSection title="Older instructions">
      <p className="text-slate-700">{text}</p>
      {comparison && (
        <details className="mt-2">
          <summary className="cursor-pointer text-indigo-700">
            What changed since version {comparison.from}
          </summary>
          <div className="mt-2">
            <TextDiffView diff={comparison.diff} summary={comparison.summary} compact />
          </div>
        </details>
      )}
    </PanelSection>
  );
}
