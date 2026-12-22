import { act, fireEvent, render, screen } from '@testing-library/react';
import { hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it, vi } from 'vitest';

import { DEMO_TASKS } from '../../site/app/demo-tasks';
import Home from '../../site/app/routes/home';

import { expectAccessible } from './axe';

const open = () =>
  render(<RouterProvider router={createMemoryRouter([{ path: '/', element: <Home /> }])} />);

describe('the product site', () => {
  it('has no axe violations, whichever task is open', async () => {
    const { container } = open();
    for (const task of DEMO_TASKS) {
      fireEvent.click(screen.getByRole('tab', { name: task.tab }));
      await expectAccessible(container);
    }
  });

  it('shows the answer as it is given, and starts over', () => {
    open();
    fireEvent.click(screen.getByRole('tab', { name: 'A form you build' }));
    const stored = screen.getByLabelText('The answer as JSON');
    expect(stored).toHaveProperty('textContent', 'Nothing yet');

    fireEvent.click(screen.getByRole('radio', { name: /Fix it first/ }));
    expect(stored.textContent).toContain('"verdict": "fix"');
    expect(screen.getByText('What has to be fixed?')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Start over' }));
    expect(stored.textContent).toBe('Nothing yet');
  });

  it('moves between the tasks with the arrow keys', () => {
    open();
    const [first, second] = screen.getAllByRole('tab');
    first.focus();
    fireEvent.keyDown(first, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(second);
    expect(second.getAttribute('aria-selected')).toBe('true');
  });

  it('leaves the keys of the labeling page alone until the demo is used', () => {
    open();
    fireEvent.click(screen.getByRole('tab', { name: 'A form you build' }));
    const stored = screen.getByLabelText('The answer as JSON');
    fireEvent.pointerDown(screen.getByRole('heading', { level: 1 }));
    fireEvent.keyDown(document.body, { key: '2' });
    expect(stored.textContent).toBe('Nothing yet');

    fireEvent.pointerDown(screen.getByText('I ordered two lamps and got one.'));
    fireEvent.keyDown(document.body, { key: '2' });
    expect(stored.textContent).toContain('"verdict": "fix"');
  });

  it('is the same page before and after the scripts run', async () => {
    const page = document.createElement('div');
    page.innerHTML = renderToString(<Home />);
    document.body.append(page);
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const root = hydrateRoot(page, <Home />);
    await act(async () => {});
    expect(error).not.toHaveBeenCalled();
    act(() => root.unmount());
    page.remove();
    error.mockRestore();
  });
});
