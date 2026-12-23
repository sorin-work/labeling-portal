import { readFile } from 'node:fs/promises';

import type { Page } from '@playwright/test';

import { KIND_LABELS, type SchemaKind } from '~/domain/task-schema';

import { expect, open, path } from './fixtures';

/**
 * What a manager does before and after the labeling, through the pages. Each
 * test makes a project of its own, so tests that run at the same time never
 * meet in a queue.
 */

let made = 0;

/** A name nobody else has in this run, in any worker. */
export function projectName(what: string): string {
  made += 1;
  return `${what} ${process.env.TEST_WORKER_INDEX}-${made}`;
}

/** A new project of a kind, as it is before anything was changed on the page. */
export async function startProject(page: Page, name: string, kind: SchemaKind) {
  await open(page, '/projects/new');
  await page.getByLabel('Name', { exact: true }).fill(name);
  const kinds = page.getByRole('group', { name: 'Kind of task' });
  const button = kinds.getByRole('button', { name: KIND_LABELS[kind], exact: true });
  await button.click();
  await expect(button).toHaveAttribute('aria-pressed', 'true');
}

/** Creates the project that was filled in and returns the start of its addresses. */
export async function createProject(page: Page, name: string): Promise<string> {
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
  return path(page.url());
}

/** Imports the rows as a JSON Lines file, adds the people and opens the project for work. */
export async function launch(
  page: Page,
  project: string,
  rows: Array<Record<string, unknown>>,
  people: Array<{ name: string }>,
  { qualification = false } = {},
) {
  await open(page, `${project}/batches/new`);
  await page.getByLabel('File', { exact: true }).setInputFiles({
    name: 'tasks.jsonl',
    mimeType: 'application/x-ndjson',
    buffer: Buffer.from(rows.map((row) => JSON.stringify(row)).join('\n')),
  });
  if (qualification) await page.getByRole('checkbox', { name: /qualification test/ }).check();
  await page.getByRole('button', { name: 'Import' }).click();
  const imported = `Imported ${rows.length} ${rows.length === 1 ? 'task' : 'tasks'}.`;
  await expect(page.getByText(imported)).toBeVisible();

  await open(page, `${project}/members`);
  for (const { name } of people) {
    const who = page.getByLabel('Person to add');
    const option = await who.getByRole('option', { name }).getAttribute('value');
    await who.selectOption(option);
    await page.getByRole('button', { name: 'Add to project' }).click();
    await expect(page.getByRole('listitem').filter({ hasText: name })).toBeVisible();
  }

  await open(page, `${project}/settings`);
  await page.getByRole('button', { name: 'Launch project' }).click();
  await expect(page.getByText('Annotators can claim tasks from this project.')).toBeVisible();
}

export async function startLabeling(page: Page, project: string) {
  await open(page, project);
  await page.getByRole('button', { name: 'Start labeling' }).click();
  await expect(page.getByRole('button', { name: 'Submit and next' })).toBeVisible();
}

export async function startReviewing(page: Page, project: string) {
  await open(page, `${project}/review`);
  await page.getByRole('button', { name: 'Start reviewing' }).click();
  await expect(page.getByRole('heading', { name: /^Answer by / })).toBeVisible();
}

export type ExportedTask = {
  external_id: string;
  status: string;
  data: Record<string, unknown>;
  consensus: unknown;
  annotations: Array<{ answer: unknown; review_status: string; qa_score: number | null }>;
};

/** Downloads the finished tasks as JSON Lines and reads the file. */
export async function exportTasks(page: Page, project: string): Promise<ExportedTask[]> {
  await open(page, `${project}/export`);
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Download' }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/\.jsonl$/);
  const text = await readFile(await download.path(), 'utf8');
  return text
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as ExportedTask);
}
