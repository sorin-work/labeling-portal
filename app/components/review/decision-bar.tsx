import {
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type CSSProperties,
  type ReactNode,
  type Ref,
} from 'react';
import { Form } from 'react-router';

import { pageShortcut } from '~/domain/hotkeys';
import { SPOT_CHECK_VERDICTS } from '~/domain/spot-check';
import { formatDateTime } from '~/lib/format';

import { noImplicitSubmit } from '../no-implicit-submit';
import { Alert, Button, cx } from '../ui';
import { CategoryPicker } from './category-picker';

/**
 * The bar at the bottom of the window with whatever the reviewer can do now,
 * under the `children` it decides about. It is `sticky`, so at the end of the
 * page it stands below the content and not over it. While it floats, what
 * takes focus in the content scrolls clear of it: everything there has a
 * scroll margin as high as the bar is. (A scroll padding on the page would
 * do that too, but also scroll away whenever something in the bar takes
 * focus.) The bar never takes more than half of the window: on a very small
 * one its own content scrolls.
 */
export function DecisionBar({ bar, children }: { bar: ReactNode; children: ReactNode }) {
  const [height, setHeight] = useState(0);
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const element = ref.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => setHeight(element.offsetHeight));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return (
    <>
      <div
        className="space-y-4 [&_*]:scroll-mb-[var(--decision-bar)]"
        style={{ '--decision-bar': `${height + 12}px` } as CSSProperties}
        // for a text box the browser only brings the caret into view, and
        // does so without the margin
        onFocus={({ target }) => {
          if (!(target instanceof HTMLTextAreaElement)) return;
          requestAnimationFrame(() => target.scrollIntoView?.({ block: 'nearest' }));
        }}
      >
        {children}
      </div>
      <section
        ref={ref}
        aria-label="Decision"
        className="sticky bottom-0 z-10 -mx-4 max-h-[50vh] space-y-2 overflow-y-auto border-t border-slate-300 bg-white px-4 py-3 text-sm shadow-[0_-6px_16px_-8px_rgb(15_23_42/0.3)] sm:mx-0 sm:rounded-t-lg sm:border-x [@media(max-height:30rem)]:py-2"
      >
        {bar}
      </section>
    </>
  );
}

/** Radio buttons that look like buttons: one tab stop, the arrow keys choose. */
function ScoreField({
  score,
  onScore,
  hint,
}: {
  score: number | null;
  onScore: (score: number) => void;
  hint: string;
}) {
  return (
    <fieldset>
      <legend className="mb-1 font-medium">
        Quality score <span className="hidden font-normal text-slate-500 sm:inline">{hint}</span>
      </legend>
      <div className="flex gap-1">
        {[1, 2, 3, 4, 5].map((n) => (
          <label key={n} className="relative">
            <input
              type="radio"
              name="qaScore"
              value={n}
              checked={score === n}
              onChange={() => onScore(n)}
              className="peer sr-only"
            />
            <span
              className={cx(
                'grid h-9 w-9 cursor-pointer place-items-center rounded text-sm ring-1',
                'peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-indigo-600',
                score === n
                  ? 'bg-indigo-600 text-white ring-indigo-600'
                  : 'ring-slate-300 hover:bg-slate-50',
              )}
            >
              {n}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

const feedbackBox =
  'mt-1 block max-h-40 min-h-9 w-full rounded-md px-3 py-1.5 text-sm font-normal ring-1 ring-slate-300 [field-sizing:content]';

const barGrid =
  'grid items-end gap-x-4 gap-y-2 sm:grid-cols-[auto_minmax(0,1fr)] lg:grid-cols-[auto_minmax(0,1fr)_auto]';

/** The form of the reviewer who holds the submission. The page keeps its state. */
export function DecideForm({
  holdUntil,
  score,
  onScore,
  feedback,
  onFeedback,
  categories,
  corrected,
  fixing,
  onFix,
  onCancelFix,
  armed,
  imageFailed,
  busy,
  approveRef,
  feedbackRef,
  armedHintRef,
  stage,
}: {
  holdUntil: Date | string;
  score: number | null;
  onScore: (score: number) => void;
  feedback: string;
  onFeedback: (feedback: string) => void;
  /** what was wrong, for a send-back or a fix */
  categories: ComponentProps<typeof CategoryPicker>;
  /** the correction as JSON while fixing, else empty */
  corrected: string;
  fixing: boolean;
  onFix: () => void;
  onCancelFix: () => void;
  /** "a" was pressed: Enter approves */
  armed: boolean;
  /** a picture that did not load can be sent back, not approved or fixed */
  imageFailed: boolean;
  busy: boolean;
  approveRef: Ref<HTMLButtonElement>;
  feedbackRef: Ref<HTMLTextAreaElement>;
  armedHintRef: Ref<HTMLParagraphElement>;
  /** the review stage it is decided in, in a project that has them */
  stage?: {
    key: string;
    sendBack: 'annotator' | 'previous';
    sendsBackTo: string | null;
    approving: string;
  };
}) {
  return (
    <Form method="post" onKeyDown={noImplicitSubmit} className="space-y-2">
      {stage && (
        <>
          {/* what this page says is posted along, so a change of the stages is noticed */}
          <input type="hidden" name="stage" value={stage.key} />
          <input type="hidden" name="sendBack" value={stage.sendBack} />
          <p className="text-xs text-slate-600">
            {stage.approving}
            {stage.sendsBackTo &&
              ` Sending it back returns it to “${stage.sendsBackTo}”, and the annotator does not see your note.`}
          </p>
        </>
      )}
      <input type="hidden" name="corrected" value={corrected} />
      {armed && !fixing && (
        <p
          ref={armedHintRef}
          tabIndex={-1}
          role="status"
          className="rounded-md bg-indigo-50 px-3 py-2 text-sm text-indigo-800 outline-none"
        >
          Press {pageShortcut('review', 'approve')} to approve this submission. Any other key calls
          it off.{categories.picked.length > 0 && ' What you picked as wrong is not kept then.'}
        </p>
      )}
      <CategoryPicker {...categories} />
      <div className={barGrid}>
        <ScoreField
          score={score}
          onScore={onScore}
          hint={`(keys ${pageShortcut('review', 'score')})`}
        />
        <label className="block font-medium">
          <span className="flex justify-between gap-2">
            {stage?.sendsBackTo ? 'Note or feedback' : 'Feedback for the annotator'}
            <span className="text-xs font-normal text-slate-500">{feedback.length} / 2000</span>
          </span>
          <textarea
            ref={feedbackRef}
            name="feedback"
            rows={1}
            maxLength={2000}
            value={feedback}
            onChange={(event) => onFeedback(event.target.value)}
            className={feedbackBox}
            placeholder="Required when sending work back"
          />
        </label>
        <div className="flex flex-wrap gap-2 sm:col-span-2 lg:col-span-1">
          {fixing ? (
            <>
              <Button name="intent" value="fix" disabled={busy || imageFailed}>
                Save fix
              </Button>
              <Button
                type="button"
                variant="ghost"
                title={`Shortcut: ${pageShortcut('review', 'cancelFix')}`}
                onClick={onCancelFix}
              >
                Cancel
              </Button>
            </>
          ) : (
            <>
              <Button
                ref={approveRef}
                name="intent"
                value="approve"
                title={`Shortcut: ${pageShortcut('review', 'armApprove')}, then ${pageShortcut('review', 'approve')}`}
                disabled={busy || imageFailed}
                className={cx(armed && 'ring-2 ring-indigo-600 ring-offset-2')}
              >
                Approve
              </Button>
              <Button
                name="intent"
                value="send_back"
                variant="secondary"
                title={`${pageShortcut('review', 'feedback')} goes to the feedback box`}
                disabled={busy}
              >
                {stage?.sendsBackTo ? `Send back to ${stage.sendsBackTo}` : 'Send back'}
              </Button>
              <Button
                type="button"
                variant="ghost"
                title={`Shortcut: ${pageShortcut('review', 'fix')}`}
                disabled={imageFailed}
                onClick={onFix}
              >
                Fix it myself
              </Button>
            </>
          )}
        </div>
      </div>
      <p className="flex flex-wrap items-center gap-x-2 text-xs text-slate-500">
        <span>
          Reserved for you until {formatDateTime(holdUntil)}
          <span className="hidden sm:inline">, and for longer while you keep working</span>.
        </span>
        <button
          name="intent"
          value="let-go"
          disabled={busy}
          title="Hands the submission back so another reviewer can take it now"
          className="rounded px-1 py-0.5 font-medium text-slate-700 underline hover:bg-slate-100"
        >
          Let go of it
        </button>
      </p>
    </Form>
  );
}

/** Nobody has the submission: one button that reserves it. */
export function ReserveForm({ busy }: { busy: boolean }) {
  return (
    <Form method="post" className="flex flex-wrap items-center justify-between gap-3">
      <p className="text-slate-600">
        Nobody is reviewing this submission. Reserve it so no other reviewer picks it up while you
        look at it.
      </p>
      <Button name="intent" value="hold" disabled={busy}>
        Review this submission
      </Button>
    </Form>
  );
}

/**
 * Spot-check mode: accepted work that no reviewer had seen. A score, a
 * verdict and feedback the annotator sees on "My work"; nothing about the
 * work changes.
 */
export function SpotCheckForm({
  busy,
  categories,
}: {
  busy: boolean;
  categories: Omit<ComponentProps<typeof CategoryPicker>, 'onFocusChange' | 'shortcut'>;
}) {
  return (
    <Form method="post" onKeyDown={noImplicitSubmit} className="space-y-2">
      <p className="text-slate-600">
        Spot check: accepted without a review. What you record is shown to the annotator and on the
        quality page. It does not change the work, its pay or the task.
      </p>
      <CategoryPicker {...categories} />
      <div className={barGrid}>
        <fieldset>
          <legend className="mb-1 font-medium">Quality score</legend>
          <div className="flex h-9 items-center gap-3">
            {[1, 2, 3, 4, 5].map((n) => (
              <label key={n} className="flex items-center gap-1">
                <input type="radio" name="qaScore" value={n} required />
                {n}
              </label>
            ))}
          </div>
        </fieldset>
        <label className="block font-medium">
          Feedback for the annotator
          <textarea
            name="feedback"
            rows={1}
            maxLength={2000}
            className={feedbackBox}
            placeholder="Required when you would have sent it back"
          />
        </label>
        <div className="flex flex-wrap gap-2 sm:col-span-2 lg:col-span-1">
          <Button name="intent" value="spot_fine" disabled={busy}>
            {SPOT_CHECK_VERDICTS.APPROVE}
          </Button>
          <Button name="intent" value="spot_send_back" variant="secondary" disabled={busy}>
            {SPOT_CHECK_VERDICTS.SEND_BACK}
          </Button>
        </div>
      </div>
    </Form>
  );
}

/** Why there is nothing to decide here. */
export function NothingToDecide({ children }: { children: ReactNode }) {
  return <Alert tone="info">{children}</Alert>;
}
