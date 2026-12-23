import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';

import { LabelingInterface } from '~/components/labeling';
import type { Answer, BboxAnswer, NerAnswer } from '~/domain/answers';
import type { Attribute } from '~/domain/attributes';
import type { TaskSchema } from '~/domain/task-schema';

import { expectAccessible } from './axe';

const hidden: Attribute = { key: 'hidden', label: 'Half hidden', type: 'yes_no', required: false };
const view: Attribute = {
  key: 'view',
  label: 'View',
  type: 'single_choice',
  choices: ['front', 'side', 'back'],
  required: true,
};
const plate: Attribute = { key: 'plate', label: 'Plate', type: 'short_text', required: false };

const boxesOf = (car: Attribute[], van: Attribute[] = []): TaskSchema => ({
  kind: 'bbox',
  imageField: 'image',
  labels: ['car', 'van', 'person'],
  minBoxSize: 4,
  attributes: { car, van },
});
const entitiesOf = (attributes: Attribute[]): TaskSchema => ({
  kind: 'ner',
  textField: 'text',
  entities: [{ name: 'PERSON', attributes }, { name: 'PLACE' }],
});

const noBoxes: BboxAnswer = { boxes: [], imageWidth: 400, imageHeight: 200 };

/** An interface with its answer in state; `answer()` is what it holds now. */
function start(schema: TaskSchema, initial: Answer | null, readOnly = false) {
  let current = initial;
  function Page() {
    const [value, setValue] = useState(initial);
    return (
      <main>
        <LabelingInterface
          schema={schema}
          data={{ image: '/street.png', text: 'Ada Lovelace was born in London in 1815.' }}
          value={value}
          readOnly={readOnly}
          onChange={(next) => {
            setValue(next);
            current = next;
          }}
        />
      </main>
    );
  }
  render(<Page />);
  return {
    user: userEvent.setup(),
    boxes: () =>
      (current as BboxAnswer).boxes.map(({ label, attributes }) => ({ label, attributes })),
    spans: () => (current as NerAnswer).spans,
  };
}

const panel = () => screen.queryByRole('group', { name: /^Questions about/ });
const box = (name: RegExp) => screen.getByRole('button', { name });
const focused = () => document.activeElement;
const undo = '{Control>}z{/Control}';
const redo = '{Control>}{Shift>}z{/Shift}{/Control}';

describe('attributes of a box', () => {
  it('asks right after drawing when one is required, and goes back to the box', async () => {
    const { user, boxes } = start(boxesOf([hidden, view, plate]), noBoxes);
    await user.keyboard('n');
    // the one that has to be answered comes first
    const asked = within(panel()!);
    expect(focused()).toBe(asked.getByRole('radio', { name: /front/ }));
    expect(screen.getByText(/One box still needs an answer/)).toBeTruthy();
    await expectAccessible();

    await user.keyboard('2');
    expect(boxes()).toEqual([{ label: 'car', attributes: { view: 'side' } }]);
    expect(screen.queryByText(/still needs an answer/)).toBeNull();
    // on to the text, where digits and label keys are text
    expect(focused()).toBe(asked.getByRole('textbox', { name: 'Plate' }));
    await user.keyboard('B 12{Enter}');
    expect(boxes()).toEqual([{ label: 'car', attributes: { view: 'side', plate: 'B 12' } }]);
    expect(panel()).toBeNull();
    expect(focused()).toBe(box(/^car, box 1 of 1, .*View: side, Plate: B 12$/));
  });

  it('asks nothing when none is required: twenty boxes in a row stay twenty keys', async () => {
    const { user, boxes } = start(boxesOf([hidden, plate]), noBoxes);
    for (let i = 1; i <= 20; i++) {
      await user.keyboard('n');
      expect(panel()).toBeNull();
      expect(focused()).toBe(box(new RegExp(`^car, box ${i} of ${i},`)));
    }
    expect(boxes()).toHaveLength(20);
    expect(boxes()[19].attributes).toBeUndefined();
  });

  it('goes there with "a", takes an answer off again and leaves with Escape', async () => {
    const { user, boxes } = start(boxesOf([hidden, plate]), noBoxes);
    await user.keyboard('na');
    expect(panel()).not.toBeNull();
    await user.keyboard('2');
    expect(boxes()[0].attributes).toEqual({ hidden: false });
    await user.keyboard('{Escape}');
    expect(panel()).toBeNull();
    expect(focused()).toBe(box(/^car, box 1 of 1/));
    // the first open one is the text now; from the first question the same key takes it off
    await user.keyboard('a');
    expect(focused()).toBe(screen.getByRole('textbox', { name: 'Plate' }));
    await user.click(screen.getByRole('radio', { name: /No/ }));
    await user.keyboard('2');
    expect(boxes()[0].attributes).toBeUndefined();
    expect(panel()).not.toBeNull();
  });

  it('keeps its keys to itself: a digit does not change the label, Delete no box', async () => {
    const { user, boxes } = start(boxesOf([view]), noBoxes);
    await user.keyboard('n{Delete}{Backspace}rfn');
    expect(boxes()).toEqual([{ label: 'car', attributes: undefined }]);
    await user.keyboard('3');
    expect(boxes()).toEqual([{ label: 'car', attributes: { view: 'back' } }]);
    // back on the box a digit is a label again
    await user.keyboard('3');
    expect(boxes()).toEqual([{ label: 'person', attributes: undefined }]);
  });

  it('keeps what the new label also has, and undo brings back the rest', async () => {
    const schema = boxesOf(
      [hidden, view, plate],
      [hidden, { ...view, choices: ['front', 'side'] }],
    );
    const all = { hidden: true, view: 'back', plate: 'B 12' };
    const { user, boxes } = start(schema, {
      ...noBoxes,
      boxes: [{ x: 0, y: 0, w: 40, h: 40, label: 'car', attributes: all }],
    });
    act(() => box(/^car, box 1 of 1/).focus());
    await user.keyboard('2');
    expect(boxes()).toEqual([{ label: 'van', attributes: { hidden: true } }]);
    expect(screen.getByRole('status').textContent).toMatch(
      /^Box 1 is now van\. 2 answers about it went with the old label\. .* puts them back\./,
    );
    // a van has no "back": it is asked again
    expect(focused()).toBe(screen.getByRole('radio', { name: /front/ }));
    await user.keyboard(undo);
    expect(boxes()).toEqual([{ label: 'car', attributes: all }]);
    await user.keyboard(redo);
    expect(boxes()).toEqual([{ label: 'van', attributes: { hidden: true } }]);
  });

  it('undoes a value at a time, and a typed word as one step', async () => {
    const { user, boxes } = start(boxesOf([hidden, plate]), noBoxes);
    await user.keyboard('na1');
    await user.keyboard('B 12{Enter}');
    expect(boxes()[0].attributes).toEqual({ hidden: true, plate: 'B 12' });
    await user.keyboard(undo);
    expect(boxes()[0].attributes).toEqual({ hidden: true });
    await user.keyboard(undo);
    expect(boxes()[0].attributes).toBeUndefined();
    await user.keyboard(redo + redo);
    expect(boxes()[0].attributes).toEqual({ hidden: true, plate: 'B 12' });
  });

  it('goes back to the box when undo ends in the panel', async () => {
    const { user, boxes } = start(boxesOf([view]), noBoxes);
    await user.keyboard('n1');
    await user.keyboard('a');
    // the answer goes, and the question stays
    await user.keyboard(undo);
    expect(boxes()).toEqual([{ label: 'car', attributes: undefined }]);
    expect(panel()).not.toBeNull();
    // then the box itself
    await user.keyboard(undo);
    expect(boxes()).toEqual([]);
    expect(panel()).toBeNull();
    expect((focused() as HTMLElement).dataset.viewport).toBeDefined();
  });

  it('opens from the list and comes back to it', async () => {
    const { user, boxes } = start(boxesOf([view]), {
      ...noBoxes,
      boxes: [
        { x: 0, y: 0, w: 40, h: 40, label: 'person' },
        { x: 50, y: 0, w: 40, h: 40, label: 'car' },
      ],
    });
    const list = within(screen.getByRole('list', { name: 'Boxes' }));
    // a label without attributes has no such button
    const [button, ...others] = list.getAllByRole('button', { name: /^Questions about/ });
    expect(others).toEqual([]);
    expect(button.getAttribute('aria-label')).toBe('Questions about box 2, car. Still open: View');
    act(() => button.focus());
    await user.keyboard('{Enter}');
    expect(focused()).toBe(screen.getByRole('radio', { name: /front/ }));
    await user.keyboard('1');
    expect(boxes()[1].attributes).toEqual({ view: 'front' });
    expect(focused()).toBe(button);
    expect(button.getAttribute('aria-label')).toBe('Questions about box 2, car: View: front');
  });

  it('closes on the click that answers the last open question, not on an arrow key', async () => {
    const { user, boxes } = start(boxesOf([view]), noBoxes);
    await user.keyboard('n');
    await user.keyboard('{ArrowDown}');
    expect(boxes()[0].attributes).toEqual({ view: 'side' });
    expect(panel()).not.toBeNull();
    await user.keyboard('{Enter}');
    expect(panel()).toBeNull();
    await user.keyboard('n');
    await user.click(within(panel()!).getByText('back'));
    expect(boxes()[1].attributes).toEqual({ view: 'back' });
    expect(panel()).toBeNull();
  });

  it('only shows them where the answer is looked at', async () => {
    start(
      boxesOf([hidden, view]),
      {
        ...noBoxes,
        boxes: [{ x: 0, y: 0, w: 40, h: 40, label: 'car', attributes: { hidden: false } }],
      },
      true,
    );
    expect(screen.getByText(/^car, box 1 of 1, .*, Half hidden: no$/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Questions about/ })).toBeNull();
    expect(screen.queryByText(/still need/)).toBeNull();
    await userEvent.setup().keyboard('a');
    expect(panel()).toBeNull();
    await expectAccessible();
  });

  it('has nothing of this in a project without attributes', async () => {
    const { user } = start(
      { kind: 'bbox', imageField: 'image', labels: ['car'], minBoxSize: 4 },
      noBoxes,
    );
    await user.keyboard('na');
    expect(panel()).toBeNull();
    expect(screen.queryByText(/questions/i)).toBeNull();
    expect(document.querySelector('[data-note]')).toBeNull();
  });
});

describe('attributes of an entity', () => {
  const known: Attribute = { key: 'known', label: 'Well known', type: 'yes_no', required: true };

  it('asks after marking and goes back to the text, with no span picked', async () => {
    const { user, spans } = start(entitiesOf([known]), { spans: [] });
    const text = screen.getByRole('group', { name: 'Text to label' });
    act(() => text.focus());
    await user.keyboard('{Shift>}{ArrowRight}{/Shift}{Enter}');
    expect(focused()).toBe(screen.getByRole('radio', { name: /Yes/ }));
    await expectAccessible();
    await user.keyboard('1');
    expect(spans()).toEqual([{ start: 0, end: 12, label: 'PERSON', attributes: { known: true } }]);
    expect(focused()).toBe(text);
    // the type key chooses the type of the next span, and the cursor goes on
    await user.keyboard('2{ArrowRight}{ArrowRight}{ArrowRight}{ArrowRight}{Enter}');
    expect(spans()[0].label).toBe('PERSON');
    expect(spans()[1]).toEqual({ start: 25, end: 31, label: 'PLACE' });
    expect(panel()).toBeNull();
  });

  it('asks nothing when none is required, and "a" goes to the span marked last', async () => {
    const { user, spans } = start(entitiesOf([hidden, plate]), { spans: [] });
    const text = screen.getByRole('group', { name: 'Text to label' });
    act(() => text.focus());
    await user.keyboard('{Enter}');
    expect(panel()).toBeNull();
    expect(focused()).toBe(text);
    await user.keyboard('a1');
    await user.keyboard('x y{Enter}');
    expect(spans()).toEqual([
      { start: 0, end: 3, label: 'PERSON', attributes: { hidden: true, plate: 'x y' } },
    ]);
    expect(focused()).toBe(text);
    await user.keyboard(undo);
    expect(spans()[0].attributes).toEqual({ hidden: true });
  });

  it('drops them with another type and brings them back with undo', async () => {
    const span = { start: 0, end: 12, label: 'PERSON', attributes: { known: true } };
    const { user, spans } = start(entitiesOf([known]), { spans: [span] });
    await user.click(screen.getByRole('button', { name: 'PERSON “Ada Lovelace”' }));
    await user.keyboard('2');
    expect(spans()).toEqual([{ start: 0, end: 12, label: 'PLACE' }]);
    expect(screen.getByRole('status').textContent).toMatch(/One answer about it went/);
    await user.keyboard(undo);
    expect(spans()).toEqual([span]);
  });
});
