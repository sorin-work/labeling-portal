import { createEvent, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';

import { LabelingInterface } from '~/components/labeling';
import { ResponseRanking } from '~/components/labeling/ranking';
import type { Answer } from '~/domain/answers';
import type { RankingAnswer, RankingSchema } from '~/domain/ranking-schema';

import { expectAccessible } from './axe';
import { KINDS } from './fixtures';

const { schema, data } = KINDS.ranking;
/** The row as a reviewer gets it: nobody's order, so the columns are named. */
const plain = { prompt: data.prompt, r1: data.r1, r2: data.r2, r3: data.r3 };

function setup(
  over: Partial<RankingSchema> = {},
  { row = data, start = null }: { row?: object; start?: RankingAnswer | null } = {},
) {
  const answers: RankingAnswer[] = [];
  function Page() {
    const [value, setValue] = useState<Answer | null>(start);
    return (
      <main>
        <LabelingInterface
          schema={{ ...schema, ...over } as RankingSchema}
          data={row as Record<string, unknown>}
          value={value}
          onChange={(next) => {
            setValue(next);
            answers.push(next as RankingAnswer);
          }}
        />
      </main>
    );
  }
  render(<Page />);
  const said = () => screen.getByRole('status').textContent!.replace(/\u00a0$/, '');
  return { user: userEvent.setup(), answers, last: () => answers.at(-1)!, said };
}
const focused = () => document.activeElement?.getAttribute('aria-label');

describe('ranking responses', () => {
  it('starts with nothing placed, and calls the responses by letters only', () => {
    const { answers } = setup();
    expect(answers).toEqual([]);
    expect(screen.getByText(/Nothing is placed yet/)).toBeTruthy();
    // the annotator's own order: r2, r3, r1
    const cards = screen.getAllByRole('heading', { name: /^Response/ });
    expect(cards.map((h) => h.textContent)).toEqual(['Response A', 'Response B', 'Response C']);
    expect(cards.map((h) => h.closest('section')!.textContent)).toEqual([
      expect.stringContaining('Nine.'),
      expect.stringContaining('Two, the only even one.'),
      expect.stringContaining('Seven.'),
    ]);
    expect(document.body.innerHTML).not.toMatch(/>r[123]</);
  });

  it('places with the number keys, moves with the arrows and says the new place', async () => {
    const { user, last, said } = setup();
    await user.keyboard('2');
    expect(said()).toBe('Response B is 1st of 1.');
    expect(focused()).toBe('Response B, 1st of 1');
    await user.keyboard('13');
    expect(last().ranking).toEqual([['r3'], ['r2'], ['r1']]);
    expect(focused()).toBe('Response C, 3rd of 3');

    await user.keyboard('{ArrowLeft}');
    expect(last().ranking).toEqual([['r3'], ['r1'], ['r2']]);
    expect(said()).toBe('Response C is 2nd of 3.');
    await user.keyboard('{ArrowUp}');
    expect(last().ranking).toEqual([['r1'], ['r3'], ['r2']]);
    const before = last();
    await user.keyboard('{ArrowUp}');
    expect(said()).toBe('Response C is first already.');
    expect(last()).toBe(before);

    await user.keyboard('{ArrowRight}{Delete}');
    expect(last().ranking).toEqual([['r3'], ['r2']]);
    expect(said()).toBe('Response C is out of the order.');
    // what the letters stood for is kept with the answer
    expect(last().shown).toEqual(['r2', 'r3', 'r1']);
  });

  it('ties with the place above, and parts again', async () => {
    const { user, last, said } = setup();
    await user.keyboard('123t');
    expect(last().ranking).toEqual([['r2'], ['r3', 'r1']]);
    expect(said()).toBe('Response C is 2nd of 3, shared with Response B.');
    await user.keyboard('t');
    expect(last().ranking).toEqual([['r2'], ['r3'], ['r1']]);
  });

  it('has no way to tie where ties are not allowed', async () => {
    const { user, last } = setup({ allowTies: false });
    await user.keyboard('123t');
    expect(last().ranking).toEqual([['r2'], ['r3'], ['r1']]);
    expect(screen.queryByRole('button', { name: /share the place/ })).toBeNull();
  });

  it('does the same with buttons', async () => {
    const { user, last } = setup();
    const press = (name: string | RegExp) => user.click(screen.getByRole('button', { name }));
    await press('Place 1st: Response C');
    await press('Place 2nd: Response A');
    await press('Move Response A up');
    expect(last().ranking).toEqual([['r2'], ['r1']]);
    await press('Move Response A down');
    await press('Let Response A share the place above');
    expect(last().ranking).toEqual([['r1', 'r2']]);
    await press('Give Response A a place of its own');
    await press('Take Response A out of the order');
    expect(last().ranking).toEqual([['r1']]);
  });

  it('goes to the scores and back with g, and fills them one after the other', async () => {
    const { user, last } = setup();
    await user.keyboard('1g54');
    expect(last().scores).toEqual({ r2: { helpful: 5 }, r3: { helpful: 4 } });
    // a digit is a score there, not a place
    expect(last().ranking).toEqual([['r2']]);
    await user.keyboard('g');
    expect(focused()).toBe('Response A, 1st of 1');
  });

  it('leaves the keys alone while somebody writes the rationale', async () => {
    const { user, last } = setup();
    await user.type(screen.getByLabelText('Rationale'), '1 t g');
    expect(last()).toMatchObject({ ranking: [], rationale: '1 t g' });
  });

  it('can be dragged into the order as well', async () => {
    const { user, last } = setup();
    await user.keyboard('12');
    const chip = screen.getByRole('button', { name: 'Place Response C' });
    const start = createEvent.dragStart(chip);
    Object.defineProperty(start, 'dataTransfer', { value: { setData: () => {} } });
    fireEvent(chip, start);
    const gap = screen
      .getByRole('list', { name: 'Your order, best first' })
      .querySelector('li > [aria-hidden]')!;
    fireEvent.dragOver(gap);
    fireEvent.drop(gap);
    expect(last().ranking).toEqual([['r1'], ['r2'], ['r3']]);
  });

  it('leaves out a response the row does not have', () => {
    setup({}, { row: { ...plain, r2: '', _shown: ['r3', 'r1'] } });
    expect(screen.getAllByRole('heading', { name: /^Response/ })).toHaveLength(2);
  });

  it('tells a reviewer which response a letter was, and shows the order read-only', async () => {
    const value: RankingAnswer = {
      ranking: [['r1', 'r3'], ['r2']],
      scores: {},
      rationale: 'A is wrong.',
      shown: ['r2', 'r3', 'r1'],
    };
    const { container } = render(
      <main>
        <LabelingInterface
          schema={schema}
          data={plain}
          value={value}
          onChange={() => {}}
          readOnly
        />
      </main>,
    );
    expect(screen.getByRole('heading', { name: 'Response A r2' })).toBeTruthy();
    const items = within(screen.getByRole('list', { name: 'Order, best first' })).getAllByRole(
      'listitem',
    );
    expect(items.map((li) => li.textContent!.replace('›', ''))).toEqual([
      '1st, sharedCr1=Br3',
      '3rdAr2',
    ]);
    expect(screen.queryByRole('button', { name: /^Place/ })).toBeNull();
    await expectAccessible(container);
  });

  it('asks for the order alone where the expected answer is set', () => {
    render(
      <ResponseRanking
        schema={schema as RankingSchema}
        data={plain}
        value={null}
        onChange={() => {}}
        orderOnly
      />,
    );
    expect(screen.getByRole('button', { name: 'Place r2' })).toBeTruthy();
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.queryByLabelText('Rationale')).toBeNull();
  });

  it('is accessible with an order in it', async () => {
    const { user } = setup();
    await user.keyboard('123t');
    await expectAccessible();
  });
});
