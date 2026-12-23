import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { EMPTY_PROJECT, ProjectForm } from '~/components/project-form';
import { outlineOf } from '~/domain/label-tree-text';
import { NO_USAGE, type SchemaUsage } from '~/domain/schema-diff';
import { SCHEMA_TEMPLATES, type TaskSchema } from '~/domain/task-schema';

import { TREE, treeSchema } from '../unit/label-tree-fixture';

import { expectAccessible } from './axe';
import { renderPage } from './render';

async function open(
  start: TaskSchema,
  usage: Partial<SchemaUsage> = {},
  posted: (schema: unknown) => void = () => {},
) {
  renderPage({
    path: '/settings',
    url: '/settings',
    Component: () => (
      <>
        <h1>Settings</h1>
        <ProjectForm
          defaults={{ ...EMPTY_PROJECT, name: 'Shop', schema: JSON.stringify(start) }}
          usage={{ ...NO_USAGE, ...usage }}
          submitLabel="Save"
          allowTemplates={false}
        />
      </>
    ),
    loaderData: null,
    action: async ({ request }) => {
      posted(JSON.parse(String((await request.formData()).get('schema'))));
      return null;
    },
  });
  await screen.findByRole('heading', { name: 'Task page' });
  return userEvent.setup();
}

const schema = () =>
  JSON.parse(document.querySelector<HTMLInputElement>('input[name="schema"]')!.value);
const lines = () =>
  screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Labels, one on each line' });
const understood = () => screen.getByRole('region', { name: 'What was understood' });
const write = (box: HTMLElement, value: string) => fireEvent.change(box, { target: { value } });

describe('labels in a tree in the task builder', () => {
  it('makes a tree of a list with indented lines', async () => {
    const user = await open({ ...SCHEMA_TEMPLATES.text_classification, labels: ['Good', 'Bad'] });
    expect(schema().labels).toEqual(['Good', 'Bad']);
    await user.click(screen.getByRole('radio', { name: /^A tree/ }));
    // the names stay what stored answers hold
    expect(schema().labels).toEqual([
      { id: 'Good', name: 'Good' },
      { id: 'Bad', name: 'Bad' },
    ]);
    expect(lines().value).toBe('Good [Good]\nBad [Bad]');

    write(lines(), 'Good [Good]\n  Very good\nBad [Bad]');
    expect(understood().textContent).toContain('3 labels on 2 levels, 2 to pick from');
    // nothing is taken over while somebody writes
    expect(schema().labels[0]).not.toHaveProperty('children');
    fireEvent.blur(lines());
    expect(schema().labels[0].children).toEqual([{ id: 'very_good', name: 'Very good' }]);
    expect(lines().value).toBe('Good [Good]\n  Very good [very_good]\nBad [Bad]');
  });

  it('makes a list of what could be picked, and undo brings the tree back', async () => {
    const user = await open(treeSchema({ labels: TREE.slice(1) }));
    await expectAccessible();
    await user.click(screen.getByRole('radio', { name: /^A list/ }));
    expect(schema().labels).toEqual(['Totes', 'Other', 'Nothing of these']);
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(lines().value).toBe(outlineOf(TREE.slice(1)));
  });

  it('says what it does not understand and keeps the tree there was', async () => {
    const posted = vi.fn();
    const user = await open(treeSchema(), {}, posted);
    write(lines(), 'Shoes\n    Boots\n  Sandals');
    fireEvent.blur(lines());
    expect(understood().textContent).toContain(
      'Line 3: it does not line up with any label above it.',
    );
    expect(schema().labels).toEqual(TREE);
    // the form is not saved without what is written there
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(lines().validity.valid).toBe(false);
    expect(posted).not.toHaveBeenCalled();
    await user.click(lines());
    await user.keyboard('{Escape}');
    expect(lines().value).toBe(outlineOf(TREE));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(posted).toHaveBeenCalledWith(treeSchema()));
    expect(understood().textContent).not.toContain('Not used yet');
  });

  it('shows a CSV as it was understood, and uses it at the press of a button', async () => {
    const user = await open(treeSchema(), {
      answers: { submission: 4 },
      names: new Map([['chelsea', { submission: 4 }]]),
    });
    await user.click(screen.getByRole('radio', { name: 'CSV' }));
    const use = screen.getByRole<HTMLButtonElement>('button', { name: 'Use these labels instead' });
    expect(use.disabled).toBe(true);

    write(
      screen.getByRole('textbox', { name: 'CSV with a header line' }),
      'a,b\nBags,Totes\nBags,New',
    );
    await waitFor(() => expect(understood().textContent).toContain('3 labels on 2 levels'));
    const text = understood().textContent;
    expect(text).toContain('Read from the columns a, b.');
    expect(text).toContain('Stored answers use 1 of them.');
    expect(
      within(understood()).getByText('new', { selector: 'span' }).closest('li')!.textContent,
    ).toContain('New');
    expect(schema().labels).toEqual(TREE);
    await expectAccessible();

    await user.click(use);
    expect(schema().labels).toEqual([
      {
        id: 'bags',
        name: 'Bags',
        children: [
          { id: 'totes', name: 'Totes' },
          { id: 'new', name: 'New' },
        ],
      },
    ]);
    // back at the lines, and the form says what the change does to stored answers
    expect(lines().value).toBe('Bags [bags]\n  Totes [totes]\n  New [new]');
    expect(document.body.textContent).toMatch(/cannot be removed while 4 stored answers use it/);
  });

  it('reads a CSV from a file', async () => {
    const user = await open(treeSchema());
    await user.click(screen.getByRole('radio', { name: 'CSV' }));
    const file = new File(['id,path\nb1,Shoes > Boots\nb2,Hats'], 'labels.csv', {
      type: 'text/csv',
    });
    await user.upload(screen.getByLabelText('Or open a file'), file);
    await waitFor(() => expect(understood().textContent).toContain('3 labels on 2 levels'));
    await user.click(screen.getByRole('button', { name: 'Use these labels instead' }));
    expect(lines().value).toBe('Shoes [shoes]\n  Boots [b1]\nHats [b2]');
  });

  it('lets an answer stop at a branch, and leaves no trace when that is taken back', async () => {
    const user = await open(treeSchema());
    const box = screen.getByRole('checkbox', { name: /stop at a branch/ });
    await user.click(box);
    expect(schema().stopAtBranch).toBe(true);
    await user.click(box);
    expect(schema()).toEqual(treeSchema());
  });

  it('does not make a list of a tree that has more labels than a list can', async () => {
    const labels = Array.from({ length: 31 }, (_, i) => ({ id: `n${i}`, name: `New ${i}` }));
    await open(treeSchema({ labels }));
    expect(screen.getByRole<HTMLInputElement>('radio', { name: /^A list/ }).disabled).toBe(true);
  });
});
