import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { data } from 'react-router';
import { describe, expect, it } from 'vitest';

import { HONEST_REASONS, SIGN_TITLES } from '~/domain/work-signs';
import ProjectAnnotator, { type loader } from '~/routes/project-annotator';

import { expectAccessible } from './axe';
import { renderPage } from './render';

type Page = Awaited<ReturnType<typeof loader>>;
type Signs = NonNullable<Page['signs']>;

const at = new Date('2026-12-20T10:00:00Z');
const open: Signs['open'] = [
  {
    id: 's1',
    title: SIGN_TITLES.LABELS,
    sentence: 'Bob answered “spam” on 90 of 100 tasks (90%). On the same tasks, others did so 40%.',
    honest: HONEST_REASONS.LABELS,
    other: null,
    foundAt: at,
    evidence: 90,
  },
  {
    id: 's2',
    title: SIGN_TITLES.PAIR,
    sentence: 'Bob and Cleo both did 90 tasks with a known answer.',
    honest: HONEST_REASONS.PAIR,
    other: { id: 'u3', name: 'Cleo' },
    foundAt: at,
    evidence: 1,
  },
];
const page: Page = {
  projectId: 'p1',
  annotator: { id: 'u2', name: 'Bob', email: 'bob@example.test' },
  page: { page: 1, pageSize: 50, pageCount: 1, total: 0, skip: 0, take: 50 },
  work: [],
};
const show = (more: Partial<Page>, action?: (args: { request: Request }) => unknown) =>
  renderPage({
    path: 'annotators/:userId',
    url: '/projects/p1/annotators/u2',
    Component: ProjectAnnotator,
    loaderData: { ...page, ...more },
    action,
    inProject: true,
  });

describe('signs of careless work on a person’s page', () => {
  it('says what was seen, that it is no proof, and what can be done', async () => {
    const { container } = show({ signs: { open, decided: [], reviewAllAt: at } });
    const section = await screen.findByRole('region', { name: 'Signs to look at' });
    expect(section.textContent).toContain('It is no proof that anybody was careless');
    expect(section.textContent).toContain('no pay is held and nobody is taken off');
    expect(section.textContent).toContain('All of their work goes to a reviewer since');
    const [first, second] = within(section).getAllByRole('listitem');
    expect(first.textContent).toContain(HONEST_REASONS.LABELS);
    expect(
      within(first)
        .getByRole('link', { name: /Look at the 90 tasks/ })
        .getAttribute('href'),
    ).toBe('/projects/p1/annotators/u2?sign=s1');
    expect(
      within(second).getByRole('link', { name: 'The work of Cleo' }).getAttribute('href'),
    ).toBe('/projects/p1/annotators/u3');
    // every button says which sign it is about
    const names = within(section)
      .getAllByRole('button')
      .map((b) => b.getAttribute('aria-label'));
    expect(new Set(names).size).toBe(4);
    await expectAccessible(container);
  });

  it('keeps what was typed and says what is wrong with it', async () => {
    const user = userEvent.setup();
    const { container } = show({ signs: { open, decided: [], reviewAllAt: null } }, async () =>
      data({ signId: 's1', error: 'Say why you put this sign aside.', reason: '   ' }, 400),
    );
    const [box, other] = await screen.findAllByLabelText(/Why is it nothing/);
    await user.type(box, 'x');
    await user.click(screen.getByRole('button', { name: `Put aside “${SIGN_TITLES.LABELS}”` }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe('Say why you put this sign aside.');
    expect(box.getAttribute('aria-describedby')).toContain(alert.id);
    expect(box.getAttribute('aria-invalid')).toBe('true');
    expect(other.getAttribute('aria-invalid')).toBeNull();
    await expectAccessible(container);
  });

  it('shows earlier decisions with their reason, and nothing at all to who gets no signs', async () => {
    const decided: Signs['decided'] = [
      {
        ...open[0],
        reviews: false,
        reason: 'Only spam in that batch',
        decidedAt: at,
        decidedByName: 'Pat',
      },
    ];
    const first = show({ signs: { open: [], decided, reviewAllAt: null } });
    await screen.findByText(/Only spam in that batch/);
    first.unmount();

    show({});
    await screen.findByText('No work in this project yet');
    expect(document.body.textContent).not.toMatch(/signs? to look|careless/i);
  });

  it('leads back from the tasks behind a sign to all work', async () => {
    show({
      signs: { open, decided: [], reviewAllAt: null },
      behind: { title: SIGN_TITLES.LABELS, tasks: 3 },
    });
    expect((await screen.findByRole('link', { name: 'Show all work' })).getAttribute('href')).toBe(
      '/projects/p1/annotators/u2',
    );
    expect(screen.queryByRole('region', { name: 'Signs to look at' })).toBeNull();
    expect(document.body.textContent).toContain('Only the 0 tasks behind');
  });
});
