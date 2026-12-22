import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { CommentText } from '~/components/comment-panel';
import {
  anchorChange,
  anchorChoices,
  COMMENT_EDIT_MINUTES,
  commentParts,
  cut,
  describeAnchor,
  editRefusal,
  findMentions,
  isCommentKey,
  matchNames,
  MAX_COMMENT_LENGTH,
  mayResolve,
  maySeeGold,
  maySeeThread,
  mentionQuery,
  parseAnchor,
  parseCommentBody,
  readAnchor,
  threadScope,
  type Anchor,
  type Viewer,
} from '~/domain/comments';
import { SCHEMA_TEMPLATES } from '~/domain/task-schema';

const viewer = (more: Partial<Viewer> = {}): Viewer => ({
  userId: 'ana',
  orgId: 'org',
  manages: false,
  reviews: false,
  onProject: true,
  ...more,
});
const annotator = viewer();
const reviewer = viewer({ userId: 'rafael', reviews: true });
const manager = viewer({ userId: 'priya', reviews: true, manages: true, onProject: false });
const project = (status = 'ACTIVE', orgId = 'org') => ({ orgId, status });

describe('who sees a thread', () => {
  it('shows an annotator only the threads on their own work', () => {
    expect(threadScope(annotator, project())).toBe('own');
    expect(maySeeThread(annotator, project(), { ownerId: 'ana' })).toBe(true);
    expect(maySeeThread(annotator, project(), { ownerId: 'ben' })).toBe(false);
    // a thread on the task itself is for reviewers and managers
    expect(maySeeThread(annotator, project(), { ownerId: null })).toBe(false);
  });

  it('shows reviewers and managers every thread', () => {
    for (const ownerId of ['ana', 'ben', null]) {
      expect(maySeeThread(reviewer, project(), { ownerId })).toBe(true);
      expect(maySeeThread(manager, project(), { ownerId })).toBe(true);
    }
  });

  it('goes by the project as its pages do: members only, while it is open', () => {
    const gone = viewer({ onProject: false });
    expect(maySeeThread(gone, project(), { ownerId: 'ana' })).toBe(false);
    expect(threadScope(viewer({ ...reviewer, onProject: false }), project())).toBe('none');
    for (const status of ['DRAFT', 'ARCHIVED']) {
      expect(threadScope(annotator, project(status))).toBe('none');
      expect(threadScope(reviewer, project(status))).toBe('none');
      expect(threadScope(manager, project(status))).toBe('all');
    }
    expect(threadScope(annotator, project('PAUSED'))).toBe('own');
  });

  it('shows nobody another organisation, whatever their role', () => {
    for (const someone of [annotator, reviewer, manager]) {
      expect(threadScope(someone, project('ACTIVE', 'other'))).toBe('none');
      expect(maySeeThread(someone, project('ACTIVE', 'other'), { ownerId: 'ana' })).toBe(false);
    }
  });

  it('tells nobody about gold on their own work, an admin who labels included', () => {
    expect(maySeeGold(annotator, project(), { ownerId: 'ana' })).toBe(false);
    expect(maySeeGold(manager, project(), { ownerId: 'priya' })).toBe(false);
    expect(maySeeGold(manager, project(), { ownerId: 'ana' })).toBe(true);
    expect(maySeeGold(reviewer, project(), { ownerId: null })).toBe(true);
  });

  it('lets an annotator resolve what they asked, not what a reviewer told them', () => {
    const own = { ownerId: 'ana' };
    expect(mayResolve(annotator, project(), { ...own, openedById: 'ana' })).toBe(true);
    expect(mayResolve(annotator, project(), { ...own, openedById: 'rafael' })).toBe(false);
    expect(mayResolve(annotator, project(), { ownerId: 'ben', openedById: 'ana' })).toBe(false);
    expect(mayResolve(reviewer, project(), { ...own, openedById: 'ana' })).toBe(true);
  });
});

describe('changing a comment', () => {
  const written = new Date('2026-12-01T10:00:00Z');
  const comment = { authorId: 'ana', createdAt: written, removedAt: null };
  const after = (minutes: number) => new Date(written.getTime() + minutes * 60_000);

  it('is for its author, for a short while, and not once it was removed', () => {
    expect(editRefusal(comment, 'ana', after(COMMENT_EDIT_MINUTES - 1))).toBeNull();
    expect(editRefusal(comment, 'ana', after(COMMENT_EDIT_MINUTES))).toBe('too_late');
    expect(editRefusal(comment, 'priya', after(1))).toBe('not_author');
    expect(editRefusal({ ...comment, removedAt: after(1) }, 'ana', after(2))).toBe('removed');
  });
});

describe('the text of a comment', () => {
  it('is trimmed, has a length and holds no control or direction marks', () => {
    expect(parseCommentBody('  a\r\nb\u0000\u202ec  ')).toEqual({ ok: true, body: 'a\nbc' });
    expect(parseCommentBody(' \n ').ok).toBe(false);
    expect(parseCommentBody(null).ok).toBe(false);
    expect(parseCommentBody('x'.repeat(MAX_COMMENT_LENGTH)).ok).toBe(true);
    expect(parseCommentBody('x'.repeat(MAX_COMMENT_LENGTH + 1)).ok).toBe(false);
  });

  it('links web addresses and nothing else', () => {
    const kinds = (body: string) =>
      commentParts(body, [])
        .filter((p) => p.kind === 'link')
        .map((p) => p.text);
    expect(kinds('see https://example.com/a?b=1#c, then (http://example.com/x_(y)).')).toEqual([
      'https://example.com/a?b=1#c',
      'http://example.com/x_(y)',
    ]);
    expect(
      kinds('javascript:alert(1) data:text/html,x //example.com ftp://example.com https://'),
    ).toEqual([]);
    // the pieces put together are the comment again, character for character
    const body = 'a @Ana https://example.com/@Ana. <b>x</b>\n@no';
    expect(
      commentParts(body, ['Ana'])
        .map((p) => p.text)
        .join(''),
    ).toBe(body);
  });

  it('is shown as text, with links that carry no reference back', () => {
    const html = renderToString(
      createElement(CommentText, {
        body: '<img src=x onerror=alert(1)> https://example.com/"onmouseover="x <script>',
        mentions: [],
      }),
    );
    expect(html).not.toMatch(/<img|<script/);
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).toContain('href="https://example.com/"');
    expect(html).toContain('rel="noopener noreferrer nofollow"');
  });
});

describe('mentions', () => {
  const people = [
    { id: '1', name: 'Ana Lindqvist' },
    { id: '2', name: 'Rafael Costa' },
    { id: '3', name: 'Rafael Costa Lima' },
    { id: '4', name: 'Priya Natarajan' },
  ];

  it('find whole names, the longest one that fits, in any case', () => {
    expect(findMentions('@rafael costa lima, see @Ana Lindqvist’s note', people)).toEqual({
      mentions: [
        { id: '3', text: 'rafael costa lima' },
        { id: '1', text: 'Ana Lindqvist' },
      ],
      unknown: [],
    });
    expect(findMentions('@Rafael Costa: ok', people).mentions.map((m) => m.id)).toEqual(['2']);
  });

  it('take a first name when only one person has it', () => {
    expect(findMentions('@priya ok?', people).mentions).toEqual([{ id: '4', text: 'priya' }]);
    expect(findMentions('@Rafael ok?', people)).toEqual({ mentions: [], unknown: ['Rafael'] });
  });

  it('mean both people of the same name, and name each person once', () => {
    const twins = [
      { id: 'a', name: 'Sam Lee' },
      { id: 'b', name: 'Sam Lee' },
    ];
    expect(findMentions('@Sam Lee and again @Sam Lee', twins).mentions.map((m) => m.id)).toEqual([
      'a',
      'b',
    ]);
  });

  it('are not mail addresses, package names, parts of a link or longer words', () => {
    const body = 'ana@Ana.example x/@Ana https://example.com/@Ana @Anastasia';
    expect(findMentions(body, people)).toEqual({ mentions: [], unknown: ['Anastasia'] });
  });

  it('read a name nobody has and one that may not see the thread the same', () => {
    expect(findMentions('@Ben Okafor and @Nobody', people).unknown).toEqual(['Ben', 'Nobody']);
  });

  it('offer the names that fit what is typed after the @', () => {
    expect(mentionQuery('ask @Raf', 8)).toEqual({ start: 4, query: 'Raf' });
    expect(mentionQuery('ask @', 5)).toEqual({ start: 4, query: '' });
    expect(mentionQuery('mail ann@Raf', 12)).toBeNull();
    expect(mentionQuery('ask @Raf now please', 19)).toBeNull();
    expect(matchNames(people, 'cos').map((p) => p.name)).toEqual([
      'Rafael Costa',
      'Rafael Costa Lima',
    ]);
    expect(matchNames(people, 'Priya Natarajan')).toEqual([]);
  });
});

describe('keys of a post', () => {
  it('are long enough to be one of a kind and nothing odd', () => {
    expect(isCommentKey('0123456789abcdef')).toBe(true);
    for (const bad of ['short', 'x'.repeat(65), '0123456789abcde\u0000', null, 7]) {
      expect(isCommentKey(bad)).toBe(false);
    }
  });
});

describe('what a thread points at', () => {
  const { ner, bbox, text_classification } = SCHEMA_TEMPLATES;
  const row = { id: 'row-1', text: 'Ada Lovelace lived in London.', source: 'news' };
  const read = (schema: Parameters<typeof parseAnchor>[0], input: unknown, data: object = row) =>
    parseAnchor(schema, data as Record<string, unknown>, JSON.stringify(input));

  it('takes the quoted words from the row, not from the page', () => {
    const span = read(ner, { on: 'span', start: 0, end: 12, label: 'PERSON', quote: 'forged' });
    expect(span).toEqual({
      ok: true,
      anchor: {
        on: 'span',
        field: 'text',
        start: 0,
        end: 12,
        label: 'PERSON',
        quote: 'Ada Lovelace',
      },
    });
    expect(span.ok && describeAnchor(span.anchor)).toBe('PERSON “Ada Lovelace”');
    const field = read(text_classification, { on: 'field', field: 'source' });
    expect(field.ok && describeAnchor(field.anchor)).toBe('source: “news”');
    expect(parseAnchor(ner, row, '')).toEqual({ ok: true, anchor: { on: 'task' } });
  });

  it('refuses what is not there, and the id column reads as not there', () => {
    const refused = [
      read(ner, { on: 'field', field: 'nope' }),
      read(ner, { on: 'field', field: 'id' }),
      read(ner, { on: 'field', field: 'constructor' }),
      read(ner, { on: 'span', start: 0, end: 99, label: 'PERSON' }),
      read(ner, { on: 'span', start: 3, end: 3, label: 'PERSON' }),
      read(ner, { on: 'span', start: 0, end: 3, label: 'ANIMAL' }),
      read(text_classification, { on: 'span', start: 0, end: 3, label: 'positive' }),
      read(bbox, { on: 'box', x: -1, y: 0, w: 5, h: 5, label: 'car' }),
      read(bbox, { on: 'box', x: 1, y: 0, w: 5, h: '5', label: 'car' }),
      read(ner, { on: 'moon' }),
      read(ner, null),
      parseAnchor(ner, row, '{'),
    ];
    expect(new Set(refused.map((r) => JSON.stringify(r))).size).toBe(1);
    expect(refused[0].ok).toBe(false);
  });

  it('says when the span is gone, moved or has another type now', () => {
    const anchor: Anchor = {
      on: 'span',
      field: 'text',
      start: 0,
      end: 12,
      label: 'PERSON',
      quote: 'Ada Lovelace',
    };
    const now = (...spans: Array<{ start: number; end: number; label: string }>) =>
      anchorChange(anchor, row, { spans });
    expect(now({ start: 0, end: 12, label: 'PERSON' })).toBeNull();
    expect(now({ start: 0, end: 12, label: 'ORG' })).toContain('this is now ORG “Ada Lovelace”');
    expect(now({ start: 4, end: 12, label: 'PERSON' })).toContain('this is now PERSON “Lovelace”');
    expect(now({ start: 22, end: 28, label: 'LOCATION' })).toContain('not marked any more');
    // no answer to compare with is no change
    expect(anchorChange(anchor, row, null)).toBeNull();
  });

  it('says when the box is gone, moved or has another label now', () => {
    const anchor: Anchor = { on: 'box', x: 10, y: 10, w: 40, h: 20, label: 'car' };
    const now = (...boxes: Array<{ x: number; y: number; w: number; h: number; label: string }>) =>
      anchorChange(anchor, {}, { boxes, imageWidth: 100, imageHeight: 100 });
    expect(describeAnchor(anchor)).toBe('car box at 10, 10 (40 × 20)');
    expect(now({ x: 10, y: 10, w: 40, h: 20, label: 'car' })).toBeNull();
    expect(now({ x: 12, y: 10, w: 40, h: 20, label: 'car' })).toContain('car box at 12, 10');
    expect(now({ x: 10, y: 10, w: 40, h: 20, label: 'person' })).toContain('person box');
    expect(now({ x: 70, y: 70, w: 20, h: 20, label: 'car' })).toContain('not there any more');
  });

  it('offers the fields without the id, and what the answer marks', () => {
    const choices = anchorChoices(ner, row, { spans: [{ start: 22, end: 28, label: 'LOCATION' }] });
    expect(choices.fields.map((c) => c.label)).toEqual(['text', 'source']);
    expect(choices.marks.map((c) => c.label)).toEqual(['LOCATION “London”']);
    // what is offered is what the server takes
    for (const choice of [...choices.fields, ...choices.marks]) {
      expect(parseAnchor(ner, row, choice.value).ok).toBe(true);
    }
    expect(anchorChoices(bbox, { image_url: '/a.png' }, null).marks).toEqual([]);
  });

  it('reads a stored anchor it does not know as the whole task', () => {
    expect(readAnchor(null)).toEqual({ on: 'task' });
    expect(readAnchor({ on: 'polygon' })).toEqual({ on: 'task' });
    expect(cut(`${'a'.repeat(9)}😀bbb`, 11)).toBe(`${'a'.repeat(9)}…`);
  });
});
