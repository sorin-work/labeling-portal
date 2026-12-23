import { useCallback, useEffect, useRef, useState, type ImgHTMLAttributes } from 'react';

import { SKIP_BROKEN } from '~/domain/skip';

/**
 * What a task shows when its image does not load: a dead link, a host that is
 * down, a file that is not an image. The browser loads task images itself
 * (the server never fetches them), so this is the only place that knows.
 */
export function ImageFailed({ src, readOnly }: { src: string; readOnly?: boolean }) {
  return (
    <div
      role="alert"
      className="rounded-md bg-amber-50 px-4 py-3 text-sm text-amber-900 ring-1 ring-amber-200"
    >
      <p className="font-medium">The image did not load.</p>
      <p className="mt-1 break-all font-mono text-xs">
        {storedPath(src) ? '(a file kept by this portal)' : src || '(no address)'}
      </p>
      {!readOnly && (
        <p className="mt-1">
          Reload the page to try again. If it still does not load, skip the task with “{SKIP_BROKEN}
          ”.
        </p>
      )}
    </div>
  );
}

/** The part of a stored file's address that stays when it gets a new date; null for any other address. */
const storedPath = (src: string) => /^\/files\/[^/?]+/.exec(src)?.[0] ?? null;

/** A new address for a stored file, if the person may still see the task. */
async function askAgain(path: string): Promise<string | null> {
  try {
    const response = await fetch(`${path}/again`);
    const { address } = (await response.json()) as { address?: unknown };
    return response.ok && typeof address === 'string' ? address : null;
  } catch {
    return null;
  }
}

/**
 * Tells whether an image failed. A cached image can fail before React
 * listens for `error` (after a reload), so the element is asked as well.
 *
 * `src` is the address to use. The address of a stored file runs out after some
 * minutes, so when one fails the server is asked once for a new one before the
 * picture counts as failed. And a page that is loaded again brings a new address
 * for the same picture: the one that is on screen stays.
 */
export function useImageFailed(given: string) {
  const ref = useRef<HTMLImageElement>(null);
  const [shown, setShown] = useState({ given, src: given, failed: false, asked: false });
  const path = storedPath(given);
  let now = shown;
  if (
    given !== shown.given &&
    (path === null || path !== storedPath(shown.given) || shown.failed)
  ) {
    now = { given, src: given, failed: false, asked: false };
    setShown(now);
  }
  const { src } = now;
  const onError = useCallback(() => {
    const failed = (s: typeof shown) => (s.src === src ? { ...s, failed: true } : s);
    if (path === null || now.asked) return setShown(failed);
    setShown((s) => (s.src === src ? { ...s, asked: true } : s));
    void askAgain(path).then((address) =>
      setShown((s) => {
        if (s.src !== src) return s;
        return address && address !== src ? { ...s, src: address } : { ...s, failed: true };
      }),
    );
  }, [path, src, now.asked]);
  useEffect(() => {
    const image = ref.current;
    if (image?.complete && image.naturalWidth === 0 && image.currentSrc) onError();
    // asked once per address: what fails after that says so itself
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src]);
  return { ref, src, failed: now.failed, onError };
}

/** Tells the page when an image fails or loads (`LabelingProps.onImageFailed`). */
export function useReportImageFailed(failed: boolean, report?: (failed: boolean) => void) {
  const latest = useRef(report);
  useEffect(() => {
    latest.current = report;
  });
  useEffect(() => {
    latest.current?.(failed);
  }, [failed]);
}

/** The image of a task, or the message that it did not load. */
export function TaskImage({
  alt,
  readOnly,
  image,
  ...props
}: {
  alt: string;
  readOnly?: boolean;
  /** from `useImageFailed` with the address of the image */
  image: ReturnType<typeof useImageFailed>;
} & Omit<ImgHTMLAttributes<HTMLImageElement>, 'src' | 'alt'>) {
  if (image.failed) return <ImageFailed src={image.src} readOnly={readOnly} />;
  return <img ref={image.ref} src={image.src} alt={alt} onError={image.onError} {...props} />;
}
