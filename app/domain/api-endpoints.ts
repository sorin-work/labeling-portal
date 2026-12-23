import type { ApiScope } from '@prisma/client';
import { z } from 'zod';

import * as body from './api-schemas';
import { DATASET_PARTS } from './dataset-versions';
import { DUPLICATE_CHOICES } from './duplicates';
import { EXPORT_FORMATS } from './export';

/**
 * Every call of the JSON API, once. The routes are made with these entries
 * (`apiRoute` in `lib/api.server.ts` takes the method, the scope and the
 * checks of the parameters and the body from here), and so is the OpenAPI
 * description. tests/integration/api-description.test.ts fails when a route
 * and its entry say different things, or when an answer is not what its entry
 * says.
 */

export type ApiMethod = 'GET' | 'POST' | 'PUT' | 'PATCH';

type Success =
  | { description: string; body: z.ZodType; etag?: boolean }
  /** a file, as one of these content types */
  | { description: string; files: readonly string[] };

export type Endpoint = {
  method: ApiMethod;
  /** as the OpenAPI description writes it: `{projectId}` */
  path: string;
  scope: ApiScope;
  summary: string;
  /** more about it, and who may do it */
  description: string;
  query?: z.ZodObject;
  /** a JSON body, or the file of an import */
  body?: z.ZodType | 'file';
  /** what a success answers with; 201 when it makes something, and 200 when it is a repeat */
  success: Success;
  creates?: boolean;
  /** the request must carry the ETag it goes out from */
  ifMatch?: boolean;
  /** takes an `Idempotency-Key`, which counts for the token or, for imports, the project */
  key?: 'token' | 'project';
  /** refusals beyond those every call like it has */
  refusals?: Partial<Record<400 | 409 | 410, string>>;
  errorBody?: z.ZodType;
};

const endpoints = <T extends Record<string, Endpoint>>(table: T): T => table;

const MANAGERS = 'For project managers and admins.';

export const ENDPOINTS = endpoints({
  listProjects: {
    method: 'GET',
    path: '/api/v1/projects',
    scope: 'READ',
    summary: 'List projects',
    description: 'The projects you can see, as on the projects page.',
    success: { description: 'The projects', body: body.projectList },
  },
  projectNumbers: {
    method: 'GET',
    path: '/api/v1/projects/numbers',
    scope: 'MANAGE',
    summary: 'Numbers of all projects',
    description: `The page over all projects in one call: progress, pace, forecast, agreement, gold accuracy, reviews that wait, cost and what needs attention. Archived projects are not in it. Recorded in the audit trail like the download of that page. ${MANAGERS}`,
    success: { description: 'The numbers', body: body.projectNumbers },
  },
  createProject: {
    method: 'POST',
    path: '/api/v1/projects',
    scope: 'MANAGE',
    summary: 'Make a project',
    description: `Makes a project as a draft. What you leave out is as on an empty “New project” form. ${MANAGERS}`,
    body: body.newProject,
    success: { description: 'The project', body: body.projectMade, etag: true },
    creates: true,
    key: 'token',
  },
  getProject: {
    method: 'GET',
    path: '/api/v1/projects/{projectId}',
    scope: 'READ',
    summary: 'Read a project',
    description: 'One project with its schema and the numbers of its overview.',
    success: { description: 'The project', body: body.projectWithProgress },
  },
  getSettings: {
    method: 'GET',
    path: '/api/v1/projects/{projectId}/settings',
    scope: 'MANAGE',
    summary: 'Read the settings of a project',
    description: `The settings with an ETag that stands for exactly these. ${MANAGERS}`,
    success: { description: 'The settings', body: body.settingsRead, etag: true },
  },
  changeSettings: {
    method: 'PATCH',
    path: '/api/v1/projects/{projectId}/settings',
    scope: 'MANAGE',
    summary: 'Change the settings of a project',
    description: `Changes what the body holds and leaves the rest. If-Match has to carry the ETag of the settings you read. When somebody changed them since, on the page or through the API, nothing is changed. ${MANAGERS}`,
    body: body.settingsPatch,
    ifMatch: true,
    key: 'token',
    success: {
      description: 'The settings as they are now',
      body: body.settingsChanged,
      etag: true,
    },
    refusals: {
      409: 'The new schema does not fit work that is stored. The message says what and how much.',
    },
  },
  setStatus: {
    method: 'PUT',
    path: '/api/v1/projects/{projectId}/status',
    scope: 'MANAGE',
    summary: 'Launch, pause or archive a project',
    description: `${MANAGERS}`,
    body: body.statusChange,
    key: 'token',
    success: { description: 'The status', body: body.statusChanged },
    refusals: { 409: 'A project with its status cannot go to that one.' },
  },
  listPeople: {
    method: 'GET',
    path: '/api/v1/projects/{projectId}/people',
    scope: 'MANAGE',
    summary: 'List people with their numbers',
    description: `Everybody who is on the project or worked on it, with their numbers from the quality page. Recorded in the audit trail like the download of that table. ${MANAGERS}`,
    success: { description: 'The people', body: body.peopleList },
  },
  listBatches: {
    method: 'GET',
    path: '/api/v1/projects/{projectId}/batches',
    scope: 'MANAGE',
    summary: 'List batches',
    description: `The batches of a project, the newest first, with where they stand. ${MANAGERS}`,
    success: { description: 'The batches', body: body.batchList },
  },
  importBatch: {
    method: 'POST',
    path: '/api/v1/projects/{projectId}/batches',
    scope: 'IMPORT',
    summary: 'Import a batch of tasks',
    description: `The body is the file itself, in any format the import page takes, with the same limits: 5 MB and 5,000 rows. The whole file is imported or nothing. ${MANAGERS}`,
    query: z.object({
      name: z.string().optional().describe('The name of the batch.'),
      filename: z.string().optional().describe('Helps tell the format, before Content-Type.'),
      qualification: z.string().optional().describe('1 imports qualification questions.'),
      team: z.array(z.string()).optional().describe('A team the batch is for, by its name.'),
      tag: z.array(z.string()).optional().describe('A tag of project members the batch is for.'),
      duplicates: z
        .enum(DUPLICATE_CHOICES, `Use ${DUPLICATE_CHOICES.join(', ')}`)
        .optional()
        .describe(
          'Rows that are in the project already or in the file more than once: import takes them in, as without this; skip leaves them out; stop imports nothing if there are any.',
        ),
    }),
    body: 'file',
    key: 'project',
    success: { description: 'The batch', body: body.batchImported },
    creates: true,
    refusals: {
      409: 'The schema of the project changed while the file was read, so send it again; or there are duplicates and `duplicates` is stop.',
    },
    errorBody: body.importErrorBody,
  },
  getBatch: {
    method: 'GET',
    path: '/api/v1/projects/{projectId}/batches/{batchId}',
    scope: 'READ',
    summary: 'Read how far a batch is',
    description: `Its tasks and how many of them are complete, for a script that waits for the last one. ${MANAGERS}`,
    success: { description: 'The batch', body: body.batchProgress },
  },
  changeBatch: {
    method: 'PATCH',
    path: '/api/v1/projects/{projectId}/batches/{batchId}',
    scope: 'MANAGE',
    summary: 'Pause, resume or prioritise a batch',
    description: `Counts from the next task anyone asks for. Tasks that are being worked on can be finished. ${MANAGERS}`,
    body: body.batchChange,
    key: 'token',
    success: { description: 'The batch', body: body.batchChanged },
  },
  listUnsuggested: {
    method: 'GET',
    path: '/api/v1/projects/{projectId}/batches/{batchId}/unsuggested',
    scope: 'MANAGE',
    summary: 'List tasks without a suggestion',
    description: `The tasks of a batch that have no suggested answer and that nobody was given yet, with their data, for a model of yours to answer. Gold tasks are among them and are not marked. ${MANAGERS}`,
    query: z.object({
      after: z.string().optional().describe('`next` of the answer before.'),
      limit: z.coerce
        .number()
        .int()
        .min(1)
        .max(body.MAX_UNSUGGESTED)
        .optional()
        .describe('How many at most; 100 when left out.'),
    }),
    success: { description: 'The tasks', body: body.unsuggested },
    refusals: { 409: 'The batch takes no suggestions through the API. The message says why.' },
  },
  handInSuggestions: {
    method: 'POST',
    path: '/api/v1/projects/{projectId}/batches/{batchId}/suggestions',
    scope: 'MANAGE',
    summary: 'Hand in suggested answers',
    description: `Suggested answers for tasks of a batch, as a _prediction column of an import has them. One that is not valid refuses them all. Tasks that somebody was given are skipped. ${MANAGERS}`,
    body: body.suggestions,
    key: 'token',
    success: { description: 'What was written', body: body.suggestionsTaken },
    refusals: {
      409: 'The batch takes no suggestions now: a language model has worked on it, or gold tasks would stand out. The message says what to do.',
    },
  },
  setGold: {
    method: 'POST',
    path: '/api/v1/projects/{projectId}/gold',
    scope: 'MANAGE',
    summary: 'Set gold answers',
    description: `Sets the expected answer of tasks. A regular task becomes a gold task by it, if nobody was ever given it. All of them are set or none. Scores that were given are left alone. ${MANAGERS}`,
    body: body.goldAnswers,
    key: 'token',
    success: { description: 'What became of each task', body: body.goldSet },
    refusals: { 409: 'A task cannot become gold. `errors` says which and why.' },
  },
  exportLabels: {
    method: 'GET',
    path: '/api/v1/projects/{projectId}/export',
    scope: 'READ',
    summary: 'Download the labels',
    description: `The same file as on the export page. Every download is recorded in the audit trail; HEAD gets the headers only and is not. ${MANAGERS}`,
    query: z.object({
      format: z
        .string()
        .optional()
        .describe(`${EXPORT_FORMATS.map((f) => f.name).join(', ')}; jsonl when left out.`),
      scope: z.string().optional().describe('all: unfinished tasks too. Else finished ones.'),
      batch: z.string().optional().describe('Only this batch, by its id.'),
      annotators: z.string().optional().describe('email: addresses in place of pseudonyms.'),
      versions: z.string().optional().describe('yes: under which instructions work was done.'),
    }),
    success: {
      description: 'The file',
      files: [...new Set(EXPORT_FORMATS.map((f) => f.contentType.split(';')[0]))],
    },
  },
  listVersions: {
    method: 'GET',
    path: '/api/v1/projects/{projectId}/versions',
    scope: 'READ',
    summary: 'List the versions of the dataset',
    description: `The versions of the dataset, the newest first, without deleted ones. ${MANAGERS}`,
    success: { description: 'The versions', body: body.versionList },
  },
  getVersion: {
    method: 'GET',
    path: '/api/v1/projects/{projectId}/versions/{number}',
    scope: 'READ',
    summary: 'Read a version of the dataset',
    description: `One version with the schema of that day, how many tasks each part has, and which tasks were deleted since. ${MANAGERS}`,
    success: { description: 'The version', body: body.versionRead },
    refusals: { 410: 'The version was deleted.' },
  },
  exportVersion: {
    method: 'GET',
    path: '/api/v1/projects/{projectId}/versions/{number}/export',
    scope: 'READ',
    summary: 'Download a version of the dataset',
    description: `The same file as on the page of the version, and the same bytes every time. X-Missing-Tasks says how many of its tasks were deleted since. Every download is recorded in the audit trail; HEAD gets the headers only and is not. ${MANAGERS}`,
    query: z.object({
      format: z
        .string()
        .optional()
        .describe(`${EXPORT_FORMATS.map((f) => f.name).join(', ')}; jsonl when left out.`),
      part: z
        .string()
        .optional()
        .describe(`${DATASET_PARTS.join(', ')}; all when left out.`),
      annotators: z.string().optional().describe('email: addresses in place of pseudonyms.'),
      versions: z.string().optional().describe('yes: under which instructions work was done.'),
      split: z.string().optional().describe('yes: the part of each task, in jsonl and csv.'),
    }),
    success: {
      description: 'The file',
      files: [...new Set(EXPORT_FORMATS.map((f) => f.contentType.split(';')[0]))],
    },
    refusals: { 409: 'The version is not ready yet.', 410: 'The version was deleted.' },
  },
  findTasks: {
    method: 'GET',
    path: '/api/v1/projects/{projectId}/tasks',
    scope: 'READ',
    summary: 'Look a task up',
    description:
      'The tasks with that external id (ids are unique within one file, so there can be more), or the one with that id. 404 when there is none. For project managers, admins and reviewers.',
    query: z.object({
      externalId: z.string().optional().describe('The id it was imported with.'),
      id: z.string().optional().describe('The id the portal gave it. One of the two is needed.'),
    }),
    success: { description: 'The tasks', body: body.taskList },
  },
});

/** The methods a path takes, for `Allow`. */
export function methodsAt(path: string): string[] {
  const all: Endpoint[] = Object.values(ENDPOINTS);
  const methods = all.filter((e) => e.path === path).map((e) => e.method as string);
  return methods.includes('GET') ? ['GET', 'HEAD', ...methods.filter((m) => m !== 'GET')] : methods;
}
