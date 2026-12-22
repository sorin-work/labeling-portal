import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { KIND_TO_ENUM, type SchemaKind } from '~/domain/task-schema';
import {
  canSplit,
  chooseLayout,
  describeLayout,
  parseLayoutChoice,
  parseProjectLayout,
  shownLayout,
  WORK_LAYOUTS,
} from '~/domain/work-layout';

const choice = (values: Record<string, string>) => {
  const form = new FormData();
  const all = { kind: 'ner', layout: '', textSize: 'NORMAL', density: 'COMFORTABLE', ...values };
  for (const [key, value] of Object.entries(all)) form.set(key, value);
  return form;
};

describe('which layout wins', () => {
  it.each([
    // project, locked, personal, result
    ['WIDE', true, 'FOCUS', 'WIDE'],
    ['STANDARD', true, 'FOCUS', 'STANDARD'],
    ['WIDE', false, 'FOCUS', 'FOCUS'],
    ['WIDE', false, 'STANDARD', 'STANDARD'],
    ['WIDE', false, null, 'WIDE'],
    [null, false, null, 'STANDARD'],
    [null, true, 'SPLIT', 'STANDARD'],
    // values from another version count as not set
    ['MOSAIC', false, null, 'STANDARD'],
    ['WIDE', false, 'MOSAIC', 'WIDE'],
  ] as const)('project %s, locked %s, own %s: %s', (projectLayout, locked, personal, result) => {
    expect(chooseLayout({ projectLayout, locked, personal })).toBe(result);
  });

  it('splits every kind of today, and shows a kind without two sides as standard', () => {
    for (const kind of Object.keys(KIND_TO_ENUM) as SchemaKind[]) {
      expect(shownLayout('SPLIT', kind)).toBe(canSplit(kind) ? 'SPLIT' : 'STANDARD');
      for (const layout of WORK_LAYOUTS) expect(describeLayout(layout, kind)).toMatch(/\.$/);
    }
    for (const kind of [
      'text_classification',
      'image_classification',
      'ner',
      'pairwise',
      'bbox',
      'conversation',
    ]) {
      expect(canSplit(kind), kind).toBe(true);
    }
    expect(shownLayout('SPLIT', 'something_new')).toBe('STANDARD');
    expect(describeLayout('SPLIT', 'something_new')).toMatch(/looks like the standard layout/);
    expect(shownLayout('WIDE', 'something_new')).toBe('WIDE');
    expect(canSplit('toString')).toBe(false);
  });

  it('says of entities and boxes that the source stays the place to work in', () => {
    expect(describeLayout('SPLIT', 'ner')).toMatch(/mark the text itself/);
    expect(describeLayout('SPLIT', 'bbox')).toMatch(/draw on the picture itself/);
  });
});

describe('reading the forms', () => {
  it('reads a choice with and without a layout', () => {
    expect(parseLayoutChoice(choice({ layout: 'SPLIT', textSize: 'LARGE' }))).toEqual({
      ok: true,
      value: {
        kind: 'NER',
        choice: { layout: 'SPLIT', textSize: 'LARGE', density: 'COMFORTABLE' },
      },
    });
    const none = parseLayoutChoice(choice({}));
    expect(none.ok && none.value.choice.layout).toBeNull();
  });

  it('refuses what it does not know', () => {
    const unknown: Array<Record<string, string>> = [
      { kind: 'poem' },
      { kind: 'toString' },
      { layout: 'MOSAIC' },
      { textSize: '' },
      { density: 'NONE' },
    ];
    for (const bad of unknown) {
      expect(parseLayoutChoice(choice(bad)).ok, JSON.stringify(bad)).toBe(false);
    }
  });

  it('takes a project form without a layout as standard', () => {
    expect(parseProjectLayout(null)).toEqual({ ok: true, value: 'STANDARD' });
    expect(parseProjectLayout('WIDE')).toEqual({ ok: true, value: 'WIDE' });
    expect(parseProjectLayout('mosaic').ok).toBe(false);
  });
});

describe('the stylesheet', () => {
  it('never shows the parts of the page in another order than Tab takes', () => {
    const css = readFileSync('app/app.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(css).toContain('.work-view');
    expect(css).not.toMatch(/(^|[\s;{])order\s*:/);
    // `relative` alone moves nothing; with an offset it would
    expect(css).not.toMatch(/-reverse|\bdense\b|direction\s*:\s*rtl|float\s*:/);
    expect(css).not.toMatch(
      /position\s*:(?!\s*relative;)|(^|[\s;{])(top|right|bottom|left|inset)\s*:/,
    );
    expect(css).not.toMatch(/grid-(area|row|template-areas)\s*:/);
  });
});
