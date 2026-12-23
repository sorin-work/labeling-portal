import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { useNavigate } from 'react-router';

import type { Answer } from '~/domain/answers';
import {
  anchorChange,
  anchorChoices,
  COMMENT_REFRESH_SECONDS,
  commentParts,
  isOfAnswer,
  marksName,
} from '~/domain/comments';
import { isTextEntry } from '~/domain/hotkeys';
import type { TaskSchema } from '~/domain/task-schema';
import { formatDateTime, formatRelative } from '~/lib/format';
import type { PanelPlace, PanelView, ThreadView } from '~/models/comments.server';

import { CommentComposer, isPostKey, type Named } from './comment-composer';
import { focusTarget } from './labeling/use-hotkeys';
import { Badge, Button, Card } from './ui';

const ROUTE = '/comment-threads';

type Failure = { ok: false; status: number; message: string };
type Posted = { ok: true; thread: ThreadView; unknown: string[]; released?: boolean };

async function ask<T extends { ok: true }>(url: string, body?: FormData): Promise<T | Failure> {
  try {
    const response = await fetch(url, body ? { method: 'POST', body } : undefined);
    // the session ended and the sign-in page came back
    if (response.redirected) {
      return {
        ok: false,
        status: 401,
        message: 'You are signed out. Sign in in another tab, then try again here.',
      };
    }
    const json = (await response.json()) as T | { message?: string };
    if (response.ok) return json as T;
    return {
      ok: false,
      status: response.status,
      message: ('message' in json && json.message) || 'That did not work. Try again.',
    };
  } catch {
    return { ok: false, status: 0, message: 'There was no answer from the server. Try again.' };
  }
}

/** A key for one comment. `crypto.randomUUID` is missing on plain http. */
const newKey = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('');

/**
 * The key a comment is posted with. Trying again with the same text sends the
 * same key, so a comment that did arrive the first time is not made twice.
 */
function usePostKey() {
  const last = useRef({ text: '', key: '' });
  return (text: string) => {
    if (last.current.text !== text) last.current = { text, key: newKey() };
    return last.current.key;
  };
}

const byOthers = (view: PanelView) =>
  view.threads.flatMap((t) => t.comments.filter((c) => !c.mine));

const quoted = (words: string[]) => words.map((w) => `“@${w}”`).join(', ');

/**
 * The threads of a task next to the work on it. One component for the work,
 * revise, review and task pages and for the page of a single thread. It loads
 * and posts through a route of its own with plain `fetch`: a fetcher or a
 * form of the page would reload the page's data, and a fetcher that fails
 * puts the error page in place of the task and the answer in progress.
 */
export function CommentPanel({
  place,
  schema,
  data,
  answers,
  live = false,
  claim,
}: {
  place: PanelPlace;
  schema: TaskSchema;
  data: Record<string, unknown>;
  /** the answer of each submission on the page, to point at its spans and boxes */
  answers?: Record<string, Answer | null>;
  /** `answers` is being worked on, so threads are compared with it as it is now */
  live?: boolean;
  /** on the work page: the claim, which a question keeps or gives up */
  claim?: Claim;
}) {
  const navigate = useNavigate();
  const [view, setView] = useState<PanelView | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [writing, setWriting] = useState(false);
  const [said, setSaid] = useState('');
  const [note, setNote] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  // an answer that was on its way while something was posted is out of date
  const version = useRef(0);
  // what others had written the last time the comments were loaded
  const known = useRef<Set<string> | null>(null);
  const query = new URLSearchParams(place as Record<string, string>).toString();

  const load = useCallback(async () => {
    const asked = ++version.current;
    const reply = await ask<PanelView & { ok: true }>(`${ROUTE}?${query}`);
    if (asked !== version.current) return;
    setNow(Date.now());
    if (!reply.ok) {
      // what is on the screen stays there when a refresh fails
      setFailure(reply);
      return;
    }
    setFailure(null);
    const others = byOthers(reply);
    const fresh = known.current ? others.filter((c) => !known.current?.has(c.id)) : [];
    known.current = new Set(others.map((c) => c.id));
    if (fresh.length > 0) setSaid(`New comment from ${fresh[fresh.length - 1].author}.`);
    setView(reply);
  }, [query]);

  useEffect(() => {
    void load();
    return () => {
      version.current += 1;
    };
  }, [load]);

  // someone who keeps their claim while they wait sees the answer come in
  const waiting = view?.threads.some((t) => t.status === 'OPEN') ?? false;
  useEffect(() => {
    const look = () => {
      if (document.visibilityState === 'visible') void load();
    };
    document.addEventListener('visibilitychange', look);
    const timer = waiting ? window.setInterval(look, COMMENT_REFRESH_SECONDS * 1000) : undefined;
    return () => {
      document.removeEventListener('visibilitychange', look);
      window.clearInterval(timer);
    };
  }, [load, waiting]);

  /** Sends one change and puts the thread that comes back in its place. */
  const send = async (fields: Record<string, string>, done: string): Promise<Posted | Failure> => {
    const body = new FormData();
    for (const [name, value] of Object.entries(fields)) body.set(name, value);
    const reply = await ask<Posted>(ROUTE, body);
    if (!reply.ok) return reply;
    version.current += 1;
    setNow(Date.now());
    setView((before) => {
      if (!before) return before;
      const there = before.threads.some((t) => t.id === reply.thread.id);
      return {
        ...before,
        threads: there
          ? before.threads.map((t) => (t.id === reply.thread.id ? reply.thread : t))
          : [...before.threads, reply.thread],
      };
    });
    setSaid(done);
    setNote(
      reply.unknown.length > 0
        ? `${quoted(reply.unknown)} ${reply.unknown.length === 1 ? 'was' : 'were'} not told: nobody by that name can see this thread.`
        : null,
    );
    return reply;
  };

  // Keys pressed in a comment are for the comment. The key map leaves plain
  // keys in a text box alone, but Ctrl+Enter and Escape work in one, and must
  // not hand in the task or close its skip form from here. They still bubble,
  // so writing a comment counts as being at work on the page.
  const keepKeys = (event: KeyboardEvent) => {
    const typing = isTextEntry(focusTarget(event.target));
    if (isPostKey(event) || (event.key === 'Escape' && typing)) event.preventDefault();
  };

  const openThreads = view?.threads.filter((t) => t.status === 'OPEN') ?? [];
  const resolved = view?.threads.filter((t) => t.status === 'RESOLVED') ?? [];
  const thread = (t: ThreadView) => (
    <Thread
      key={t.id}
      thread={t}
      people={view?.people ?? []}
      now={now}
      earlier={'assignmentId' in place && t.own && t.assignmentId !== place.assignmentId}
      single={'threadId' in place}
      change={
        live && t.assignmentId && answers && t.assignmentId in answers
          ? anchorChange(
              t.anchor,
              data,
              answers[t.assignmentId] ?? (schema.kind === 'ner' ? { spans: [] } : null),
            )
          : t.anchorChange
      }
      send={send}
    />
  );

  return (
    <Card>
      <section aria-label="Comments" onKeyDown={keepKeys} className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">
            Comments{openThreads.length > 0 && ` (${openThreads.length} open)`}
          </h2>
          {view && !('threadId' in place) && (
            <Button
              type="button"
              variant="secondary"
              aria-expanded={writing}
              onClick={() => setWriting((w) => !w)}
            >
              {view.own ? 'Ask a question' : 'New comment'}
            </Button>
          )}
        </div>
        <p role="status" className="sr-only">
          {said}
        </p>
        {view?.gold && (
          <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900 ring-1 ring-amber-200">
            This is a gold task, and its annotators may not know. Do not say so in a thread they can
            see.
          </p>
        )}
        {note && (
          <p role="status" className="rounded-md bg-sky-50 px-3 py-2 text-sm text-sky-900">
            {note}
          </p>
        )}
        {!view && !failure && <p className="text-sm text-slate-500">Loading comments…</p>}
        {!view && failure && (
          <div className="space-y-2 text-sm text-slate-600">
            <p>
              {failure.status === 404
                ? 'There are no comments to show here.'
                : `The comments could not be loaded. ${failure.message}`}
            </p>
            {failure.status !== 404 && (
              <Button type="button" variant="secondary" onClick={() => void load()}>
                Load the comments again
              </Button>
            )}
          </div>
        )}
        {view && writing && (
          <NewThread
            view={view}
            schema={schema}
            data={data}
            answers={answers ?? {}}
            claim={claim}
            atSubmission={'assignmentId' in place}
            send={send}
            onClose={() => setWriting(false)}
            onLetGo={() => void navigate(`/projects/${claim?.projectId}`)}
          />
        )}
        {view && view.threads.length === 0 && !writing && (
          <p className="text-sm text-slate-500">
            {view.own
              ? 'Something unclear? Ask here. Reviewers and managers see your question, other annotators do not.'
              : 'No comments yet.'}
          </p>
        )}
        {openThreads.length > 0 && <ul className="space-y-3">{openThreads.map(thread)}</ul>}
        {resolved.length > 0 &&
          ('threadId' in place ? (
            <ul className="space-y-3">{resolved.map(thread)}</ul>
          ) : (
            <details>
              <summary className="cursor-pointer text-sm text-slate-600">
                {resolved.length} resolved
              </summary>
              <ul className="mt-3 space-y-3">{resolved.map(thread)}</ul>
            </details>
          ))}
      </section>
    </Card>
  );
}

type Send = (fields: Record<string, string>, done: string) => Promise<Posted | Failure>;

/** The claim on the work page, for a question that gives it up. */
type Claim = {
  projectId: string;
  hasAnswer: boolean;
  /** true while the release is on its way, when no draft may be saved any more */
  onLettingGo: (going: boolean) => void;
};

const TASK_ONLY = '';

/** What the new thread is about, who will see it, and what becomes of the claim. */
function NewThread({
  view,
  schema,
  data,
  answers,
  claim,
  atSubmission,
  send,
  onClose,
  onLetGo,
}: {
  view: PanelView;
  schema: TaskSchema;
  data: Record<string, unknown>;
  answers: Record<string, Answer | null>;
  claim?: Claim;
  /** the page shows one submission, and not all of a task's */
  atSubmission: boolean;
  send: Send;
  onClose: () => void;
  onLetGo: () => void;
}) {
  const id = useId();
  const keyFor = usePostKey();
  const { own, subjects } = view;
  // On one submission a comment is for its annotator, unless the task is gold:
  // then one that slips out is for reviewers only. The task page starts there.
  const [about, setAbout] = useState(
    atSubmission && !view.gold ? (subjects[0]?.assignmentId ?? TASK_ONLY) : TASK_ONLY,
  );
  const [anchor, setAnchor] = useState('');
  const subject = subjects.find((s) => s.assignmentId === about);
  const { fields, marks } = anchorChoices(schema, data, answers[about] ?? null);
  // what was chosen can be gone from the answer by now; it is still the choice
  const gone = anchor !== '' && ![...fields, ...marks].some((c) => c.value === anchor);
  const people: Named[] =
    subject?.annotator && subject.sees
      ? [{ name: subject.annotator, role: 'Annotator' }, ...view.people]
      : view.people;

  const post = async (body: string, letGo: boolean): Promise<string | null> => {
    if (letGo) claim?.onLettingGo(true);
    const reply = await send(
      {
        intent: 'open',
        ...(about ? { assignmentId: about } : { taskId: view.taskId ?? '' }),
        anchor,
        body,
        key: keyFor(JSON.stringify([about, anchor, body])),
        ...(letGo ? { letGo: '1' } : {}),
      },
      own ? 'Question posted.' : 'Comment posted.',
    );
    if (!reply.ok) {
      if (letGo) claim?.onLettingGo(false);
      return reply.message;
    }
    onClose();
    if (letGo) onLetGo();
    return null;
  };

  return (
    <div className="rounded-md bg-slate-50 p-3 ring-1 ring-slate-200">
      <CommentComposer
        label={own ? 'Your question' : 'Your comment'}
        people={people}
        postLabel={claim ? 'Ask and keep the task' : own ? 'Ask' : 'Post'}
        second={
          claim && {
            label: 'Ask and let it go',
            confirm: () =>
              !claim.hasAnswer ||
              confirm(
                'Your answer for this task has not been submitted. Ask and release the task anyway?',
              ),
          }
        }
        onPost={post}
        onCancel={onClose}
      >
        {!own && (
          <div>
            <label htmlFor={`${id}-who`} className="block font-medium text-slate-700">
              Who sees it
            </label>
            <select
              id={`${id}-who`}
              value={about}
              onChange={(event) => {
                setAbout(event.target.value);
                // a span or box belongs to the answer it was picked from
                if (gone || isOfAnswer(anchor)) setAnchor('');
              }}
              className="mt-1 block w-full rounded-md border-0 bg-white py-1.5 pl-2 pr-8 text-sm ring-1 ring-slate-300"
            >
              <option value={TASK_ONLY}>Reviewers and managers only</option>
              {subjects.map((s) => (
                <option key={s.assignmentId} value={s.assignmentId}>
                  {s.annotator} and reviewers
                </option>
              ))}
            </select>
            {subject && !subject.sees && (
              <p className="mt-1 text-xs text-slate-600">
                {subject.annotator} can no longer open this project, so they will not see it.
              </p>
            )}
          </div>
        )}
        <div>
          <label htmlFor={`${id}-about`} className="block font-medium text-slate-700">
            About
          </label>
          <select
            id={`${id}-about`}
            value={anchor}
            onChange={(event) => setAnchor(event.target.value)}
            className="mt-1 block w-full rounded-md border-0 bg-white py-1.5 pl-2 pr-8 text-sm ring-1 ring-slate-300"
          >
            <option value="">The whole task</option>
            {gone && <option value={anchor}>What you picked, not in the answer any more</option>}
            {marks.length > 0 && (
              <optgroup label={marksName(schema)}>
                {marks.map((c, i) => (
                  <option key={`${c.value}-${i}`} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </optgroup>
            )}
            {fields.length > 0 && (
              <optgroup label="Fields">
                {fields.map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
        </div>
        {claim && (
          <p className="text-xs text-slate-600">
            Asking does not add time. Keep the task and the clock runs on; when it runs out the task
            goes back to the queue. Let it go and someone else can take it, or you again later. Your
            question stays either way.
          </p>
        )}
      </CommentComposer>
    </div>
  );
}

function Thread({
  thread,
  people,
  now,
  earlier,
  single,
  change,
  send,
}: {
  thread: ThreadView;
  people: Named[];
  now: number;
  /** asked on an earlier claim of the same task */
  earlier: boolean;
  /** on the page of this one thread */
  single: boolean;
  change: string | null;
  send: Send;
}) {
  const [replying, setReplying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const keyFor = usePostKey();
  const isOpen = thread.status === 'OPEN';
  const named: Named[] =
    thread.annotator && thread.annotatorSees
      ? [{ name: thread.annotator, role: 'Annotator' }, ...people]
      : people;

  const act = async (fields: Record<string, string>, done: string) => {
    const reply = await send(fields, done);
    setError(reply.ok ? null : reply.message);
  };

  const audience = thread.own
    ? earlier
      ? `From your earlier claim ${thread.ref}`
      : null
    : thread.annotator === null
      ? 'Reviewers and managers only'
      : thread.annotatorSees
        ? `On the work of ${thread.annotator}, who sees this`
        : `On the work of ${thread.annotator}, who can no longer open the project`;

  return (
    <li className="space-y-2 rounded-md p-3 text-sm ring-1 ring-slate-200">
      <div className="space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone={isOpen ? 'indigo' : 'slate'}>{isOpen ? 'Open' : 'Resolved'}</Badge>
          {audience && <span className="text-xs text-slate-600">{audience}</span>}
          {thread.toClients && <Badge tone="amber">The client reads this</Badge>}
        </div>
        {(thread.anchor.on !== 'task' || single) && (
          <p className="break-words border-l-2 border-slate-300 pl-2 text-slate-700">
            {thread.anchorText}
          </p>
        )}
        {change && <p className="text-xs text-amber-800">{change}</p>}
      </div>
      <ul className="space-y-3">
        {thread.comments.map((c) => (
          <CommentItem key={c.id} comment={c} people={named} now={now} send={send} />
        ))}
      </ul>
      {!isOpen && (
        <p className="text-xs text-slate-600">
          Resolved by {thread.resolvedBy}
          {thread.resolvedAt && ` on ${formatDateTime(thread.resolvedAt)}`}. A reply opens it again.
        </p>
      )}
      {error && (
        <p role="alert" className="text-xs text-rose-700">
          {error}
        </p>
      )}
      {thread.full && (
        <p className="text-xs text-slate-600">This thread is full. Start a new one.</p>
      )}
      {replying && (
        <CommentComposer
          label={thread.toClients ? 'Your reply, which the client reads too' : 'Your reply'}
          people={named}
          postLabel={isOpen ? 'Reply' : 'Reply and reopen'}
          onCancel={() => setReplying(false)}
          onPost={async (body) => {
            const reply = await send(
              { intent: 'reply', threadId: thread.id, body, key: keyFor(body) },
              'Reply posted.',
            );
            if (!reply.ok) return reply.message;
            setReplying(false);
            return null;
          }}
        />
      )}
      {/* the buttons stay while someone writes, so focus has a place to go back to */}
      <div className="flex flex-wrap gap-2">
        {!thread.full && (
          <Button
            type="button"
            variant="secondary"
            aria-expanded={replying}
            aria-label={`Reply to ${thread.openedByMe ? 'your thread' : `the thread by ${thread.openedBy}`}`}
            onClick={() => setReplying((r) => !r)}
          >
            Reply…
          </Button>
        )}
        {isOpen && thread.mayResolve && (
          <Button
            type="button"
            variant="ghost"
            onClick={() => void act({ intent: 'resolve', threadId: thread.id }, 'Resolved.')}
          >
            Resolve
          </Button>
        )}
        {!isOpen && (
          <Button
            type="button"
            variant="ghost"
            onClick={() => void act({ intent: 'reopen', threadId: thread.id }, 'Opened again.')}
          >
            Reopen
          </Button>
        )}
        <ClientAccessButton thread={thread} act={act} />
      </div>
    </li>
  );
}

/** For managers: lets the clients of the project into a thread, after saying what they will read. */
function ClientAccessButton({
  thread,
  act,
}: {
  thread: ThreadView;
  act: (fields: Record<string, string>, done: string) => Promise<void>;
}) {
  if (thread.toClients ? !thread.canCloseToClients : !thread.canOpenToClients) return null;
  if (thread.toClients) {
    return (
      <Button
        type="button"
        variant="ghost"
        onClick={() =>
          void act({ intent: 'close-to-clients', threadId: thread.id }, 'Closed to the client.')
        }
      >
        Close to the client
      </Button>
    );
  }
  const written = thread.comments.length;
  return (
    <Button
      type="button"
      variant="ghost"
      onClick={() => {
        const all =
          written === 1 ? 'the comment in it' : `all ${written} comments in it, from the first on`;
        if (
          !confirm(
            `Let the clients of this project read this thread and reply? They read ${all}. The names of colleagues become “Annotator 1” and “Reviewer 1”; everything else is shown as it was written, so read it through first.`,
          )
        ) {
          return;
        }
        void act({ intent: 'open-to-clients', threadId: thread.id }, 'Opened to the client.');
      }}
    >
      Open to the client…
    </Button>
  );
}

function CommentItem({
  comment,
  people,
  now,
  send,
}: {
  comment: ThreadView['comments'][number];
  people: Named[];
  now: number;
  send: Send;
}) {
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const who = comment.mine ? 'You' : comment.author;
  const editable =
    comment.editableUntil !== null && new Date(comment.editableUntil).getTime() > now;
  const small = 'text-xs text-indigo-700 hover:underline';

  return (
    <li>
      <div className="flex flex-wrap items-baseline gap-x-2 text-xs text-slate-600">
        <span className="text-sm font-medium text-slate-900">{who}</span>
        {comment.byAnnotator && !comment.mine && <span>annotator</span>}
        {comment.byClient && <span>client</span>}
        <time dateTime={comment.createdAt} title={formatDateTime(comment.createdAt)}>
          {formatRelative(comment.createdAt, new Date(now))}
        </time>
        {comment.edited && !comment.removed && <span>edited</span>}
      </div>
      {comment.removed ? (
        <p className="italic text-slate-600">A manager removed this comment.</p>
      ) : (
        <>
          {editing ? (
            <CommentComposer
              label="Change your comment"
              people={people}
              initial={comment.body}
              postLabel="Save"
              onCancel={() => setEditing(false)}
              onPost={async (body) => {
                const reply = await send(
                  { intent: 'edit', commentId: comment.id, body },
                  'Comment changed.',
                );
                if (!reply.ok) return reply.message;
                setEditing(false);
                return null;
              }}
            />
          ) : (
            <CommentText body={comment.body} mentions={comment.mentions} />
          )}
          <div className="flex gap-3">
            {editable && (
              <button
                type="button"
                className={small}
                aria-label="Edit your comment"
                aria-expanded={editing}
                onClick={() => setEditing((e) => !e)}
              >
                Edit
              </button>
            )}
            {comment.mayRemove && (
              <button
                type="button"
                className={small}
                aria-label={`Remove the comment by ${comment.author}`}
                onClick={async () => {
                  if (!confirm('Remove this comment? Its text is deleted for everyone.')) return;
                  const reply = await send(
                    { intent: 'remove', commentId: comment.id },
                    'Comment removed.',
                  );
                  setError(reply.ok ? null : reply.message);
                }}
              >
                Remove
              </button>
            )}
          </div>
          {error && (
            <p role="alert" className="text-xs text-rose-700">
              {error}
            </p>
          )}
        </>
      )}
    </li>
  );
}

/** The text as React text nodes: no part of it is ever read as HTML. */
export function CommentText({ body, mentions }: { body: string; mentions: string[] }) {
  return (
    <p className="whitespace-pre-wrap break-words text-slate-800">
      {commentParts(body, mentions).map((part, i) =>
        part.kind === 'link' ? (
          <a
            key={i}
            href={part.text}
            target="_blank"
            rel="noopener noreferrer nofollow"
            className="break-all text-indigo-700 underline"
          >
            {part.text}
          </a>
        ) : part.kind === 'mention' ? (
          <span key={i} className="font-medium text-indigo-700">
            {part.text}
          </span>
        ) : (
          part.text
        ),
      )}
    </p>
  );
}
