import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { LabelingInterface } from '~/components/labeling';
import { validateAnswer, type Answer } from '~/domain/answers';
import type { ClassificationSchema } from '~/domain/task-schema';

import { TREE, treeSchema } from '../unit/label-tree-fixture';

import { expectAccessible } from './axe';

const DATA = { text: 'Ankle boots with elastic sides' };

function Labeling({
  schema,
  onAnswer,
  start = null,
  readOnly,
}: {
  schema: ClassificationSchema;
  onAnswer?: (answer: Answer) => void;
  start?: Answer | null;
  readOnly?: boolean;
}) {
  const [value, setValue] = useState<Answer | null>(start);
  return (
    <main>
      <LabelingInterface
        schema={schema}
        data={DATA}
        value={value}
        readOnly={readOnly}
        onChange={(next) => {
          setValue(next);
          onAnswer?.(next);
        }}
      />
      <button type="button" onClick={() => setValue({ labels: ['bags_other'] })}>
        Take the suggestion
      </button>
    </main>
  );
}

const show = (more: Parameters<typeof treeSchema>[0] = {}, props = {}) => {
  const onAnswer = vi.fn<(answer: Answer) => void>();
  const schema = treeSchema(more);
  render(<Labeling schema={schema} onAnswer={onAnswer} {...props} />);
  return { user: userEvent.setup(), answers: onAnswer, schema };
};
const rows = () =>
  within(screen.getByRole('list', { name: /^Labels/ }))
    .getAllByRole('button')
    .map((row) => row.textContent);
const search = () => screen.getByRole('searchbox', { name: 'Find a label' });
const said = () => screen.getByRole('status').textContent;

describe('labels in a tree on the labeling page', () => {
  it('shows one level, and the numbers pick what is on the screen', async () => {
    const { user, answers } = show();
    expect(rows()).toEqual(['1Shoes5 labels ›', '2Bags2 labels ›', '3Nothing of these']);
    await expectAccessible();

    await user.keyboard('1');
    expect(rows()).toEqual(['1Boots2 labels ›', '2Sandals', '3Other']);
    expect(said()).toBe('Shoes: 3 labels to choose from');
    expect(answers).not.toHaveBeenCalled();
    await user.keyboard('1');
    await user.keyboard('2');
    expect(answers).toHaveBeenLastCalledWith({ labels: ['hiking'] });
    expect(said()).toBe('Picked: Shoes > Boots > Hiking');
    expect(screen.getByRole('list', { name: 'Picked' }).textContent).toBe('Shoes > Boots > Hiking');
    expect(screen.getByRole('button', { name: /Hiking/, pressed: true })).toBeTruthy();
    // there is no fourth row
    await user.keyboard('4');
    expect(answers).toHaveBeenCalledTimes(1);
    await expectAccessible();
  });

  it('goes up with u and by the way to the branch, to the row it came from', async () => {
    const { user } = show();
    await user.keyboard('11');
    await user.keyboard('u');
    expect(rows()[0]).toContain('Boots');
    await user.keyboard('u');
    expect(rows()[0]).toContain('Shoes');
    // nothing is above the top
    await user.keyboard('u');
    expect(rows()[0]).toContain('Shoes');

    await user.click(screen.getByRole('button', { name: /Bags/ }));
    await user.click(screen.getByRole('button', { name: 'All labels' }));
    expect(document.activeElement?.textContent).toContain('Bags');
  });

  it('is one tab stop, with the arrows to go through, into and out of a branch', async () => {
    const { user, answers } = show();
    await user.tab();
    expect(document.activeElement).toBe(search());
    await user.tab();
    expect(document.activeElement?.textContent).toContain('Shoes');
    await user.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}');
    expect(document.activeElement?.textContent).toContain('Nothing of these');
    await user.keyboard('{ArrowRight}');
    expect(document.activeElement?.textContent).toContain('Nothing of these');
    await user.keyboard('{Home}{ArrowRight}');
    // the focus goes along to the first label of the next level
    expect(document.activeElement?.textContent).toContain('Boots');
    await user.keyboard('{End}{Enter}');
    expect(answers).toHaveBeenLastCalledWith({ labels: ['shoes_other'] });
    await user.keyboard('{ArrowLeft}');
    expect(document.activeElement?.textContent).toContain('Shoes');
    // and the next Tab leaves the list
    await user.tab();
    expect(document.activeElement?.textContent).toBe('Take the suggestion');
  });

  it('finds a label on any level and shows where it is', async () => {
    const { user, answers } = show();
    await user.keyboard('f');
    expect(document.activeElement).toBe(search());
    await user.keyboard('other');
    expect(rows()).toEqual(['1ShoesOther', '2BagsOther']);
    expect(said()).toBe('2 labels found');
    // digits are text in here
    await user.keyboard('2');
    expect(answers).not.toHaveBeenCalled();
    expect(screen.queryByRole('list', { name: /^Labels/ })).toBeNull();
    await user.keyboard('{Backspace} bags{Enter}');
    expect(answers).toHaveBeenLastCalledWith({ labels: ['bags_other'] });
    expect(search()).toHaveProperty('value', '');
    expect(rows()).toEqual(['1Totes', '2Other✓']);
    // the cursor stays, so the next thing can be typed or handed in
    expect(document.activeElement).toBe(search());
  });

  it('gives the numbers to what was found once the cursor is out of the field', async () => {
    const { user, answers } = show();
    await user.type(search(), 'oot');
    expect(rows()).toHaveLength(3);
    await user.keyboard('{ArrowDown}');
    expect(document.activeElement?.textContent).toContain('Boots');
    await user.keyboard('3');
    expect(answers).toHaveBeenLastCalledWith({ labels: ['hiking'] });
    // the results are gone and the focus is on the label
    expect(document.activeElement?.textContent).toContain('Hiking');
  });

  it('empties the search with Escape and keeps the page out of it', async () => {
    const { user } = show();
    const page = vi.fn();
    const listen = (event: KeyboardEvent) => page(event.key, event.defaultPrevented);
    window.addEventListener('keydown', listen);
    await user.type(search(), 'x{Escape}');
    window.removeEventListener('keydown', listen);
    expect(page).toHaveBeenLastCalledWith('Escape', true);
    expect(search()).toHaveProperty('value', '');
    expect(rows()).toHaveLength(3);
  });

  it('never hands in a form around it with Enter in the search field', async () => {
    const onSubmit = vi.fn((event: React.FormEvent) => event.preventDefault());
    render(
      <form onSubmit={onSubmit}>
        <LabelingInterface schema={treeSchema()} data={DATA} value={null} onChange={() => {}} />
        <button type="submit">Submit</button>
      </form>,
    );
    await userEvent.setup().type(search(), 'totes{Enter}{Enter}');
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('stops at a branch only where the schema lets it', async () => {
    const strict = show();
    await strict.user.keyboard('10');
    expect(strict.answers).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: /Stop at/ })).toBeNull();
  });

  it('stops at the open branch with 0', async () => {
    const { user, answers, schema } = show({ stopAtBranch: true });
    await user.keyboard('0');
    expect(answers).not.toHaveBeenCalled();
    await user.keyboard('10');
    expect(answers).toHaveBeenLastCalledWith({ labels: ['shoes'] });
    expect(screen.getByRole('button', { name: /Stop at “Shoes”/, pressed: true })).toBeTruthy();
    // still in the branch, so a deeper label can take its place
    await user.keyboard('2');
    expect(answers).toHaveBeenLastCalledWith({ labels: ['sandals'] });
    expect(validateAnswer(schema, DATA, answers.mock.lastCall![0]).ok).toBe(true);
    await expectAccessible();
  });

  it('shows a picked branch among the search results as one to open', async () => {
    const { user } = show({ stopAtBranch: true }, { start: { labels: ['boots'] } });
    await user.type(search(), 'boots');
    const row = screen.getByRole('button', { name: /Boots.*1 picked/ });
    expect(row.className).toContain('bg-white');
    expect(row.innerHTML).not.toContain('text-indigo-100');
  });

  it('collects several labels, from more than one branch', async () => {
    const { user, answers } = show({ multiple: true, stopAtBranch: true });
    await user.keyboard('12');
    await user.keyboard('u21');
    expect(answers).toHaveBeenLastCalledWith({ labels: ['sandals', 'totes'] });
    await user.keyboard('u');
    expect(rows()[0]).toContain('1 picked');
    await user.click(screen.getByRole('button', { name: 'Take off Shoes > Sandals' }));
    expect(answers).toHaveBeenLastCalledWith({ labels: ['totes'] });
    // the branch takes the place of what is in it
    await user.keyboard('20');
    expect(answers).toHaveBeenLastCalledWith({ labels: ['bags'] });
    await user.keyboard('0');
    expect(answers).toHaveBeenLastCalledWith({ labels: [] });
    await expectAccessible();
  });

  it('opens where the answer is, also one that comes from a suggestion', async () => {
    const { user } = show({}, { start: { labels: ['chelsea'] } });
    expect(rows()[0]).toContain('Chelsea');
    await user.click(screen.getByRole('button', { name: 'Take the suggestion' }));
    expect(rows()).toEqual(['1Totes', '2Other✓']);
  });

  it('shows the paths and nothing to press where it is only looked at', async () => {
    const { user, answers } = show({}, { start: { labels: ['chelsea'] }, readOnly: true });
    expect(screen.getByRole('list', { name: 'Picked' }).textContent).toBe(
      'Shoes > Boots > Chelsea',
    );
    expect(screen.queryByRole('searchbox')).toBeNull();
    await user.keyboard('1');
    expect(answers).not.toHaveBeenCalled();
    await expectAccessible();
  });

  it('lists the first of very many results and says how many there are', async () => {
    const labels = [
      ...TREE,
      ...Array.from({ length: 120 }, (_, i) => ({ id: `n${i}`, name: `New ${i}` })),
    ];
    const { user } = show({ labels });
    await user.type(search(), 'new');
    expect(rows()).toHaveLength(50);
    expect(screen.getByText(/^The first 50 of 120 labels/)).toBeTruthy();
  });
});
