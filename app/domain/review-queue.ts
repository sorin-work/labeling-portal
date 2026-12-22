import type { ReviewSample } from '@prisma/client';

/**
 * The filters of the review queue: whose work, from which batch, and why it
 * went to review. They live in the address of the queue and of the review
 * page, so they stay on from one submission to the next.
 */
export type ReviewFilter = {
  annotator?: string;
  batch?: string;
  sample?: SampleFilter;
  /** the key of a review stage, in a project that has them */
  stage?: string;
};

/** Why a submission waits. `ALL` is work of a project that reviews everything. */
export const SAMPLE_FILTERS = {
  NEW_ANNOTATOR: 'New annotator',
  FLAGGED: 'Annotator flagged for gold accuracy',
  DRAWN: 'Picked by the sample',
  PERSON: 'All of their work is reviewed',
  ALL: 'Everything is reviewed',
} as const;

export type SampleFilter = keyof typeof SAMPLE_FILTERS;

export function sampleFilterOf(sample: ReviewSample | null): SampleFilter {
  // work that was not drawn does not wait for review
  return sample === null || sample === 'NOT_DRAWN' ? 'ALL' : sample;
}

/** The filters in an address. What is not a filter is left out. */
export function readReviewFilter(params: URLSearchParams): ReviewFilter {
  const filter: ReviewFilter = {};
  const annotator = params.get('annotator');
  const batch = params.get('batch');
  const sample = params.get('sample');
  const stage = params.get('stage');
  if (annotator) filter.annotator = annotator;
  if (batch) filter.batch = batch;
  if (sample && Object.hasOwn(SAMPLE_FILTERS, sample)) filter.sample = sample as SampleFilter;
  if (stage) filter.stage = stage;
  return filter;
}

export function isFiltered(filter: ReviewFilter): boolean {
  return Boolean(filter.annotator || filter.batch || filter.sample || filter.stage);
}

/** An address with the filters that are on, and `more`. */
export function withFilter(
  path: string,
  filter: ReviewFilter,
  more: Record<string, string> = {},
): string {
  const params = new URLSearchParams({ ...more, ...filter });
  return params.size > 0 ? `${path}?${params}` : path;
}
