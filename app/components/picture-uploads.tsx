import { useEffect, useRef, useState } from 'react';

import { MAX_FILES_BYTES, MAX_PICTURE_BYTES, MAX_UPLOADS, megabytes } from '~/domain/files';

import { Button, Field } from './ui';

type Item = {
  key: number;
  name: string;
  bytes: number;
  sent: number;
  /** once the server has made room for it */
  id?: string;
  state: 'waiting' | 'sending' | 'there' | 'failed';
  error?: string;
};

/** How many files are sent at the same time. */
const AT_ONCE = 3;
/** Longer lists only name what went wrong. */
const LISTED = 10;

const FAILED = 'It could not be sent. Check the connection and choose it again.';

/**
 * Sends a file to the address the server gave, which can be another host. With
 * XMLHttpRequest and not `fetch`, because only it says how far it is.
 */
function send(file: File, address: string, request: XMLHttpRequest, onSent: (n: number) => void) {
  return new Promise<boolean>((resolve) => {
    request.open('PUT', address);
    request.upload.onprogress = (event) => onSent(event.loaded);
    request.onload = () => resolve(request.status >= 200 && request.status < 300);
    request.onerror = () => resolve(false);
    request.onabort = () => resolve(false);
    request.send(file);
  });
}

/**
 * Pictures for the rows of an import. They are sent as soon as they are chosen,
 * straight to the storage, and the form then only posts their ids. So a problem
 * in the rows does not mean sending them again. `onBusy` keeps the form from
 * being posted while something is on its way.
 */
export function PictureUploads({
  projectId,
  used,
  onBusy,
}: {
  projectId: string;
  /** what a refused import says: uploads that are still there keep their place */
  used?: boolean;
  onBusy: (busy: boolean) => void;
}) {
  const url = `/projects/${projectId}/uploads`;
  const [items, setItems] = useState<Item[]>([]);
  const [refused, setRefused] = useState<string | null>(null);
  const queue = useRef<Array<{ key: number; file: File }>>([]);
  const running = useRef(new Map<number, XMLHttpRequest>());
  const lanes = useRef(0);
  const nextKey = useRef(1);

  const patch = (key: number, change: Partial<Item>) =>
    setItems((list) => list.map((item) => (item.key === key ? { ...item, ...change } : item)));

  const busy = items.some((item) => item.state === 'waiting' || item.state === 'sending');
  const tell = useRef(onBusy);
  useEffect(() => {
    tell.current = onBusy;
  });
  useEffect(() => tell.current(busy), [busy]);
  // leaving the page stops what is on its way
  useEffect(() => {
    const requests = running.current;
    return () => {
      queue.current = [];
      for (const request of requests.values()) request.abort();
    };
  }, []);

  const forget = (id: string) =>
    fetch(url, { method: 'DELETE', body: JSON.stringify({ id }) }).catch(() => undefined);

  const sendOne = async (key: number, file: File) => {
    const request = new XMLHttpRequest();
    running.current.set(key, request);
    patch(key, { state: 'sending' });
    try {
      const response = await fetch(url, {
        method: 'POST',
        body: JSON.stringify({ name: file.name, bytes: file.size }),
      });
      const started = (await response.json()) as { id?: string; address?: string; error?: string };
      if (!response.ok || !started.id || !started.address) {
        return patch(key, { state: 'failed', error: started.error ?? FAILED });
      }
      const { id } = started;
      // taken out of the list while the server was asked
      if (!running.current.has(key)) return void forget(id);
      patch(key, { id });
      const arrived = await send(file, started.address, request, (sent) => patch(key, { sent }));
      if (arrived) return patch(key, { state: 'there', sent: file.size });
      void forget(id);
      patch(key, { state: 'failed', id: undefined, error: FAILED });
    } catch {
      patch(key, { state: 'failed', error: FAILED });
    } finally {
      running.current.delete(key);
    }
  };

  const work = async () => {
    lanes.current += 1;
    for (let next = queue.current.shift(); next; next = queue.current.shift()) {
      await sendOne(next.key, next.file);
    }
    lanes.current -= 1;
  };

  const add = (files: File[]) => {
    const room = MAX_UPLOADS - items.length;
    setRefused(
      files.length > room
        ? `An import can bring at most ${MAX_UPLOADS} files. Put them in a zip.`
        : null,
    );
    if (files.length > room) return;
    // the same picture chosen again replaces one that failed
    const names = new Set(files.map((file) => file.name));
    const fresh = files.map((file) => ({ key: nextKey.current++, file }));
    setItems((list) => [
      ...list.filter((item) => item.state !== 'failed' || !names.has(item.name)),
      ...fresh.map(({ key, file }): Item => ({
        key,
        name: file.name,
        bytes: file.size,
        sent: 0,
        state: 'waiting',
      })),
    ]);
    queue.current.push(...fresh);
    for (let lane = lanes.current; lane < AT_ONCE; lane++) void work();
  };

  const remove = (item: Item) => {
    queue.current = queue.current.filter((next) => next.key !== item.key);
    const request = running.current.get(item.key);
    running.current.delete(item.key);
    request?.abort();
    if (item.id && item.state === 'there') void forget(item.id);
    setItems((list) => list.filter((other) => other.key !== item.key));
  };

  const there = items.filter((item) => item.state === 'there');
  const failed = items.filter((item) => item.state === 'failed');
  const total = items.reduce((sum, item) => sum + item.bytes, 0);
  const sent = items.reduce((sum, item) => sum + Math.min(item.sent, item.bytes), 0);
  const percent = total ? Math.floor((sent / total) * 100) : 0;
  const listed = items.length <= LISTED ? items : failed.slice(0, LISTED);

  return (
    <div>
      <Field
        label="Pictures"
        htmlFor="pictures"
        hint={`Only when rows name files (cat-01.jpg) instead of addresses: a zip, or the pictures themselves. JPEG, PNG, GIF, WebP or AVIF, up to ${megabytes(MAX_PICTURE_BYTES)} each and ${megabytes(MAX_FILES_BYTES)} together. They are sent as soon as you choose them.`}
      >
        <input
          id="pictures"
          type="file"
          multiple
          accept=".zip,.jpg,.jpeg,.png,.gif,.webp,.avif"
          className="block w-full text-sm"
          onChange={(event) => {
            const files = [...(event.target.files ?? [])];
            // so that the same file can be chosen again
            event.target.value = '';
            if (files.length) add(files);
          }}
        />
      </Field>
      {/* one field for all: hundreds of them would not fit in what a form may hold */}
      <input type="hidden" name="uploads" value={there.map((item) => item.id).join(' ')} />
      <div role="status" className="mt-2 text-sm text-slate-600">
        {busy
          ? `Sending ${items.length === 1 ? items[0].name : `${items.length} files`}…`
          : there.length > 0 &&
            `${there.length === 1 ? '1 file is' : `${there.length} files are`} there (${megabytes(
              there.reduce((sum, item) => sum + item.bytes, 0),
            )}) and will be used by this import.${used ? ' There is no need to send anything again.' : ''}`}
      </div>
      {busy && (
        <progress
          className="mt-1 h-2 w-full max-w-sm"
          max={100}
          value={percent}
          aria-label="Pictures sent"
        />
      )}
      {(refused || failed.length > 0) && (
        <p role="alert" className="mt-2 text-sm text-rose-700">
          {refused ??
            `${failed.length === 1 ? '1 file was' : `${failed.length} files were`} not sent.`}
        </p>
      )}
      {listed.length > 0 && (
        <ul className="mt-2 divide-y divide-slate-100 rounded-md bg-white text-sm ring-1 ring-slate-200">
          {listed.map((item) => (
            <li key={item.key} className="flex items-center gap-3 px-3 py-1.5">
              <span className="min-w-0 flex-1 break-words">
                {item.name} <span className="text-xs text-slate-500">{megabytes(item.bytes)}</span>
                {item.error && <span className="block text-rose-700">{item.error}</span>}
              </span>
              <Button
                type="button"
                variant="ghost"
                aria-label={`Remove ${item.name}`}
                onClick={() => remove(item)}
              >
                Remove
              </Button>
            </li>
          ))}
        </ul>
      )}
      {items.length > LISTED && (
        <p className="mt-2">
          <Button type="button" variant="ghost" onClick={() => items.forEach(remove)}>
            Remove all {items.length} files
          </Button>
        </p>
      )}
    </div>
  );
}
