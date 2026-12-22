import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';

import { LabelingInterface } from '~/components/labeling';
import type { ConversationAnswer } from '~/domain/answers';
import type { ConversationSchema } from '~/domain/conversation-schema';

import { expectAccessible } from './axe';
import { KINDS } from './fixtures';

const { schema, data } = KINDS.conversation as unknown as {
  schema: ConversationSchema;
  data: Record<string, unknown>;
};

function setup(
  props: {
    schema?: ConversationSchema;
    data?: Record<string, unknown>;
    start?: ConversationAnswer;
    readOnly?: boolean;
  } = {},
) {
  const answers: ConversationAnswer[] = [];
  function Page() {
    const [value, setValue] = useState<ConversationAnswer | null>(props.start ?? null);
    return (
      <main>
        <h1>Task</h1>
        <h2>Work</h2>
        <LabelingInterface
          schema={props.schema ?? schema}
          data={props.data ?? data}
          value={value}
          readOnly={props.readOnly}
          onChange={(next) => {
            answers.push(next as ConversationAnswer);
            setValue(next as ConversationAnswer);
          }}
        />
      </main>
    );
  }
  render(<Page />);
  return { last: () => answers.at(-1), count: () => answers.length };
}

const key = (name: string) =>
  fireEvent.keyDown(document.activeElement ?? document.body, { key: name });
const turn = (n: number) => document.querySelector<HTMLElement>(`[data-turn="${n}"]`)!;
const group = (name: string) => screen.getByRole('radiogroup', { name });
const isCurrent = (n: number) => turn(n).getAttribute('aria-current') === 'true';
/** what the part that has focus is called by its heading */
const focusedPart = () =>
  document.getElementById(document.activeElement?.getAttribute('aria-labelledby') ?? '')
    ?.textContent;
const focusedGroup = () =>
  document.activeElement?.closest('[role=radiogroup]')?.getAttribute('aria-label');

describe('rating a conversation with the keyboard', () => {
  it('goes from answer to answer, over the turns nobody rates', () => {
    const { last } = setup();
    expect(screen.getByRole('heading', { name: 'Rate turn 3' })).toBeTruthy();
    expect(isCurrent(3)).toBe(true);
    key('4');
    expect(focusedGroup()).toBe('Correctness, turn 3');
    key('5');
    expect(last()).toEqual({
      turns: [{ turn: 3, ratings: { helpful: 4, correct: 5 } }],
      overall: {},
    });
    expect(screen.getByText(/Answer 1 of 3 · 1 of 3 rated/)).toBeTruthy();
    // the last rating does not move on by itself
    expect(screen.getByRole('heading', { name: 'Rate turn 3' })).toBeTruthy();

    key('j');
    expect(isCurrent(5)).toBe(true);
    expect(isCurrent(3)).toBe(false);
    expect(within(turn(3)).getByText('Helpfulness 4, Correctness 5')).toBeTruthy();
    expect(focusedGroup()).toBe('Helpfulness, turn 5');
    expect(document.querySelector('[aria-live=polite]')?.textContent).toBe(
      'Turn 5, answer 2 of 3, 1 of 3 rated',
    );
    key('j');
    key('b');
    expect(within(turn(7)).getByText('tagged made up · Not rated yet')).toBeTruthy();
    key('x');
    expect(last()).toMatchObject({
      wrongTurn: 7,
      turns: [{ turn: 3 }, { turn: 7, tags: ['made up'] }],
    });
    expect(within(turn(7)).getByText('Went wrong here')).toBeTruthy();
    key('b');
    expect(last()?.turns).toHaveLength(1);

    // after the last answer comes the whole, and back is where one was
    key('j');
    expect(focusedPart()).toBe('The whole conversation');
    key('g');
    expect(last()?.wrongTurn).toBeNull();
    key('k');
    expect(focusedGroup()).toBe('Helpfulness, turn 7');
    key('u');
    expect(focusedGroup()).toBe('Helpfulness, turn 5');
  });

  it('never rates the whole conversation with a digit too many', () => {
    const start = {
      turns: [3, 5, 7].map((n) => ({ turn: n, ratings: { helpful: 3, correct: 3 } })),
      overall: {},
    };
    const { count } = setup({ start });
    (document.activeElement as HTMLElement | null)?.blur();
    key('2');
    expect(count()).toBe(0);
    key('u');
    expect(focusedPart()).toBe('The whole conversation');
  });

  it('starts a draft where it was left', () => {
    setup({
      start: { turns: [{ turn: 3, ratings: { helpful: 3, correct: 3 } }], overall: {} },
    });
    expect(screen.getByRole('heading', { name: 'Rate turn 5' })).toBeTruthy();
  });

  it('only looks around where nothing can be changed', async () => {
    const start = {
      turns: [{ turn: 7, ratings: { helpful: 2, correct: 3 }, rewrite: 'It left *today*.' }],
      wrongTurn: 7,
      overall: { overall: 2 },
    };
    const { count } = setup({ start, readOnly: true });
    expect(screen.queryByRole('radio')).toBeNull();
    expect(isCurrent(3)).toBe(false);
    key('4');
    key('x');
    expect(count()).toBe(0);
    key('j');
    expect(isCurrent(3)).toBe(true);
    expect(within(turn(7)).getByRole('group', { name: 'Rewrite of turn 7' }).textContent).toContain(
      'It left today.',
    );
    expect(screen.getByText(/went wrong at turn 7/)).toBeTruthy();
    await expectAccessible();
  });
});

describe('rating a conversation with the mouse', () => {
  it('picks a turn from the conversation, and rates all of it', async () => {
    const user = userEvent.setup();
    const { last } = setup();
    await user.click(screen.getByRole('button', { name: 'Rate turn 7' }));
    expect(focusedGroup()).toBe('Helpfulness, turn 7');
    await user.click(within(group('Correctness, turn 7')).getByRole('radio', { name: '2' }));
    await user.click(screen.getByRole('checkbox', { name: /repeats itself/ }));
    await user.selectOptions(screen.getByLabelText('Where did it go wrong?'), 'Turn 5');
    const whole = group('Overall, the whole conversation');
    await user.click(within(whole).getByRole('radio', { name: '1' }));
    expect(last()).toEqual({
      turns: [{ turn: 7, ratings: { correct: 2 }, tags: ['repeats itself'] }],
      wrongTurn: 5,
      overall: { overall: 1 },
    });
    await user.selectOptions(screen.getByLabelText('Where did it go wrong?'), 'Not answered yet');
    expect(last()).not.toHaveProperty('wrongTurn');
  });

  it('keeps the focus on Next, so it can be pressed again', async () => {
    const user = userEvent.setup();
    setup();
    const next = screen.getByRole('button', { name: 'Next' });
    await user.click(next);
    await user.click(next);
    expect(document.activeElement).toBe(next);
    expect(screen.getByRole('heading', { name: 'Rate turn 7' })).toBeTruthy();
  });

  it('starts a rewrite from the answer and stores it once it is another one', async () => {
    const user = userEvent.setup();
    const { last, count } = setup({
      data: {
        chat: [
          { role: 'assistant', text: 'Yes' },
          { role: 'assistant', text: 'No' },
        ],
      },
    });
    key('w');
    const box = screen.getByRole<HTMLTextAreaElement>('textbox', {
      name: /A better answer for turn 1/,
    });
    expect(document.activeElement).toBe(box);
    expect(box.value).toBe('Yes');
    expect(count()).toBe(0);
    await user.type(box, '!');
    expect(last()?.turns).toEqual([{ turn: 1, ratings: {}, rewrite: 'Yes!' }]);
    // letters go into the box, not to the keys of the page
    await user.type(box, ' jx');
    expect(last()?.turns[0].rewrite).toBe('Yes! jx');
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.queryByRole('textbox')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Previous' }));
    expect(screen.getByRole<HTMLTextAreaElement>('textbox').value).toBe('Yes! jx');
    await user.click(screen.getByRole('button', { name: 'Discard the rewrite' }));
    expect(last()?.turns).toEqual([]);
  });
});

describe('what the turns look like', () => {
  it('shows Markdown safely, or as it was written', async () => {
    const text = '# Hi\n\n<img src=x onerror=alert(1)> ![pic](https://a.example/p.png) **bold**';
    setup({ data: { chat: [{ role: 'assistant', text }] } });
    expect(document.querySelector('[data-turn] img')).toBeNull();
    expect(within(turn(1)).getByRole('link', { name: 'pic' })).toBeTruthy();
    expect(within(turn(1)).getByRole('heading', { level: 4, name: 'Hi' })).toBeTruthy();
    await userEvent.click(screen.getByLabelText('Show the answers as plain text'));
    expect(turn(1).textContent).toContain('**bold**');
    expect(within(turn(1)).queryByRole('link')).toBeNull();
  });

  it('folds a long system prompt, and sets out what a tool gave back', async () => {
    setup({
      data: {
        chat: [
          { role: 'system', text: 'Long. '.repeat(200) },
          { role: 'tool', name: 'find', text: '{"a":{"b":1}}' },
          { role: 'assistant', text: 'Done:\n\n```\nx\n```' },
        ],
      },
    });
    expect(turn(1).querySelector('details')?.open).toBe(false);
    expect(screen.getByRole('heading', { name: 'Turn 2, tool (find)' })).toBeTruthy();
    expect(turn(2).querySelector('pre')?.textContent).toBe('{\n  "a": {\n    "b": 1\n  }\n}');
    expect(turn(3).querySelector('pre')?.tabIndex).toBe(0);
    await expectAccessible();
  });

  it('says why a conversation cannot be shown', () => {
    setup({ data: { chat: 'hello' } });
    expect(screen.getByText(/cannot be shown/).textContent).toContain('not valid JSON');
    key('j');
    key('4');
  });

  it('leaves out what the project does not ask', () => {
    const bare = { ...schema, dimensions: [], tags: [], markWrongTurn: false, rewrite: false };
    const { last } = setup({ schema: bare });
    expect(screen.queryByRole('button', { name: /Rate turn/ })).toBeNull();
    expect(screen.queryByRole('heading', { name: /^Rate turn/ })).toBeNull();
    expect(screen.queryByLabelText('Where did it go wrong?')).toBeNull();
    key('3');
    expect(last()).toEqual({ turns: [], overall: { overall: 3 } });
  });

  it('stays quick to read with forty turns: one is marked, the others are not drawn again', () => {
    const chat = Array.from({ length: 40 }, (_, i) => ({
      role: i % 2 ? 'assistant' : 'user',
      text: `Text ${i + 1}`,
    }));
    setup({ data: { chat } });
    for (let i = 0; i < 19; i++) key('j');
    expect(document.querySelectorAll('[aria-current]')).toHaveLength(1);
    expect(isCurrent(40)).toBe(true);
    expect(screen.getByText(/Answer 20 of 20 · 0 of 20 rated/)).toBeTruthy();
  });
});
