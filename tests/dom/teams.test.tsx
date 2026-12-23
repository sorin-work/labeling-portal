import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import ImportPage, { type loader as importLoader } from '~/routes/batch-new';
import Members, { type loader as membersLoader } from '~/routes/project-members';
import Teams, { type loader as teamsLoader } from '~/routes/teams';

import { expectAccessible } from './axe';
import { renderPage } from './render';

const teams: Awaited<ReturnType<typeof teamsLoader>> = {
  teams: [
    {
      id: 't1',
      name: 'Nurses',
      members: [
        { id: 'u1', name: 'Ann', labels: true },
        { id: 'u2', name: 'Rae', labels: false },
      ],
      batches: [{ id: 'b1', name: 'Ward notes', project: { id: 'p1', name: 'Reviews' } }],
    },
    { id: 't2', name: 'Drivers', members: [], batches: [] },
  ],
  people: [
    { id: 'u1', name: 'Ann' },
    { id: 'u3', name: 'Ben' },
  ],
};

describe('teams', () => {
  it('can be read and used without a mouse, and names every button', async () => {
    const posted: string[] = [];
    renderPage({
      path: '/teams',
      url: '/teams',
      Component: Teams,
      loaderData: teams,
      action: async ({ request }) => {
        posted.push(new URLSearchParams([...(await request.formData())] as never).toString());
        return { message: 'Took Ann out.' };
      },
    });
    const nurses = await screen.findByRole('list', { name: 'People in Nurses' });
    expect(within(nurses).getByText('does not label')).toBeTruthy();
    await expectAccessible();
    screen.getByRole('button', { name: 'Take Ann out of Nurses' }).focus();
    await userEvent.setup().keyboard('{Enter}');
    await waitFor(() => expect(posted).toEqual(['teamId=t1&userId=u1&intent=take-out']));
    expect((await screen.findByText('Took Ann out.')).getAttribute('role')).toBe('status');
  });

  it('has a page for an organisation without any', async () => {
    renderPage({
      path: '/teams',
      url: '/teams',
      Component: Teams,
      loaderData: { teams: [], people: [] },
    });
    await screen.findByText('No teams yet');
    await expectAccessible();
  });
});

describe('who a batch is for', () => {
  const data: Awaited<ReturnType<typeof importLoader>> = {
    projectId: 'p1',
    fields: ['text'],
    about: null,
    models: { a: 'model_a', b: 'model_b' },
    takesFiles: false,
    audience: {
      teams: [{ id: 't1', name: 'Nurses', people: 3, onProject: 1 }],
      tags: [{ tag: 'french', people: 2 }],
      people: [
        { id: 'u1', name: 'Ann', onProject: true },
        { id: 'u2', name: 'Ben', onProject: false },
      ],
    },
    compared: null,
  };

  it('is everyone until "Only" is picked, and then what is ticked', async () => {
    const user = userEvent.setup();
    renderPage({
      path: '/projects/:projectId/batches/new',
      url: '/projects/p1/batches/new',
      Component: ImportPage,
      loaderData: data,
      inProject: true,
    });
    const everyone = await screen.findByRole('radio', { name: 'Everyone on the project' });
    expect((everyone as HTMLInputElement).checked).toBe(true);
    expect(screen.queryByRole('checkbox', { name: /Nurses/ })).toBeNull();
    await user.click(screen.getByRole('radio', { name: /^Only certain/ }));
    await user.click(screen.getByRole('checkbox', { name: 'Nurses 3 people, 1 on this project' }));
    await user.click(screen.getByRole('checkbox', { name: 'french 2 people' }));
    await expectAccessible();
    const sent = new FormData(everyone.closest('form')!);
    expect([sent.get('audience'), sent.get('audienceTeam'), sent.get('audienceTag')]).toEqual([
      'chosen',
      't1',
      'french',
    ]);
    // back to everyone: nothing ticked goes along
    await user.click(everyone);
    expect(new FormData(everyone.closest('form')!).get('audienceTeam')).toBeNull();
  });
});

describe('tags on the Members tab', () => {
  it('are shown, and changed in a labelled field', async () => {
    const data: Awaited<ReturnType<typeof membersLoader>> = {
      projectId: 'p1',
      clients: { open: true, mayExport: false, clients: [], candidates: [] },
      practice: {
        practised: 3,
        hard: [{ id: 'x1', position: 2, tried: 3, wrong: 2 }],
      },
      qualificationRequired: false,
      members: [
        {
          id: 'm1',
          userId: 'u1',
          name: 'Ann',
          email: 'ann@example.test',
          role: 'ANNOTATOR',
          addedAt: new Date('2026-12-01'),
          tags: ['french', 'medical'],
          qualifiedAt: null,
          practice: 'Practised 2 of 3, 1 right at once',
          reading: null,
          held: false,
          lastSubmittedAt: null,
          attempts: 0,
          bestScore: null,
        },
      ],
      candidates: [],
    };
    renderPage({
      path: '/projects/:projectId/members',
      url: '/projects/p1/members',
      Component: Members,
      loaderData: data,
      inProject: true,
    });
    await userEvent.setup().click(await screen.findByText(/^Change tags/));
    const field = screen.getByLabelText('Tags of Ann, with commas between them');
    expect((field as HTMLInputElement).value).toBe('french, medical');
    await expectAccessible();
  });
});
