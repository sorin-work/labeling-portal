import type { ReactNode } from 'react';

import type { FormComponentType } from '~/domain/form-schema';

/** Signs of the builder, drawn on a 20 by 20 grid. They only accompany words. */
const PATHS: Record<FormComponentType | 'up' | 'down' | 'remove' | 'copy' | 'grip', ReactNode> = {
  field: <path d="M3 5h14v10H3zM3 8.5h14M8 8.5V15" />,
  heading: <path d="M5 4v12M15 4v12M5 10h10" />,
  note: <path d="M4 3.5h12v9l-4 4H4zM12 16.5v-4h4M7 7h6M7 10h4" />,
  single_choice: (
    <>
      <circle cx="10" cy="10" r="6.5" />
      <circle cx="10" cy="10" r="2.5" fill="currentColor" stroke="none" />
    </>
  ),
  multi_choice: <path d="M4 4h12v12H4zM7 10l2.2 2.2L13.2 8" />,
  rating: <path d="M10 3.2l2.1 4.3 4.7.7-3.4 3.3.8 4.7-4.2-2.2-4.2 2.2.8-4.7-3.4-3.3 4.7-.7z" />,
  yes_no: <path d="M2.8 10.5l2.4 2.4 4-5M12 7.5l5 5M17 7.5l-5 5" />,
  short_text: <path d="M3 6.5h14v7H3zM6 8.7v2.6" />,
  long_text: <path d="M3 4h14v12H3zM6 7.5h8M6 10h8M6 12.5h5" />,
  number: <path d="M8 4L6.5 16M13.5 4L12 16M4.5 8h12M3.5 12h12" />,
  section: <path d="M3 4h14M3 4v3M17 4v3M5 10h10M5 13h10M5 16h6" />,
  up: <path d="M10 16V4.5M5 9.5l5-5 5 5" />,
  down: <path d="M10 4v11.5M5 10.5l5 5 5-5" />,
  remove: <path d="M5 5l10 10M15 5L5 15" />,
  copy: <path d="M7 7h9v9H7zM13 7V4H4v9h3" />,
  grip: (
    <g fill="currentColor" stroke="none">
      {[5, 10, 15].flatMap((y) =>
        [7.5, 12.5].map((x) => <circle key={`${x} ${y}`} cx={x} cy={y} r="1.4" />),
      )}
    </g>
  ),
};

export function Icon({
  of,
  className = 'h-4 w-4',
}: {
  of: keyof typeof PATHS;
  className?: string;
}) {
  return (
    <svg
      viewBox="0 0 20 20"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      {PATHS[of]}
    </svg>
  );
}
