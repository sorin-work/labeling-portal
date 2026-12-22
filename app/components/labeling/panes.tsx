import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react';

import { FOCUSABLE } from '../use-dialog-focus';
import { cx } from '../ui';

/**
 * The parts every labeling interface is made of, in the order they are read:
 * tools, the source (what the task is about), the answer. On most pages they
 * are under each other. In the split layout `app.css` puts source and answer
 * side by side under the tools. The order in the page never changes, so Tab
 * follows what is seen and nothing is mounted again.
 */
export function TaskPanes({ className, ...props }: ComponentProps<'div'>) {
  return <div className={cx('task-panes', className)} {...props} />;
}

export function TaskTools({ className, ...props }: ComponentProps<'div'>) {
  return <div className={cx('task-tools', className)} {...props} />;
}

/** What is judged or marked: the text, the picture, the two responses. */
export function TaskSource({ label, children }: { label: string; children: ReactNode }) {
  return (
    <ScrollPane label={label} className="task-source">
      {children}
    </ScrollPane>
  );
}

/** What the person says about it. */
export function TaskAnswer({ children }: { children: ReactNode }) {
  return (
    <ScrollPane label="Answer" className="task-answer">
      {children}
    </ScrollPane>
  );
}

/**
 * An area that scrolls by itself in some layouts. While it does, and nothing
 * in it takes focus, it is a tab stop of its own, so the keyboard can scroll
 * it. When everything fits it is not one.
 */
export function ScrollPane({
  label,
  className,
  children,
}: {
  label: string;
  className?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const stop = useScrollStop(ref);
  return (
    <div
      ref={ref}
      className={className}
      {...(stop ? { tabIndex: 0, role: 'group', 'aria-label': label } : {})}
    >
      {children}
    </div>
  );
}

/** True while the element scrolls and nothing in it can take focus. */
export function useScrollStop(ref: { readonly current: HTMLElement | null }): boolean {
  const [stop, setStop] = useState(false);
  const measure = useRef(() => {
    const element = ref.current;
    if (!element) return;
    const scrolls =
      element.scrollHeight > element.clientHeight + 1 &&
      ['auto', 'scroll'].includes(window.getComputedStyle(element).overflowY);
    setStop(scrolls && element.querySelector(FOCUSABLE) === null);
  });
  // after every render, because what is inside may have changed, and when
  // the element itself changes size (another layout, another window)
  useEffect(() => measure.current());
  useEffect(() => {
    const element = ref.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => measure.current());
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return stop;
}
