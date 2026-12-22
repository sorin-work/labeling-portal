import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { LabelingInterface } from '~/components/labeling';
import type { Answer } from '~/domain/answers';
import { formSchema, type FormSchema } from '~/domain/form-schema';

import { expectAccessible } from './axe';
import { KINDS } from './fixtures';

const { schema, data } = KINDS.form;

function setup(
  props: {
    schema?: FormSchema;
    data?: Record<string, unknown>;
    start?: Answer;
    onImageFailed?: (failed: boolean) => void;
  } = {},
) {
  const answers: Answer[] = [];
  let replace: (answer: Answer | null) => void = () => {};
  function Page() {
    const [value, setValue] = useState<Answer | null>(props.start ?? null);
    replace = setValue;
    return (
      <main>
        <LabelingInterface
          schema={props.schema ?? schema}
          data={props.data ?? data}
          value={value}
          onImageFailed={props.onImageFailed}
          onChange={(next) => {
            answers.push(next);
            setValue(next);
          }}
        />
      </main>
    );
  }
  render(<Page />);
  return {
    user: userEvent.setup(),
    last: () => (answers.at(-1) as { values: object } | undefined)?.values,
    replace: (answer: Answer | null) => act(() => replace(answer)),
  };
}

const group = (name: RegExp) => screen.queryByRole('radiogroup', { name });
const form = (components: object[]) => formSchema.parse({ kind: 'form', components });

describe('a custom form', () => {
  it('asks a question once an earlier answer calls for it, and says so', async () => {
    const { user, last } = setup();
    expect(screen.queryByRole('group', { name: /What is wrong/ })).toBeNull();

    await user.click(screen.getByRole('radio', { name: 'No' }));
    expect(last()).toEqual({ fits: false });
    expect(screen.getByRole('status').textContent).toBe(
      'New question below: “What is wrong with it?”.',
    );
    await user.click(screen.getByRole('checkbox', { name: 'Colour' }));
    expect(last()).toEqual({ fits: false, wrong: ['colour'] });
    await expectAccessible();

    // the answer to a hidden question is not part of the answer, but not lost
    await user.click(screen.getByRole('radio', { name: 'Yes' }));
    expect(last()).toEqual({ fits: true });
    expect(screen.getByRole('status').textContent).toContain('No longer asked');
    await user.click(screen.getByRole('radio', { name: 'No' }));
    expect(last()).toEqual({ fits: false, wrong: ['colour'] });
  });

  it('is answered with the keys, question by question', async () => {
    const { user, last } = setup();
    // no focus yet: the first open question
    await user.keyboard('2');
    expect(last()).toEqual({ fits: false });
    // the question that has just appeared is the next one
    expect(document.activeElement?.closest('fieldset')?.textContent).toContain('What is wrong');
    await user.keyboard('12');
    expect(last()).toEqual({ fits: false, wrong: ['colour', 'product'] });
    await user.keyboard('1');
    expect(last()).toEqual({ fits: false, wrong: ['product'] });

    const items = screen.getByRole('textbox', { name: /Items/ });
    await user.click(items);
    await user.keyboard('4');
    expect(last()).toMatchObject({ items: 4 });
    // from a rating on to the next question
    await user.click(screen.getByRole('radio', { name: '3' }));
    await user.keyboard('5');
    expect(last()).toMatchObject({ clear: 5 });
    expect(group(/Size/)?.contains(document.activeElement)).toBe(true);
    await user.keyboard('1');
    expect(last()).toMatchObject({ size: 's' });
    // the next one is a text box: focus stays, or the next digit would be typed
    expect(group(/Size/)?.contains(document.activeElement)).toBe(true);
    // a key past the last choice does nothing
    await user.keyboard('5');
    expect(last()).toMatchObject({ clear: 5, size: 's' });
  });

  it('takes "10" on a rating up to ten without rating the next question', async () => {
    const { user, last } = setup({
      schema: form([
        { id: 'a', type: 'rating', label: 'A', max: 10 },
        { id: 'b', type: 'rating', label: 'B', max: 10 },
      ]),
    });
    await user.keyboard('1');
    await user.keyboard('0');
    expect(last()).toEqual({ a: 10 });
  });

  it('keeps what is typed into a number box and says when it is not a number', async () => {
    const { user, last } = setup();
    const items = screen.getByRole<HTMLInputElement>('textbox', { name: /Items/ });
    await user.type(items, '1.');
    expect(items.value).toBe('1.');
    expect(last()).toEqual({ items: 1 });
    await user.type(items, '5x');
    expect(items.value).toBe('1.5x');
    expect(last()).toEqual({ items: '1.5x' });
    expect(screen.queryByRole('alert')).toBeNull();
    await user.tab();
    expect(screen.getByRole('alert').textContent).toContain('this has to be a number');
    expect(items.getAttribute('aria-invalid')).toBe('true');
    await expectAccessible();
    await user.clear(items);
    expect(last()).toEqual({});
  });

  it('can take an optional answer back, and shows an answer set from outside', async () => {
    const { user, last, replace } = setup();
    await user.click(screen.getByRole('radio', { name: 'Small' }));
    expect(last()).toEqual({ size: 's' });
    await user.click(screen.getByRole('button', { name: 'Clear the answer to Size' }));
    expect(last()).toEqual({});
    expect(group(/Size/)?.contains(document.activeElement)).toBe(true);
    // a required one is changed, not cleared
    await user.click(screen.getByRole('radio', { name: 'Yes' }));
    expect(screen.queryByRole('button', { name: /Clear/ })).toBeNull();

    replace({ values: { items: 7, brand: 'Acme' } });
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: /Items/ }).value).toBe('7');
    // nothing of the answer that was replaced comes back
    await user.click(screen.getByRole('radio', { name: '2' }));
    expect(last()).toEqual({ items: 7, brand: 'Acme', clear: 2 });
  });

  it('does not hand in the form around it on Enter in a box', async () => {
    const onSubmit = vi.fn((event: React.FormEvent) => event.preventDefault());
    render(
      <form onSubmit={onSubmit}>
        <LabelingInterface schema={schema} data={data} value={null} onChange={() => {}} />
        <button>Save</button>
      </form>,
    );
    const user = userEvent.setup();
    await user.type(screen.getByRole('textbox', { name: /Brand/ }), 'Acme{Enter}');
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('locks when its picture is missing, but not for one that an answer brought up', async () => {
    const onImageFailed = vi.fn();
    const first = setup({ onImageFailed });
    fireEvent.error(screen.getByRole('img', { name: 'Photo' }));
    expect(onImageFailed).toHaveBeenLastCalledWith(true);
    expect(screen.getByRole<HTMLInputElement>('radio', { name: 'Yes' }).disabled).toBe(true);
    await first.user.keyboard('1');
    expect(first.last()).toBeUndefined();
  });

  it('lets an answer that brought up a missing picture be changed', async () => {
    const onImageFailed = vi.fn();
    const { user, last } = setup({
      onImageFailed,
      schema: form([
        { id: 'more', type: 'yes_no', label: 'More?' },
        {
          id: 'pic',
          type: 'field',
          field: 'photo',
          format: 'image',
          showWhen: { input: 'more', equals: true },
        },
      ]),
    });
    await user.click(screen.getByRole('radio', { name: 'Yes' }));
    fireEvent.error(screen.getByRole('img'));
    expect(onImageFailed).toHaveBeenLastCalledWith(true);
    await user.click(screen.getByRole('radio', { name: 'No' }));
    expect(last()).toEqual({ more: false });
    expect(onImageFailed).toHaveBeenLastCalledWith(false);
  });

  it('shows markup in a row as text and its pictures as links', () => {
    setup({
      data: {
        ...data,
        title: '<b>x</b>',
        body: '<script>x</script>\n\n![dot](https://t.test/p.png)',
      },
    });
    expect(screen.getByText('<b>x</b>')).toBeTruthy();
    expect(document.querySelector('script, b')).toBeNull();
    expect(screen.getByRole('link', { name: 'dot' }).getAttribute('href')).toBe(
      'https://t.test/p.png',
    );
    expect(screen.getAllByRole('img')).toHaveLength(1);
  });

  it('says in a read-only view what was not answered', async () => {
    const { container } = render(
      <main>
        <LabelingInterface
          schema={schema}
          data={data}
          value={{ values: { fits: true, items: 0, why: 'Because\nof it' } }}
          onChange={() => {}}
          readOnly
        />
      </main>,
    );
    // brand, clear and size; the hidden question is not one of them
    expect(screen.getAllByText('Not answered')).toHaveLength(3);
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getByText('0')).toBeTruthy();
    await expectAccessible(container);
  });
});
