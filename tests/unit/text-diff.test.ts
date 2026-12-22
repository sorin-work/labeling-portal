import { describe, expect, it } from 'vitest';

import {
  compareTexts,
  describeTextDiff,
  LONG_STRETCH,
  MAX_EDITS,
  MAX_ROWS,
  sameText,
  type LineRow,
} from '~/domain/text-diff';

/** A comparison as text: one line per row, with the sign it is shown with. */
function draw(rows: LineRow[]): string[] {
  return rows.map((row) => {
    switch (row.kind) {
      case 'same':
        return `  ${row.text}`;
      case 'gap':
        return `.. ${row.lines}`;
      case 'removed':
        return `- ${row.text}${row.movedTo ? ` (to ${row.movedTo})` : ''}`;
      case 'added':
        return `+ ${row.text}${row.movedFrom ? ` (from ${row.movedFrom})` : ''}`;
    }
  });
}

/** Puts a full comparison back together, to check that it says the truth. */
function rebuild(rows: LineRow[], side: 'before' | 'after'): string {
  return rows
    .flatMap((row) => {
      if (row.kind === 'gap') throw new Error('lines are missing');
      if (row.kind === 'same') return [row.text];
      return row.kind === (side === 'before' ? 'removed' : 'added') ? [row.text] : [];
    })
    .join('\n');
}

const words = (row: LineRow | undefined) =>
  row && (row.kind === 'added' || row.kind === 'removed') ? (row.words ?? []) : [];

describe('compareTexts', () => {
  it('finds nothing in the same text, whatever its line ends', () => {
    const diff = compareTexts('# Guide\r\n\r\nRead it.\r\n', '# Guide\n\nRead it.');
    expect(diff.rows).toEqual([{ kind: 'gap', lines: 3 }]);
    expect(describeTextDiff(diff)).toBe('The two texts are the same.');
    expect(sameText('a\r\nb', ' a\nb\n')).toBe(true);
    expect(sameText('a\nb', 'a\n\nb')).toBe(false);
  });

  it('starts from and ends in an empty text', () => {
    expect(draw(compareTexts('', 'One\nTwo').rows)).toEqual(['+ One', '+ Two']);
    expect(draw(compareTexts('One', '  \n').rows)).toEqual(['- One']);
    expect(compareTexts('', '').rows).toEqual([]);
  });

  it('shows two lines around a change and says how many it leaves out', () => {
    const before = Array.from({ length: 12 }, (_, i) => `Rule ${i + 1}`).join('\n');
    const diff = compareTexts(before, `${before}\nAsk when unsure`);
    expect(draw(diff.rows)).toEqual(['.. 10', '  Rule 11', '  Rule 12', '+ Ask when unsure']);
    expect(diff.rows.at(-1)).toMatchObject({ kind: 'added', line: 13 });
    expect(describeTextDiff(diff)).toBe('1 line added.');
  });

  it('shows a single line between two changes instead of saying that it is left out', () => {
    const diff = compareTexts('a\nb\nc\nd\ne\nf\ng', 'a!\nb\nc\nd\ne\nf\ng!');
    expect(draw(diff.rows)).toContain('  d');
    expect(diff.rows.some((row) => row.kind === 'gap')).toBe(false);
  });

  it('puts a changed line next to what it became, with the words that changed', () => {
    const diff = compareTexts(
      '- Mark every person\n- Titles are part of the name',
      '- Mark every person\n- Titles are **not** part of the name',
    );
    expect(draw(diff.rows)).toEqual([
      '  - Mark every person',
      '- - Titles are part of the name',
      '+ - Titles are **not** part of the name',
    ]);
    expect(words(diff.rows[1]).map((w) => w.change)).toEqual(['same']);
    expect(words(diff.rows[2]).filter((w) => w.change === 'added')).toEqual([
      { change: 'added', text: '**not** ' },
    ]);
    expect(describeTextDiff(diff)).toBe('1 line changed.');
  });

  it('does not call a line changed when nothing of it is left', () => {
    const diff = compareTexts('Skip blurry pictures.', 'Ask your reviewer first!');
    expect(diff).toMatchObject({ changed: 0, added: 1, removed: 1 });
    expect(words(diff.rows[0])).toEqual([]);
  });

  it('matches several changed lines in order, with the new ones between them', () => {
    const diff = compareTexts(
      'Label the tone of the text.\nIrony counts as negative.',
      'Label the tone of the whole text.\nA question has no tone at all.\nIrony never counts as negative.',
    );
    expect(diff).toMatchObject({ changed: 2, added: 1, removed: 0 });
    expect(draw(diff.rows).map((row) => row[0])).toEqual(['-', '+', '+', '-', '+']);
  });

  it('says where a moved line went and where it came from', () => {
    const diff = compareTexts(
      '# Rules\nRead it twice.\nLabel it.\nHand it in.',
      '# Rules\nLabel it.\nHand it in.\nRead it twice.',
    );
    expect(draw(diff.rows)).toEqual([
      '  # Rules',
      '- Read it twice. (to 4)',
      '  Label it.',
      '  Hand it in.',
      '+ Read it twice. (from 2)',
    ]);
    expect(diff).toMatchObject({ moved: 1, added: 0, removed: 0, changed: 0 });
    expect(describeTextDiff(diff)).toBe('1 line moved.');
  });

  it('pairs a line that is there several times once each, and never empty lines or rules', () => {
    const diff = compareTexts('Same\nSame\n\n---\n1\n2\n3', '1\n2\n3\nSame\n\n---\nSame\nSame');
    // the third "Same" and the rule are new, and the rule went from where it was
    expect(diff).toMatchObject({ moved: 2, added: 2, removed: 1 });
    for (const row of diff.rows) {
      if (row.kind === 'added' && row.movedFrom) expect(row.text).toBe('Same');
    }
  });

  it('says when only spaces or only empty lines changed', () => {
    const indented = compareTexts('- a list item\n- another', '- a list item\n  - another');
    expect(indented.rows.at(-1)).toMatchObject({ kind: 'added', spacing: true });
    expect(words(indented.rows.at(-1))).toEqual([]);
    expect(describeTextDiff(compareTexts('One\nTwo', 'One\n\nTwo'))).toBe(
      'Only empty lines changed.',
    );
  });

  it('cuts long stretches that stayed out of a long line, and keeps every change', () => {
    const long = Array.from({ length: 900 }, (_, i) => `word${i}`).join(' ');
    const diff = compareTexts(`${long} old end ${long}`, `${long} new end ${long}`);
    expect(diff.changed).toBe(1);
    const added = words(diff.rows.at(-1));
    expect(added.filter((w) => w.change === 'cut')).toHaveLength(2);
    expect(added.filter((w) => w.change === 'added')).toEqual([{ change: 'added', text: 'new ' }]);
    const shown = added.map((w) => ('text' in w ? w.text : '')).join('');
    expect(shown.length).toBeLessThan(4 * LONG_STRETCH);
    // what is cut is counted: together it is the line
    const cut = added.reduce((n, w) => n + (w.change === 'cut' ? w.characters : 0), 0);
    expect(cut + shown.length).toBe(`${long} new end ${long}`.length);
  });

  it('gives Markdown and HTML back as the text it is', () => {
    const line = '<img src=x onerror=alert(1)> [here](javascript:alert(1))';
    expect(compareTexts('', line).rows).toEqual([{ kind: 'added', line: 1, text: line }]);
  });

  it('is right for any two texts, and says the fewest changes for a small one', () => {
    let state = 7;
    const random = () => (state = (state * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
    const text = () =>
      Array.from({ length: Math.floor(random() * 9) }, () => 'abcd'[Math.floor(random() * 4)]);
    for (let round = 0; round < 300; round++) {
      const a = text();
      const b = text();
      const diff = compareTexts(a.join('\n'), b.join('\n'));
      const same = a.join() === b.join();
      expect(diff.rows.every((row) => row.kind === 'gap' || row.kind === 'same')).toBe(same);
      if (diff.rows.some((row) => row.kind === 'gap')) continue;
      expect(rebuild(diff.rows, 'before')).toBe(a.join('\n'));
      expect(rebuild(diff.rows, 'after')).toBe(b.join('\n'));
      const kept = diff.rows.filter((row) => row.kind === 'same').length;
      expect(kept).toBe(longestCommon(a, b));
    }
  });

  it('stays quick and small for the longest texts that have nothing in common', () => {
    const many = (word: string) =>
      Array.from({ length: 12_000 }, (_, i) => `${word}${i}`).join('\n');
    const started = performance.now();
    const diff = compareTexts(many('a'), many('b'));
    expect(performance.now() - started).toBeLessThan(3_000);
    expect(diff.coarse).toBe(true);
    expect(diff.moved).toBe(0);
    expect(diff.rows).toHaveLength(MAX_ROWS);
    expect(diff.rest).toBe(24_000 - MAX_ROWS);
  });

  it('still compares line by line just under the limit', () => {
    const half = MAX_EDITS / 2;
    const many = (word: string) => Array.from({ length: half }, (_, i) => `${word}${i}`);
    const diff = compareTexts(
      ['start', ...many('a'), 'middle', 'end'].join('\n'),
      ['start', ...many('b'), 'middle', 'end'].join('\n'),
    );
    expect(diff.coarse).toBe(false);
    expect(diff).toMatchObject({ added: half, removed: half });
  });
});

function longestCommon(a: string[], b: string[]): number {
  const best = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      best[i][j] =
        a[i] === b[j] ? best[i + 1][j + 1] + 1 : Math.max(best[i + 1][j], best[i][j + 1]);
    }
  }
  return best[0][0];
}
