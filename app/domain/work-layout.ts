import { KIND_TO_ENUM } from './task-schema';

/**
 * How the labeling page looks: its layout, the size of its text and how close
 * together things are. A project has a default layout, a person can choose
 * their own per labeling kind, and a project can lock its layout. Size and
 * spacing are always the person's: a project cannot take larger text away.
 *
 * The page is one tree in every layout and `app.css` arranges it, so nothing
 * here says where a part goes.
 */

export const WORK_LAYOUTS = ['STANDARD', 'FOCUS', 'SPLIT', 'WIDE'] as const;
export type WorkLayout = (typeof WORK_LAYOUTS)[number];

export const TEXT_SIZES = ['NORMAL', 'LARGE', 'LARGEST'] as const;
export type TextSize = (typeof TEXT_SIZES)[number];

export const DENSITIES = ['COMPACT', 'COMFORTABLE', 'SPACIOUS'] as const;
export type Density = (typeof DENSITIES)[number];

export const LAYOUT_NAMES: Record<WorkLayout, string> = {
  STANDARD: 'Standard',
  FOCUS: 'Focus',
  SPLIT: 'Split',
  WIDE: 'Wide',
};
export const TEXT_SIZE_NAMES: Record<TextSize, string> = {
  NORMAL: 'Normal',
  LARGE: 'Large',
  LARGEST: 'Largest',
};
export const DENSITY_NAMES: Record<Density, string> = {
  COMPACT: 'Compact',
  COMFORTABLE: 'Comfortable',
  SPACIOUS: 'Spacious',
};

/** What a person chose for one labeling kind. No layout follows the project. */
export type LayoutChoice = { layout: WorkLayout | null; textSize: TextSize; density: Density };

export const NO_CHOICE: LayoutChoice = {
  layout: null,
  textSize: 'NORMAL',
  density: 'COMFORTABLE',
};

/** What the loader of a labeling page sends: the project's layout and the person's choice. */
export type WorkViewData = {
  project: { layout: WorkLayout; locked: boolean };
  choice: LayoutChoice;
};

export function isWorkLayout(value: unknown): value is WorkLayout {
  return (WORK_LAYOUTS as readonly unknown[]).includes(value);
}

/**
 * Which layout wins: the project's when it is locked, else the person's own
 * for this kind, else the project's default, else standard. A value this
 * version does not know counts as not set.
 */
export function chooseLayout(from: {
  projectLayout: string | null;
  locked: boolean;
  personal: string | null;
}): WorkLayout {
  const project = isWorkLayout(from.projectLayout) ? from.projectLayout : 'STANDARD';
  if (from.locked) return project;
  return isWorkLayout(from.personal) ? from.personal : project;
}

/**
 * What "source left, answer right" means for each kind. Where the source is
 * the thing that is marked, it stays the place to work in, and the right side
 * is what came of it. A kind that is not listed has no two sides.
 */
const SPLIT_MEANS: Partial<Record<string, string>> = {
  text_classification: 'The text on the left, the labels on the right.',
  image_classification: 'The picture on the left, the labels on the right.',
  pairwise: 'The prompt and both responses on the left, the scores and the rationale on the right.',
  ner: 'You mark the text itself, so it stays on the left. What you marked is listed on the right.',
  conversation:
    'The conversation on the left, the ratings of the turn you are at on the right, so both stay in sight.',
  ranking:
    'The prompt and the responses on the left, the scores and the rationale on the right. The order stays in sight above both.',
  bbox: 'You draw on the picture itself, so it stays on the left. Your boxes are listed on the right.',
};

export function canSplit(kind: string): boolean {
  return Object.hasOwn(SPLIT_MEANS, kind);
}

/** One sentence per layout for the people who choose it. */
export function describeLayout(layout: WorkLayout, kind: string): string {
  switch (layout) {
    case 'STANDARD':
      return 'The task, with the instructions beside it.';
    case 'FOCUS':
      return 'Only the task. A button and a key show the instructions.';
    case 'SPLIT':
      return (
        SPLIT_MEANS[kind] ??
        'These tasks have no source apart from the questions, so this looks like the standard layout.'
      );
    case 'WIDE':
      return 'The whole width for the task, with the instructions under it.';
  }
}

/** The layout the page is drawn in: a kind without two sides is not split. */
export function shownLayout(layout: WorkLayout, kind: string): WorkLayout {
  return layout === 'SPLIT' && !canSplit(kind) ? 'STANDARD' : layout;
}

type Read<T> = { ok: true; value: T } | { ok: false; error: string };

/** The project's default layout in the settings form. A form without it means standard. */
export function parseProjectLayout(raw: unknown): Read<WorkLayout> {
  const text = String(raw ?? '').trim();
  if (text === '') return { ok: true, value: 'STANDARD' };
  if (isWorkLayout(text)) return { ok: true, value: text };
  return { ok: false, error: 'Pick one of the layouts' };
}

type KindEnum = (typeof KIND_TO_ENUM)[keyof typeof KIND_TO_ENUM];

/** Reads a saved choice: the labeling kind it is for, and all three parts of it. */
export function parseLayoutChoice(form: FormData): Read<{ kind: KindEnum; choice: LayoutChoice }> {
  const kind = String(form.get('kind') ?? '');
  const layout = String(form.get('layout') ?? '');
  const textSize = TEXT_SIZES.find((size) => size === form.get('textSize'));
  const density = DENSITIES.find((step) => step === form.get('density'));
  if (!Object.hasOwn(KIND_TO_ENUM, kind)) return { ok: false, error: 'unknown_kind' };
  if (layout !== '' && !isWorkLayout(layout)) return { ok: false, error: 'unknown_layout' };
  if (!textSize) return { ok: false, error: 'unknown_text_size' };
  if (!density) return { ok: false, error: 'unknown_density' };
  return {
    ok: true,
    value: {
      kind: KIND_TO_ENUM[kind as keyof typeof KIND_TO_ENUM],
      choice: { layout: layout === '' ? null : layout, textSize, density },
    },
  };
}
