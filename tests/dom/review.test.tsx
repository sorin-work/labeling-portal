import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DECISION_PAUSE_MS } from '~/domain/hotkeys';
import ProjectReview from '~/routes/project-review';
import Review from '~/routes/review';

import { expectAccessible } from './axe';
import { KIND_NAMES } from './fixtures';
import { renderPage } from './render';
import { review } from './review-fixture';

type ReviewData = ReturnType<typeof review>;

/** Opens the page and keeps what it posts: the address and the form. */
function open(loaderData: ReviewData | (() => ReviewData), url = '/review/a1') {
  const posted: Array<{ to: string; form: Record<string, string> }> = [];
  renderPage({
    path: '/review/:assignmentId',
    url,
    Component: Review,
    loaderData: typeof loaderData === 'function' ? loaderData : () => loaderData,
    action: async ({ request }) => {
      const { pathname, search } = new URL(request.url);
      const form = Object.fromEntries(await request.formData()) as Record<string, string>;
      posted.push({ to: pathname + search, form });
      return { error: null };
    },
  });
  return posted;
}

const decision = () => screen.findByRole('region', { name: 'Decision' });
const press = (key: string) =>
  act(() => {
    fireEvent.keyDown(document.activeElement ?? document.body, { key });
  });
/** Keys that decide wait until the submission has been on screen a moment. */
const settle = () => {
  const now = Date.now();
  vi.spyOn(Date, 'now').mockReturnValue(now + DECISION_PAUSE_MS + 1);
};

afterEach(() => vi.restoreAllMocks());

describe('the keys of the review page', () => {
  it('approves with "a" and Enter, with the score of a digit', async () => {
    const posted = open(review('ner'));
    await decision();
    settle();
    press('4');
    expect(screen.getByRole<HTMLInputElement>('radio', { name: '4' }).checked).toBe(true);
    press('a');
    expect(screen.getByText(/Press Enter to approve this submission/)).toBe(document.activeElement);
    expect(posted).toEqual([]);
    press('Enter');
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0].form).toMatchObject({ intent: 'approve', qaScore: '4' });
  });

  it('calls the approval off with Escape, and with any other key', async () => {
    const posted = open(review('ner'));
    await decision();
    settle();
    press('a');
    press('Escape');
    expect(screen.queryByText(/Press Enter to approve/)).toBeNull();
    press('a');
    press('c');
    expect(screen.queryByText(/Press Enter to approve/)).toBeNull();
    press('Enter');
    expect(posted).toEqual([]);
  });

  it('goes to the feedback with "s" and to the comparison with "c"', async () => {
    open(review('pairwise'));
    await decision();
    press('s');
    expect(document.activeElement).toBe(screen.getByLabelText(/Feedback for the annotator/));
    act(() => (document.activeElement as HTMLElement).blur());
    press('c');
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Compare' }));
  });

  it('opens the fix with "e", leaves it with Escape, and keeps the comparison in sight', async () => {
    open(review('text_classification'));
    const bar = await decision();
    press('e');
    expect(within(bar).getByRole('button', { name: 'Save fix' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Compare' })).toBeTruthy();
    // the keys belong to the labels now: 2 picks "negative" and is not a score
    press('2');
    expect(within(bar).getByRole<HTMLInputElement>('radio', { name: '2' }).checked).toBe(false);
    press('Escape');
    expect(within(bar).getByRole('button', { name: 'Approve' })).toBeTruthy();
  });

  it('does nothing while the submission is not reserved', async () => {
    const posted = open({ ...review('ner'), hold: null });
    await decision();
    settle();
    for (const key of ['a', 'Enter', 'e', 's', '3']) press(key);
    expect(posted).toEqual([]);
    expect(screen.queryByRole('button', { name: 'Save fix' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Review this submission' })).toBeTruthy();
  });
});

describe('the comparison', () => {
  it('says each difference in words', async () => {
    open(review('text_classification'));
    const list = await screen.findByText('Changed:');
    expect(list.closest('li')!.textContent).toMatch(/Label: positive, was negative/);
  });

  it('names other answers without showing them, and links to them', async () => {
    open({ ...review('ner'), filter: { annotator: 'u1' } }, '/review/a1?annotator=u1');
    const link = await screen.findByRole('link', { name: 'Answer by Bob' });
    const href = new URL(link.getAttribute('href')!, 'http://localhost');
    expect(href.pathname).toBe('/review/a1');
    expect(Object.fromEntries(href.searchParams)).toEqual({
      compare: 'answer:a2',
      annotator: 'u1',
    });
    expect(screen.getByText(/They stay closed until you open one/)).toBeTruthy();
  });

  it('puts focus on its heading when it is opened from an earlier round', async () => {
    open(review('ner'));
    fireEvent.click(await screen.findByRole('link', { name: 'What changed since' }));
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Compare' })),
    );
  });

  it('says when the version of an earlier round was not kept', async () => {
    const data = review('ner');
    open({
      ...data,
      compare: { options: [], open: null },
      history: [{ ...data.history[0], compare: null, versionLost: true }],
    });
    await screen.findByText(/answer of this round was not kept/);
    expect(screen.queryByRole('heading', { name: 'Compare' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'What changed since' })).toBeNull();
  });
});

describe('the queue on the review page', () => {
  it('reserves the submission that is picked and keeps the filters', async () => {
    const posted = open(
      { ...review('ner'), filter: { sample: 'DRAWN' } },
      '/review/a1?sample=DRAWN',
    );
    const strip = await screen.findByRole('region', { name: 'Review queue' });
    expect(within(strip).getByText(/14 waiting with these filters/)).toBeTruthy();
    // the open one and the one somebody has are not buttons
    expect(within(strip).getAllByRole('button')).toHaveLength(1);
    expect(within(strip).getByText('With Rob')).toBeTruthy();
    fireEvent.click(within(strip).getByRole('button', { name: /row-a3/ }));
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toMatchObject({
      to: '/review/a3?sample=DRAWN',
      form: { intent: 'hold' },
    });
  });

  it('asks before it drops feedback that was not sent', async () => {
    const posted = open(review('ner'));
    const ask = vi.spyOn(window, 'confirm').mockReturnValue(false);
    fireEvent.change(await screen.findByLabelText(/Feedback for the annotator/), {
      target: { value: 'The second name' },
    });
    fireEvent.click(screen.getByRole('button', { name: /row-a3/ }));
    expect(ask).toHaveBeenCalledOnce();
    expect(posted).toEqual([]);
  });
});

describe('every state of the page has no axe violations', () => {
  const states: Record<string, Partial<ReviewData>> = {
    'to reserve': { hold: null },
    'reserved by someone else': {
      hold: { reviewer: 'Rob', mine: false, until: new Date('2026-11-20T10:15:00Z') },
    },
    'a spot check': { hold: null, spotCheck: true },
    'own work': { hold: null, ownWork: true },
    'nothing to compare with, no history': {
      compare: { options: [], open: null },
      history: [],
      record: {
        decided: 0,
        approved: 0,
        sentBack: 0,
        fixed: 0,
        avgScore: null,
        usualSeconds: null,
      },
      instructionsHtml: '',
    },
  };
  for (const [name, state] of Object.entries(states)) {
    it(name, async () => {
      open({ ...review('ner'), ...state });
      await decision();
      await expectAccessible();
    });
  }

  for (const kind of KIND_NAMES) {
    it(`a fix, ${kind}`, async () => {
      open(review(kind));
      await decision();
      press('e');
      await screen.findByRole('button', { name: 'Save fix' });
      await expectAccessible();
    });
  }

  it('the queue with its filters', async () => {
    const { facets } = review('ner').queue;
    renderPage({
      path: 'review',
      url: '/projects/p1/review?annotator=u1',
      Component: ProjectReview,
      inProject: true,
      loaderData: {
        canRelease: true,
        flagged: { total: 0, items: [] },
        done: true,
        page: { page: 1, pages: 1, total: 1, skip: 0, take: 25, from: 1, to: 1 },
        filter: { annotator: 'u1' },
        facets,
        pending: [
          {
            id: 'a1',
            heldBy: 'Rob',
            holderId: 'u9',
            annotator: 'Ann Annotator',
            submittedAt: new Date('2026-11-20T10:00:00Z'),
            activeSeconds: 95,
            revised: true,
            why: 'Picked by the sample',
            externalId: 'row-7',
            preview: 'Ada Lovelace was born in London',
          },
        ],
      },
    });
    const link = await screen.findByRole('link', { name: /row-7/ });
    expect(link.getAttribute('href')).toBe('/review/a1?annotator=u1');
    expect(screen.getByText('Revised')).toBeTruthy();
    expect(screen.getByRole<HTMLSelectElement>('combobox', { name: 'Annotator' }).value).toBe('u1');
    await expectAccessible();
  });
});
