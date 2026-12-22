import { describe, expect, it } from 'vitest';

import { describeActivity } from '~/domain/activity';
import { toCsvExport, toJsonl, type ExportContext, type ExportTask } from '~/domain/export';
import {
  describeConfirmation,
  describeOlderWork,
  hasNews,
  madeUnder,
  MAX_CHANGE_NOTE,
  mustReadFirst,
  parseInstructionChange,
  readComparison,
} from '~/domain/instructions';
import { parseImport } from '~/domain/import';
import { describeNotification } from '~/domain/notifications';

describe('what a manager says about a change', () => {
  const read = (values: Record<string, string>) => {
    const form = new FormData();
    for (const [name, value] of Object.entries(values)) form.set(name, value);
    return parseInstructionChange(form);
  };

  it('asks nobody to confirm unless the box is ticked', () => {
    expect(read({})).toEqual({ note: '', mustConfirm: false });
    expect(read({ instructionsConfirm: 'on' }).mustConfirm).toBe(true);
  });

  it('keeps the note to one line of the longest length, without cutting a character in two', () => {
    expect(read({ instructionsNote: '  Irony \n counts\tnow ' }).note).toBe('Irony counts now');
    const note = read({ instructionsNote: '😀'.repeat(MAX_CHANGE_NOTE + 5) }).note;
    expect([...note]).toHaveLength(MAX_CHANGE_NOTE);
    expect(note.endsWith('😀')).toBe(true);
  });
});

describe('the wait', () => {
  it('is there only while an asked-for version is newer than what the person confirmed', () => {
    expect(mustReadFirst({ current: 3, required: null, confirmed: null })).toBe(false);
    expect(mustReadFirst({ current: 3, required: 3, confirmed: null })).toBe(true);
    expect(mustReadFirst({ current: 3, required: 3, confirmed: 2 })).toBe(true);
    expect(mustReadFirst({ current: 3, required: 3, confirmed: 3 })).toBe(false);
    expect(mustReadFirst({ current: null, required: null, confirmed: null })).toBe(false);
  });

  it('is not lifted and not started again by a typo fixed later', () => {
    expect(mustReadFirst({ current: 4, required: 3, confirmed: 2 })).toBe(true);
    expect(mustReadFirst({ current: 4, required: 3, confirmed: 3 })).toBe(false);
    // the later version contains the change
    expect(mustReadFirst({ current: 4, required: 3, confirmed: 4 })).toBe(false);
  });
});

describe('the version a submission was made under', () => {
  it('is the one of the claim, until it was handed in again', () => {
    expect(madeUnder({ atClaim: 1, atHandIn: 2, revised: false })).toBe(1);
    expect(madeUnder({ atClaim: 1, atHandIn: 2, revised: true })).toBe(2);
    expect(madeUnder({ atClaim: null, atHandIn: null, revised: true })).toBeNull();
    // claimed before versions were kept
    expect(madeUnder({ atClaim: null, atHandIn: 2, revised: false })).toBe(2);
  });

  it('is told to a reviewer only when it is older', () => {
    const say = (atClaim: number | null, atHandIn: number | null, current: number | null) =>
      describeOlderWork({ atClaim, atHandIn, revised: false }, current);
    expect(say(3, 3, 3)).toBeNull();
    expect(say(null, null, 3)).toBeNull();
    expect(say(1, 1, null)).toBeNull();
    expect(say(1, 1, 3)).toBe('Made under version 1. The instructions are at version 3 now.');
    expect(say(2, 3, 3)).toContain('Claimed under version 2. Version 3 came before');
    expect(say(1, 2, 3)).toContain('handed in under version 2');
  });
});

describe('the notice on the labeling pages', () => {
  const none = { changedAt: null, handedInAt: null };
  it('compares the current version with what the person knows', () => {
    const standing = { current: 3, required: null, confirmed: null };
    expect(hasNews(standing, 2, none)).toBe(true);
    expect(hasNews(standing, 3, none)).toBe(false);
    expect(hasNews({ ...standing, confirmed: 3 }, 1, none)).toBe(false);
    expect(hasNews({ ...standing, confirmed: 2 }, 1, none)).toBe(true);
  });

  it('goes by the dates when no version is known', () => {
    const early = new Date('2026-01-01');
    const late = new Date('2026-01-02');
    const standing = { current: 2, required: null, confirmed: null };
    expect(hasNews(standing, null, { changedAt: late, handedInAt: early })).toBe(true);
    expect(hasNews(standing, null, { changedAt: early, handedInAt: late })).toBe(false);
    expect(hasNews(standing, null, { changedAt: late, handedInAt: null })).toBe(false);
  });
});

describe('the comparison an address asks for', () => {
  const read = (query: string, newest: number | null = 4) =>
    readComparison(new URLSearchParams(query), newest);
  it('is put in order, and refused when a version does not exist', () => {
    expect(read('from=1&to=3')).toEqual({ from: 1, to: 3 });
    expect(read('from=3&to=1')).toEqual({ from: 1, to: 3 });
    expect(read('from=2&to=2')).toEqual({ from: 2, to: 2 });
    for (const bad of [
      '',
      'from=1',
      'from=0&to=1',
      'from=1&to=5',
      'from=1.5&to=2',
      'from=a&to=2',
    ]) {
      expect(read(bad)).toBeNull();
    }
    expect(read('from=1&to=1', null)).toBeNull();
  });
});

describe('the sentences', () => {
  it('say who confirmed what', () => {
    const say = (confirmed: number | null) =>
      describeConfirmation({ current: 4, required: 4, confirmed });
    expect(say(4)).toBe('Confirmed version 4');
    expect(say(2)).toBe('Confirmed version 2, not 4');
    expect(say(null)).toBe('Has not confirmed version 4');
  });

  it('name the confirmation in the audit trail and the notice, and only then', () => {
    const changes = { instructions: [7, 19] };
    expect(
      describeActivity('project.settings', { changes, instructionsVersion: 2, mustConfirm: true }),
    ).toContain('. Annotators have to confirm version 2 of the instructions');
    expect(
      describeActivity('project.settings', { changes, instructionsVersion: 2, mustConfirm: false }),
    ).not.toContain('confirm');
    expect(describeActivity('project.instructions_lifted', {})).toContain('stopped asking');
    const notice = { actorName: 'Pat', projectName: 'Reviews' };
    expect(describeNotification('project.instructions', notice)).toBe(
      'Pat changed the instructions of “Reviews”.',
    );
    expect(describeNotification('project.instructions', { ...notice, mustConfirm: true })).toBe(
      'Pat changed the instructions of “Reviews”. Read and confirm them before your next task.',
    );
  });
});

describe('versions in an export', () => {
  const task: ExportTask = {
    id: 't1',
    externalId: 'ext-1',
    batch: 'March',
    status: 'COMPLETE',
    agreement: 1,
    data: { text: 'Fine' },
    consensus: { labels: ['good'] },
    annotations: [
      {
        annotator: 'ann_1',
        answer: { labels: ['good'] },
        reviewStatus: 'APPROVED',
        qaScore: null,
        activeSeconds: 4,
        submittedAt: '2026-03-01T10:00:00.000Z',
        versions: { claimed: 1, handedIn: 2 },
      },
    ],
  };
  const context: ExportContext = {
    schema: {
      kind: 'text_classification',
      textField: 'text',
      labels: ['good', 'bad'],
      multiple: false,
    },
    projectName: 'Reviews',
    now: new Date('2026-03-02'),
  };

  it('are the last two CSV columns when asked for, empty on the consensus row', () => {
    const plain = toCsvExport(context.schema, [task]).trimEnd().split(/\r?\n/);
    const full = toCsvExport(context.schema, [task], true).trimEnd().split(/\r?\n/);
    expect(full).toEqual([
      `${plain[0]},claimed_under_version,handed_in_under_version`,
      `${plain[1]},1,2`,
      `${plain[2]},,`,
    ]);
    const parsed = parseImport(full.join('\n'), 'CSV', context.schema);
    expect(parsed.rows).toHaveLength(1);
  });

  it('are two fields of an annotation in JSON Lines, and only when asked for', () => {
    const [line] = toJsonl(context.schema, [task]).trim().split('\n');
    expect(JSON.parse(line).annotations[0]).toMatchObject({
      claimed_under_version: 1,
      handed_in_under_version: 2,
    });
    const [annotation] = task.annotations;
    const without = { ...task, annotations: [{ ...annotation, versions: undefined }] };
    expect(toJsonl(context.schema, [without])).not.toContain('under_version');
  });
});
