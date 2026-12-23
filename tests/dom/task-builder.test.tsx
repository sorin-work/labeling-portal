import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { EMPTY_PROJECT, ProjectForm } from '~/components/project-form';
import { formSchema } from '~/domain/form-schema';
import { attributeUse, NO_USAGE, type SchemaUsage } from '~/domain/schema-diff';
import { parseTaskSchema, type TaskSchema } from '~/domain/task-schema';

import { expectAccessible } from './axe';
import { KIND_NAMES, KINDS } from './fixtures';
import { renderPage } from './render';

/** The project form on a page, with an action that keeps what was posted. */
async function open(props: Partial<Parameters<typeof ProjectForm>[0]> = {}) {
  const posted = vi.fn();
  function Page({ actionData }: { actionData?: { errors: Record<string, string> } }) {
    return (
      <>
        <h1>New project</h1>
        <ProjectForm
          defaults={EMPTY_PROJECT}
          submitLabel="Create project"
          allowTemplates
          errors={actionData?.errors}
          {...props}
        />
      </>
    );
  }
  renderPage({
    path: '/projects/new',
    url: '/projects/new',
    Component: Page,
    loaderData: null,
    action: async ({ request }) => {
      const form = Object.fromEntries(await request.formData());
      posted(form);
      const checked = parseTaskSchema(String(form.schema));
      return { errors: checked.ok ? {} : { schema: `Refused: ${checked.errors[0]}` } };
    },
  });
  await screen.findByRole('heading', { name: 'Task page' });
  return { user: userEvent.setup(), posted };
}

const existing = (schema: TaskSchema, usage: Partial<SchemaUsage> = {}) => ({
  defaults: { ...EMPTY_PROJECT, name: 'Reviews', schema: JSON.stringify(schema, null, 2) },
  usage: { ...NO_USAGE, ...usage },
  allowTemplates: false,
});

/** The schema the form would post. */
const schema = () =>
  JSON.parse(document.querySelector<HTMLInputElement>('input[name="schema"]')!.value);
const said = () => screen.getAllByRole('status')[0].textContent;
const focused = () => document.activeElement as HTMLElement;
const card = (name: RegExp) =>
  within(screen.getByRole('list', { name: 'The page' }))
    .getAllByRole('button')
    .find((b) => b.dataset.part === 'card' && name.test(b.textContent ?? ''))!;
const properties = () => within(screen.getByRole('region', { name: /^Properties/ }));
const preview = () => within(screen.getByRole('region', { name: 'Preview' }));
const palette = (name: string) =>
  within(screen.getByRole('toolbar', { name: 'Add a component' })).getByRole('button', { name });

describe('a form built with the keyboard alone', () => {
  it('goes from an empty page to a saved project', async () => {
    const { user, posted } = await open();
    const tabTo = async (found: () => boolean) => {
      for (let i = 0; i < 60 && !found(); i += 1) await user.tab();
      expect(found()).toBe(true);
    };
    const onText = (text: string) => () => focused().textContent === text;

    await user.click(screen.getByLabelText('Name'));
    await user.keyboard('Answer checks');
    await tabTo(onText('Custom form'));
    await user.keyboard('{Enter}');
    expect(schema()).toEqual({ kind: 'form', components: [] });
    screen.getByText('The page is empty');
    await expectAccessible();

    // the palette is one tab stop; the arrows walk it and it keeps the focus
    await tabTo(onText('Task data'));
    await user.keyboard('{Enter}');
    expect(said()).toBe('Added Task data at place 1 of 1.');
    await user.keyboard('{End}{Enter}'); // number
    await user.keyboard('{ArrowLeft}{Enter}'); // long text
    await user.keyboard('{Home}{ArrowRight}{ArrowRight}{ArrowRight}{ArrowRight}{Enter}');
    expect(said()).toBe('Added Single choice at place 4 of 4.');

    // on to the picked card, up two places
    await user.tab();
    expect(focused()).toBe(card(/Single choice/));
    await user.keyboard('{Shift>}{ArrowUp}{ArrowUp}{/Shift}');
    expect(said()).toBe('Moved “Single choice” to place 2 of 4.');
    expect(focused()).toBe(card(/Single choice/));

    // Enter goes to its properties
    await user.keyboard('{Enter}');
    await waitFor(() => expect(focused()).toBe(properties().getByLabelText('Question')));
    await user.clear(focused());
    await user.keyboard('Is it right?');
    await user.click(properties().getByLabelText('Choice 1'));
    await user.clear(focused());
    await user.keyboard('Yes{Enter}In part');
    expect(focused()).toBe(properties().getByLabelText('Choice 2'));
    expect(schema().components[1]).toMatchObject({
      id: 'is_it_right',
      choices: [
        { value: 'yes', label: 'Yes' },
        { value: 'in_part', label: 'In part' },
        { value: 'option_2', label: 'Option 2' },
      ],
    });

    // a button for every move too: the focus stays on it while the choice moves
    await user.tab(); // stored value
    await user.tab(); // up
    await user.keyboard('{Enter}');
    expect(said()).toBe('Moved “In part” to place 1 of 3.');
    expect(focused().getAttribute('aria-label')).toBe('Move In part up');

    // the arrows walk the page and pick
    act(() => card(/Is it right/).focus());
    await user.keyboard('{ArrowDown}');
    expect(focused()).toBe(card(/Number/));
    await user.keyboard('{End}');
    expect(focused()).toBe(card(/Long text/));
    await user.keyboard('{Delete}');
    expect(said()).toBe('Removed “Long text”, 3 components left.');
    expect(focused()).toBe(card(/Number/));
    await user.keyboard('{Control>}z{/Control}');
    expect(said()).toBe('Undone: Removed “Long text”, 3 components left.');
    expect(schema().components).toHaveLength(4);
    await user.keyboard('{Control>}{Shift>}z{/Shift}{/Control}');
    expect(schema().components).toHaveLength(3);
    await user.keyboard('d');
    expect(said()).toMatch(/^Duplicated “Number”/);
    expect(focused().textContent).toMatch(/Number/);
    await expectAccessible();

    await tabTo(onText('Create project'));
    await user.keyboard('{Enter}');
    await waitFor(() => expect(posted).toHaveBeenCalledOnce());
    const form = posted.mock.calls[0][0];
    expect(form).toMatchObject({ name: 'Answer checks', overlap: '1' });
    expect(formSchema.safeParse(JSON.parse(form.schema)).success).toBe(true);
  });
});

describe('the builder and the JSON', () => {
  it('edit one text', async () => {
    const { user } = await open();
    await user.click(screen.getByLabelText('Label 1'));
    await user.keyboard('ly');
    await user.click(screen.getByRole('tab', { name: 'JSON' }));
    const json = screen.getByLabelText<HTMLTextAreaElement>('Task schema (JSON)');
    expect(json.value).toContain('"positively"');
    fireEvent.change(json, { target: { value: json.value.replace('positively', 'good') } });
    await expectAccessible();
    // the tabs are one stop and the arrows switch
    act(() => screen.getByRole('tab', { name: 'JSON' }).focus());
    await user.keyboard('{ArrowLeft}');
    expect(screen.getByRole('tab', { name: 'Builder' })).toBe(focused());
    expect(screen.getByLabelText<HTMLInputElement>('Label 1').value).toBe('good');
    // one history over both
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(screen.getByLabelText<HTMLInputElement>('Label 1').value).toBe('positively');
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(screen.getByLabelText<HTMLInputElement>('Label 1').value).toBe('positive');
  });

  it('keep the builder shut and the text as it is while the JSON cannot be read', async () => {
    const { user } = await open();
    await user.click(screen.getByRole('tab', { name: 'JSON' }));
    fireEvent.change(screen.getByLabelText('Task schema (JSON)'), {
      target: { value: '{"kind": "form", ' },
    });
    await user.click(screen.getByRole('tab', { name: 'Builder' }));
    screen.getByText('The builder cannot show this schema.');
    expect(screen.getAllByText(/^This is not valid JSON/)).not.toHaveLength(0);
    expect(document.querySelector<HTMLInputElement>('input[name="schema"]')!.value).toBe(
      '{"kind": "form", ',
    );
    await expectAccessible();
  });
});

describe('a post that comes back with errors', () => {
  it('leaves the work as it was, and the error goes with the next edit', async () => {
    const { user, posted } = await open();
    await user.type(screen.getByLabelText('Name'), 'Ratings');
    await user.click(screen.getByRole('button', { name: 'Custom form' }));
    await user.click(palette('Rating'));
    await user.clear(properties().getByLabelText('Question'));
    screen.getByText('Still to do before it can be saved:');
    await user.click(screen.getByRole('button', { name: 'Create project' }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Refused: components.0.label: Inputs need a label',
    );
    expect(posted).toHaveBeenCalledOnce();
    expect(schema().components[0]).toMatchObject({ type: 'rating', label: '' });
    await user.type(properties().getByLabelText('Question'), 'Quality');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(schema().components[0]).toMatchObject({ id: 'quality', label: 'Quality' });
  });
});

describe('the preview', () => {
  it('can be tried out and stores and posts nothing', async () => {
    const { user, posted } = await open();
    await user.type(screen.getByLabelText('Name'), 'Reviews');
    await user.click(screen.getByRole('button', { name: 'Custom form' }));
    await user.click(palette('Yes or no'));
    await user.click(palette('Short text'));
    // a key pressed on the canvas is not an answer in the preview
    await user.click(card(/Yes or no/));
    await user.keyboard('1');
    expect(preview().getByRole<HTMLInputElement>('radio', { name: /^Yes/ }).checked).toBe(false);

    await user.click(preview().getByRole('radio', { name: /^Yes/ }));
    await user.click(preview().getByRole('button', { name: 'Check this answer' }));
    preview().getByText('Not ready to hand in: Still to answer: “Short text”.');
    // Enter in one of its boxes is not Enter in the project form
    await user.type(preview().getByRole('textbox', { name: /Short text/ }), 'fine{Enter}');
    expect(posted).not.toHaveBeenCalled();
    await user.click(preview().getByRole('button', { name: 'Check this answer' }));
    preview().getByText('This answer could be handed in.');

    // what was tried stays while the page changes around it
    await user.click(palette('Heading'));
    expect(preview().getByRole<HTMLInputElement>('radio', { name: /^Yes/ }).checked).toBe(true);

    await user.click(screen.getByRole('button', { name: 'Create project' }));
    await waitFor(() => expect(posted).toHaveBeenCalledOnce());
    expect(JSON.stringify(posted.mock.calls[0][0])).not.toContain('fine');
    // none of the builder's controls belongs to a form, so none is ever posted
    const controls = screen
      .getByRole('group', { name: 'Task page' })
      .querySelectorAll<HTMLInputElement>('input, select, textarea, button');
    expect(controls.length).toBeGreaterThan(20);
    for (const control of controls) expect(control.form).toBeNull();
  });

  it('keeps no choice for the real work page', async () => {
    const { user } = await open(existing(KINDS.ner.schema));
    await user.click(preview().getByRole('button', { name: /PLACE/ }));
    expect(window.sessionStorage.length).toBe(0);
  });

  it('shows a task of the project, and says what it does not have', async () => {
    const { user } = await open({
      ...existing(KINDS.text_classification.schema),
      tasks: [{ id: 't1', name: 'row-7', data: { text: 'From an import.', source: 'web' } }],
    });
    await user.selectOptions(preview().getByLabelText('Shown with'), 't1');
    preview().getByText('From an import.');
    await user.clear(screen.getByLabelText('Column with the text'));
    await user.type(screen.getByLabelText('Column with the text'), 'body');
    await preview().findByText(/^This task has no body\./);
  });
});

describe('the kinds with a fixed page', () => {
  for (const kind of KIND_NAMES) {
    it(`${kind} has no axe violations`, async () => {
      await open(existing(KINDS[kind].schema));
      await expectAccessible();
      expect(schema()).toEqual(KINDS[kind].schema);
    });
  }

  it('takes a pasted column of labels', async () => {
    const { user } = await open();
    await user.click(screen.getByLabelText('Label 3'));
    await user.paste('mixed\npositive\nunclear');
    expect(schema().labels).toEqual(['positive', 'neutral', 'negative', 'mixed', 'unclear']);
    expect(said()).toBe('Added 2 of 3 pasted lines. The others are in the list already.');
    expect(focused()).toBe(screen.getByLabelText('Label 5'));
  });

  it('brings back what was there when another kind was picked by mistake', async () => {
    const { user } = await open();
    await user.type(screen.getByLabelText('Label 1'), 's');
    await user.click(screen.getByRole('button', { name: 'Bounding boxes' }));
    expect(schema().kind).toBe('bbox');
    await user.click(screen.getAllByRole('button', { name: 'Undo' })[0]);
    expect(schema().labels[0]).toBe('positives');
  });
});

describe('questions about boxes and entities', () => {
  const questions = (label: string) =>
    screen.getByText(
      (_, element) =>
        element?.tagName === 'SUMMARY' &&
        (element.textContent ?? '').startsWith(`Questions about each ${label} (`),
    );

  it('are added under a label and tried out in the preview', async () => {
    const { user } = await open(
      existing({ kind: 'ner', textField: 'text', entities: [{ name: 'PERSON' }, { name: 'ORG' }] }),
    );
    expect(schema().entities).toEqual([{ name: 'PERSON' }, { name: 'ORG' }]);
    await user.click(questions('PERSON'));
    await user.click(screen.getAllByRole('button', { name: '+ Add a question' })[0]);
    expect(focused()).toBe(screen.getByLabelText('Question 1 about PERSON'));
    await user.keyboard('Role');
    await user.selectOptions(screen.getByLabelText('Answer to Role'), 'One of several');
    await user.type(screen.getByLabelText('Choices of Role'), 'author{Enter}subject{Enter}');
    await user.tab();
    await user.click(screen.getByLabelText('Has to be answered'));
    expect(schema().entities).toEqual([
      {
        name: 'PERSON',
        attributes: [
          {
            key: 'role',
            label: 'Role',
            type: 'single_choice',
            choices: ['author', 'subject'],
            required: true,
          },
        ],
      },
      { name: 'ORG' },
    ]);
    await expectAccessible();
    // and gone without a trace
    await user.click(screen.getByRole('button', { name: 'Remove Role' }));
    expect(schema().entities[0]).toEqual({ name: 'PERSON' });
  });

  it('follow a box label that is renamed, and say what is wrong with them', async () => {
    const { user } = await open(
      existing({
        kind: 'bbox',
        imageField: 'image',
        labels: ['car', 'person'],
        minBoxSize: 4,
        attributes: { car: [{ key: 'hidden', label: 'Hidden', type: 'yes_no', required: false }] },
      }),
    );
    await user.type(screen.getByLabelText('Label 1'), 's');
    expect(schema()).toMatchObject({ labels: ['cars', 'person'] });
    expect(Object.keys(schema().attributes)).toEqual(['cars']);
    await user.click(questions('cars'));
    await user.selectOptions(screen.getByLabelText('Answer to Hidden'), 'One of several');
    expect(questions('cars').textContent).toMatch(/\(1\): ./);
  });

  it('keep the key that answers use and name the edit that would break them', async () => {
    const plate = { key: 'plate', label: 'Plate', type: 'short_text', required: false } as const;
    const { user } = await open(
      existing(
        {
          kind: 'bbox',
          imageField: 'image',
          labels: ['car'],
          minBoxSize: 4,
          attributes: { car: [plate] },
        },
        {
          tasks: 2,
          answers: { submission: 2 },
          names: new Map([['car', { submission: 2 }]]),
          attributes: new Map([[attributeUse('car', 'plate'), { submission: 2 }]]),
        },
      ),
    );
    await user.click(questions('car'));
    await user.type(screen.getByLabelText('Question 1 about car'), ' number');
    expect(schema().attributes.car[0]).toEqual({ ...plate, label: 'Plate number' });
    expect(screen.queryByText(/^This edit cannot be saved/)).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Remove Plate number' }));
    screen.getByText(/^This edit cannot be saved/);
  });
});

describe('a schema with work behind it', () => {
  it('says next to the labels what an edit would break, and puts them back', async () => {
    const { user } = await open(
      existing(KINDS.text_classification.schema, {
        tasks: 5,
        answers: { submission: 3 },
        names: new Map([['positive', { submission: 3 }]]),
      }),
    );
    screen.getByText(/^In 3 stored answers: it can move/);
    await user.click(screen.getByRole('button', { name: 'Remove positive' }));
    // by the list, and in the summary that is read aloud
    expect(
      screen.getAllByText(/^The label “positive” cannot be removed or renamed while 3 stored/),
    ).toHaveLength(2);
    screen.getByText(/^This edit cannot be saved/);
    await user.click(screen.getByRole('button', { name: 'Put back “positive”' }));
    expect(schema().labels).toEqual(['negative', 'neutral', 'positive']);
    expect(screen.queryByText(/^This edit cannot be saved/)).toBeNull();
  });

  it('keeps ids that answers use, and names the question an edit would break', async () => {
    const { user } = await open(
      existing(KINDS.form.schema, {
        tasks: 5,
        answers: { submission: 2 },
        inputs: new Map([['fits', { submission: 2 }]]),
        options: new Map([['fits:true', { submission: 2 }]]),
      }),
    );
    await user.click(card(/Does the photo fit/));
    properties().getByText(/^In 2 stored answers: the words can change/);
    await user.type(properties().getByLabelText('Question'), ' Really?');
    expect(schema().components[7]).toMatchObject({
      id: 'fits',
      label: 'Does the photo fit the title? Really?',
    });
    await user.click(screen.getByRole('button', { name: 'Remove' }));
    expect(said()).toMatch(/“What is wrong with it\?” waited for it and is always shown now\./);
    expect(screen.getAllByText(/^The question .* cannot be removed/)).toHaveLength(2);
    await user.click(screen.getByRole('button', { name: 'Put it back' }));
    expect(schema().components[7].id).toBe('fits');
    expect(focused()).toBe(card(/Does the photo fit/));
  });
});

describe('ids', () => {
  it('change on Enter, with what waits for them, and are refused when taken', async () => {
    const { user } = await open(existing(KINDS.form.schema));
    await user.click(card(/Does the photo fit/));
    const id = properties().getByLabelText<HTMLInputElement>('Id');
    await user.clear(id);
    await user.type(id, 'brand{Enter}');
    expect(screen.getByRole('alert').textContent).toBe(
      'Another component has the id brand. It is still fits.',
    );
    expect(schema().mainInput).toBe('fits');
    await user.clear(id);
    await user.type(id, 'photo_fits{Enter}');
    expect(schema().mainInput).toBe('photo_fits');
    expect(schema().components[8].showWhen.input).toBe('photo_fits');
  });
});

describe('the full size', () => {
  it('is a dialog that Escape leaves', async () => {
    const { user } = await open(existing(KINDS.form.schema));
    await user.click(screen.getByRole('button', { name: 'Full size' }));
    const dialog = screen.getByRole('dialog', { name: 'Task page' });
    await expectAccessible();
    // Tab goes round inside it
    for (let i = 0; i < 80; i += 1) {
      await user.tab();
      expect(dialog.contains(document.activeElement)).toBe(true);
    }
    act(() => card(/Title/).focus());
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(focused().textContent).toBe('Full size');
  });
});
