import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ImageClassification } from '~/components/labeling/image-classification';
import { PictureUploads } from '~/components/picture-uploads';
import { SCHEMA_TEMPLATES } from '~/domain/task-schema';

import { expectAccessible } from './axe';

const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

afterEach(() => vi.unstubAllGlobals());

describe('a picture this portal keeps', () => {
  const show = (image_url: string, onImageFailed = vi.fn()) => (
    <ImageClassification
      schema={SCHEMA_TEMPLATES.image_classification}
      data={{ image_url }}
      value={null}
      onChange={() => {}}
      onImageFailed={onImageFailed}
    />
  );
  const image = () => screen.getByAltText('The image to classify');

  it('asks once for a new address when the old one has run out', async () => {
    const fetched = vi.fn(async () => reply({ address: '/files/abc?until=2&sig=y' }));
    vi.stubGlobal('fetch', fetched);
    const failed = vi.fn();
    render(show('/files/abc?until=1&sig=x', failed));
    fireEvent.error(image());
    await waitFor(() => expect(image().getAttribute('src')).toBe('/files/abc?until=2&sig=y'));
    expect(fetched).toHaveBeenCalledWith('/files/abc/again');
    expect(failed).not.toHaveBeenCalledWith(true);
    fireEvent.error(image());
    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      expect.stringContaining('a file kept by this portal'),
    );
    expect(fetched).toHaveBeenCalledTimes(1);
    expect(failed).toHaveBeenLastCalledWith(true);
  });

  it('counts as failed when the person may not see it any more', async () => {
    vi.stubGlobal('fetch', async () => reply({ ok: false }, 404));
    render(show('/files/abc?until=1&sig=x'));
    fireEvent.error(image());
    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      expect.stringContaining('The image did not load.'),
    );
  });

  it('stays on screen when the page brings a new address for it, and not for another', () => {
    const { rerender } = render(show('/files/abc?until=1&sig=x'));
    rerender(show('/files/abc?until=2&sig=y'));
    expect(image().getAttribute('src')).toBe('/files/abc?until=1&sig=x');
    rerender(show('/files/def?until=2&sig=y'));
    expect(image().getAttribute('src')).toBe('/files/def?until=2&sig=y');
    rerender(show('https://cdn.example.test/a.jpg'));
    expect(image().getAttribute('src')).toBe('https://cdn.example.test/a.jpg');
  });

  it('is never asked about at another address', () => {
    const fetched = vi.fn();
    vi.stubGlobal('fetch', fetched);
    render(show('https://cdn.example.test/a.jpg'));
    fireEvent.error(image());
    expect(screen.getByRole('alert')).toHaveProperty(
      'textContent',
      expect.stringContaining('https://cdn.example.test/a.jpg'),
    );
    expect(fetched).not.toHaveBeenCalled();
  });
});

describe('sending pictures for an import', () => {
  let sent: FakeRequest[];
  class FakeRequest {
    upload: { onprogress?: (event: { loaded: number }) => void } = {};
    onload?: () => void;
    onerror?: () => void;
    onabort?: () => void;
    status = 0;
    address = '';
    open(_method: string, address: string) {
      this.address = address;
    }
    send() {
      sent.push(this);
    }
    abort() {
      this.onabort?.();
    }
    finish(status = 200) {
      this.status = status;
      act(() => this.onload?.());
    }
  }

  let calls: Array<{ method?: string; body: Record<string, unknown> }>;
  beforeEach(() => {
    sent = [];
    calls = [];
    vi.stubGlobal('XMLHttpRequest', FakeRequest);
    vi.stubGlobal('fetch', async (_url: string, init: { method?: string; body: string }) => {
      const body = JSON.parse(init.body) as Record<string, unknown>;
      calls.push({ method: init.method, body });
      if (body.name === 'large.zip') return reply({ error: 'Larger than 500 MB.' }, 400);
      return reply({ ok: true, id: `id-${calls.length}`, address: `/uploads/${calls.length}` });
    });
  });

  const file = (name: string) => new File(['abc'], name);
  const setup = () => {
    const onBusy = vi.fn();
    const view = render(<PictureUploads projectId="p1" onBusy={onBusy} />);
    const ids = () =>
      view.container.querySelector<HTMLInputElement>('input[name="uploads"]')!.value;
    return { ...view, onBusy, ids, user: userEvent.setup({ applyAccept: false }) };
  };

  it('sends what is chosen, keeps the form waiting, and posts the ids', async () => {
    const { user, ids, onBusy, container } = setup();
    await user.upload(screen.getByLabelText('Pictures'), [file('a.png'), file('b.png')]);
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(onBusy).toHaveBeenLastCalledWith(true);
    expect(screen.getByRole('status')).toHaveProperty(
      'textContent',
      expect.stringContaining('Sending 2 files…'),
    );
    act(() => sent[0].upload.onprogress?.({ loaded: 3 }));
    expect(screen.getByRole<HTMLProgressElement>('progressbar').value).toBe(50);
    await expectAccessible(container);
    sent[0].finish();
    sent[1].finish();
    await waitFor(() => expect(onBusy).toHaveBeenLastCalledWith(false));
    expect(ids()).toBe('id-1 id-2');
    expect(screen.getByRole('status')).toHaveProperty(
      'textContent',
      expect.stringContaining('2 files are there'),
    );
    await expectAccessible(container);
  });

  it('says what could not be sent, and leaves it out', async () => {
    const { user, ids } = setup();
    await user.upload(screen.getByLabelText('Pictures'), [file('large.zip'), file('b.png')]);
    await waitFor(() => expect(sent).toHaveLength(1));
    sent[0].finish(403);
    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      expect.stringContaining('2 files were not sent.'),
    );
    screen.getByText('Larger than 500 MB.');
    expect(ids()).toBe('');
  });

  it('takes a file out again, also while it is on its way', async () => {
    const { user, ids, onBusy } = setup();
    await user.upload(screen.getByLabelText('Pictures'), [file('a.png')]);
    await waitFor(() => expect(sent).toHaveLength(1));
    await user.click(screen.getByRole('button', { name: 'Remove a.png' }));
    await waitFor(() => expect(onBusy).toHaveBeenLastCalledWith(false));
    await waitFor(() => expect(calls.at(-1)).toMatchObject({ method: 'DELETE' }));
    expect(ids()).toBe('');
  });
});
