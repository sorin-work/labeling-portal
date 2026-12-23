/**
 * Every kind of background job in words, and whose it is. The handlers are in
 * `JOB_HANDLERS` (models/jobs.server.ts); a test holds the two against each
 * other. The metrics have one series per kind of this table.
 */

/** The field of a job's payload that leads to its organisation, or whose job it is without one. */
export type JobOwner =
  | 'orgId'
  | 'projectId'
  | 'batchId'
  | 'versionId'
  | 'automationId'
  | 'resultId'
  | 'messageId'
  | 'automationRunId'
  | 'suggestionRunId'
  | 'modelRunId'
  | 'exportScheduleId'
  | 'exportRunId'
  /** a daily job for every organisation together */
  | 'server'
  /** a mail to an address somebody typed; nobody is told about it */
  | 'nobody';

export type JobKind = {
  /** what did not happen when such a job failed for good */
  label: string;
  owner: JobOwner;
};

export const JOB_KINDS = {
  prelabel: { label: 'The suggestion rule over a batch', owner: 'batchId' },
  'llm-check': { label: 'A language model check of a submission', owner: 'resultId' },
  'llm-suggest': { label: 'Suggestions of a language model', owner: 'suggestionRunId' },
  forecast: { label: 'The daily forecast', owner: 'server' },
  automation: { label: 'An automation', owner: 'automationRunId' },
  'automation-day': { label: 'Planning the automations of the day', owner: 'server' },
  'automation-time': { label: 'An automation with a time of day', owner: 'automationId' },
  webhook: { label: 'A webhook', owner: 'messageId' },
  'webhook-cleanup': { label: 'Removing old webhook messages', owner: 'server' },
  'mail-invite': { label: 'An invitation by mail', owner: 'orgId' },
  'mail-reset': { label: 'A mail for a forgotten password', owner: 'nobody' },
  'mail-notices': { label: 'Notifications by mail', owner: 'orgId' },
  'mail-org-day': { label: 'The daily mail', owner: 'orgId' },
  'mail-day': { label: 'Planning the daily mails', owner: 'server' },
  'dataset-version': { label: 'Making a version of the dataset', owner: 'versionId' },
  'dataset-sweep': { label: 'Clearing up after removed versions', owner: 'projectId' },
  'task-hashes': { label: 'Preparing the search for duplicates', owner: 'projectId' },
  'work-signs-day': { label: 'Planning the search for careless work', owner: 'server' },
  'work-signs': { label: 'The search for careless work', owner: 'projectId' },
  'model-run': { label: 'Comparing the answers of a model', owner: 'modelRunId' },
  'files-unused': { label: 'Removing pictures nobody uses', owner: 'projectId' },
  'files-cleanup': { label: 'The daily clean-up of pictures', owner: 'server' },
  'export-time': { label: 'Planning a scheduled export', owner: 'exportScheduleId' },
  'export-run': { label: 'A scheduled export', owner: 'exportRunId' },
  'export-day': { label: 'The daily clean-up of scheduled exports', owner: 'server' },
  'demo-tend': { label: 'Making and removing demos', owner: 'server' },
  'demo-day': { label: 'The daily clean-up of demos', owner: 'server' },
} as const satisfies Record<string, JobKind>;

export type JobKindName = keyof typeof JOB_KINDS;

export const JOB_KIND_NAMES = Object.keys(JOB_KINDS) as JobKindName[];

export function isJobKind(kind: string): kind is JobKindName {
  return Object.hasOwn(JOB_KINDS, kind);
}

/** A kind as a label of the metrics; a row of a newer version is `other`. */
export const jobKindLabel = (kind: string): string => (isJobKind(kind) ? kind : 'other');
