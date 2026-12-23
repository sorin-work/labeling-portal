import { describe, expect, it } from 'vitest';

import { formSchema, MAX_CHOICES, MAX_COMPONENTS } from '~/domain/form-schema';
import {
  addChoices,
  addComponent,
  boxLabels,
  canMoveSection,
  changeType,
  componentName,
  COMPONENTS,
  conditionSources,
  conditionValues,
  describeCondition,
  draftProblems,
  duplicateComponent,
  freshId,
  groupEnd,
  hasRoom,
  idFrom,
  mainCandidates,
  moveChoice,
  moveComponent,
  moveItem,
  moveSection,
  movedTo,
  pastedNames,
  placeOf,
  previewSchema,
  putBack,
  problemAt,
  readDraft,
  removeChoice,
  removeComponent,
  renameComponent,
  setChoiceLabel,
  setChoiceValue,
  setCondition,
  setLabel,
  setMainInput,
  updateComponent,
  writeBoxLabels,
  type BoxLabel,
  type DraftOf,
  valueFrom,
  writeDraft,
  type DraftComponent,
  type FormDraft,
  type Renamed,
} from '~/domain/task-builder';
import { SCHEMA_TEMPLATES } from '~/domain/task-schema';

const EMPTY: FormDraft = { kind: 'form', components: [] };

/** Answer, a question about it, and a comment that waits for "no". */
const form = (): FormDraft => ({
  kind: 'form',
  mainInput: 'correct',
  components: [
    { type: 'field', id: 'answer', field: 'answer' },
    { type: 'yes_no', id: 'correct', label: 'Correct' },
    {
      type: 'single_choice',
      id: 'tone',
      label: 'Tone',
      choices: [
        { value: 'polite', label: 'Polite' },
        { value: 'rude', label: 'Rude' },
      ],
    },
    {
      type: 'long_text',
      id: 'why',
      label: 'Why',
      showWhen: { input: 'correct', equals: false },
    },
    {
      type: 'short_text',
      id: 'quote',
      label: 'Quote',
      showWhen: { input: 'tone', equals: 'rude' },
    },
  ],
});

const ids = (draft: FormDraft) => draft.components.map((c) => c.id);
const at = (draft: FormDraft, id: string): DraftComponent =>
  draft.components.find((c) => c.id === id)!;
const ok = (renamed: Renamed) => {
  if (!renamed.ok) throw new Error(renamed.error);
  return renamed.draft;
};
const frozen = <T>(value: T): T => {
  if (value && typeof value === 'object') Object.values(Object.freeze(value)).forEach(frozen);
  return value;
};

describe('reading and writing drafts', () => {
  it('reads every template and writes it back the same', () => {
    for (const template of Object.values(SCHEMA_TEMPLATES)) {
      const read = readDraft(JSON.stringify(template));
      expect(read.ok && JSON.parse(writeDraft(read.draft))).toEqual(template);
      expect(read.ok && draftProblems(read.draft)).toEqual([]);
    }
  });

  it('opens what is only unfinished, and says what is missing', () => {
    const read = readDraft('{"kind":"form"}');
    expect(read).toEqual({ ok: true, draft: { kind: 'form', components: [] } });
    const labels = readDraft('{"kind":"text_classification","textField":"text","labels":["a",""]}');
    expect(labels.ok && problemAt(draftProblems(labels.draft), ['labels', 1])).toBe(
      'Labels cannot be empty',
    );
  });

  it('keeps properties it does not know', () => {
    const json = '{"kind":"bbox","imageField":"image","labels":["car"],"note":"from a script"}';
    const read = readDraft(json);
    expect(read.ok && JSON.parse(writeDraft(read.draft))).toEqual(JSON.parse(json));
  });

  it('says why it cannot show a text', () => {
    const reason = (json: string) => {
      const read = readDraft(json);
      return read.ok ? null : read.reason;
    };
    expect(reason('{"kind": "form",')).toMatch(/^This is not valid JSON: /);
    expect(reason('{"kind":"audio"}')).toBe('kind: no labeling kind of this name');
    expect(reason('[]')).toBe('The schema has to be one JSON object');
    expect(reason('{"kind":"form","components":[{"type":"slider","id":"x"}]}')).toBe(
      'components.0.type: no component of this type',
    );
    expect(reason('{"kind":"ner","entities":"PERSON"}')).toMatch(/^entities: /);
  });

  it('finds problems by their path', () => {
    const problems = draftProblems({
      kind: 'form',
      components: [{ type: 'yes_no', id: 'a', label: '' }],
    });
    expect(problemAt(problems, ['components', 0, 'label'])).toBe('Inputs need a label');
    expect(problemAt(problems, ['components', 0])).toBeUndefined();
    expect(problemAt(problems, ['components', 0], true)).toBe('Inputs need a label');
    expect(problemAt(problems, ['components', 1], true)).toBeUndefined();
  });
});

describe('lists', () => {
  it('moves items to a place and stays inside the list', () => {
    expect(moveItem(['a', 'b', 'c'], 0, 2)).toEqual(['b', 'c', 'a']);
    expect(moveItem(['a', 'b', 'c'], 2, 0)).toEqual(['c', 'a', 'b']);
    expect(moveItem(['a', 'b', 'c'], 1, 9)).toEqual(['a', 'c', 'b']);
    expect(moveItem(['a', 'b'], 5, 0)).toEqual(['a', 'b']);
    expect(movedTo('spam', 1, 3)).toBe('Moved “spam” to place 2 of 3.');
  });

  it('splits a pasted column', () => {
    expect(pastedNames('car\r\n person \n\nCar\nbus')).toEqual(['car', 'person', 'bus']);
    expect(pastedNames('one, two')).toEqual(['one, two']);
  });
});

describe('ids', () => {
  it('are made from what was typed and are always allowed', () => {
    expect(idFrom('Is it correct?', 'x')).toBe('is_it_correct');
    expect(idFrom('Qualité générale', 'x')).toBe('qualite_generale');
    expect(idFrom('3 best parts', 'x')).toBe('q_3_best_parts');
    expect(idFrom('质量', 'rating')).toBe('rating');
    expect(idFrom('constructor', 'x')).toBe('q_constructor');
    for (const label of ['a'.repeat(200), '__proto__', '- - -', 'Ünïcode 12']) {
      const draft = ok(renameComponent(form(), 0, idFrom(label, 'x')));
      expect(draftProblems(draft)).toEqual([]);
    }
  });

  it('keep letters of any script in stored values', () => {
    expect(valueFrom('Very good!')).toBe('very_good');
    expect(valueFrom('好')).toBe('好');
    expect(valueFrom('???')).toBe('choice');
  });

  it('count up when they are taken', () => {
    expect(freshId('tone', [])).toBe('tone');
    expect(freshId('tone', ['Tone'])).toBe('tone_2');
    expect(freshId('tone_2', ['tone', 'tone_2'])).toBe('tone_3');
    expect(freshId('x'.repeat(64), ['x'.repeat(64)]).length).toBeLessThanOrEqual(64);
  });
});

describe('adding components', () => {
  it('adds every type of the palette as a valid component', () => {
    let draft = EMPTY;
    for (const { type } of COMPONENTS) draft = addComponent(draft, type, 99).draft;
    expect(draft.components.map((c) => c.type)).toEqual(COMPONENTS.map((c) => c.type));
    expect(formSchema.safeParse(draft).success).toBe(true);
  });

  it('puts it at the place, picks it and says so', () => {
    const edit = addComponent(form(), 'yes_no', 1);
    expect(ids(edit.draft)).toEqual(['answer', 'yes_or_no', 'correct', 'tone', 'why', 'quote']);
    expect(edit.picked).toBe(1);
    expect(edit.said).toBe('Added Yes or no at place 2 of 6.');
    expect(ids(addComponent(edit.draft, 'yes_no', 6).draft)[6]).toBe('yes_or_no_2');
  });

  it('stops at the limit', () => {
    let draft = EMPTY;
    for (let i = 0; i < MAX_COMPONENTS; i += 1) draft = addComponent(draft, 'heading', i).draft;
    expect(hasRoom(draft)).toBe(false);
    const edit = addComponent(draft, 'heading', 0);
    expect(edit.draft).toBe(draft);
    expect(edit.said).toMatch(/at most 60/);
    expect(duplicateComponent(draft, 0).draft).toBe(draft);
    expect(draftProblems(addComponent(draft, 'heading', 0).draft)).toHaveLength(1); // no input
  });
});

describe('moving components', () => {
  it('moves one and says the new place', () => {
    const edit = moveComponent(form(), 0, 2);
    expect(ids(edit.draft)).toEqual(['correct', 'tone', 'answer', 'why', 'quote']);
    expect(edit).toMatchObject({ picked: 2, said: 'Moved “answer” to place 3 of 5.' });
  });

  it('does nothing past the ends', () => {
    const draft = form();
    expect(moveComponent(draft, 0, -1)).toEqual({ draft, picked: 0, said: '' });
    expect(moveComponent(draft, 4, 5).draft).toBe(draft);
    expect(moveComponent(draft, 9, 0)).toEqual({ draft, picked: null, said: '' });
  });

  it('keeps a condition that comes too early and reports it', () => {
    const { draft } = moveComponent(form(), 3, 0);
    expect(draft.components[0].showWhen).toEqual({ input: 'correct', equals: false });
    expect(problemAt(draftProblems(draft), ['components', 0])).toBe(
      'why depends on correct, which is not an earlier input',
    );
  });
});

describe('sections', () => {
  const sections = (): FormDraft => ({
    kind: 'form',
    components: [
      { type: 'heading', id: 'top', text: 'Top' },
      { type: 'section', id: 's1', title: 'One' },
      { type: 'yes_no', id: 'q1', label: 'Q1' },
      { type: 'short_text', id: 'c1', label: 'C1', showWhen: { input: 'q1', equals: true } },
      { type: 'section', id: 's2', title: 'Two' },
      { type: 'rating', id: 'r1', label: 'R1', showWhen: { input: 'q1', equals: true } },
      { type: 'section', id: 's3' },
    ],
  });

  it('know what is in them', () => {
    const { components } = sections();
    expect(groupEnd(components, 1)).toBe(4);
    expect(groupEnd(components, 2)).toBe(3);
    expect(groupEnd(components, 6)).toBe(7);
    expect(placeOf(components, 0)).toBe('place 1 of 7');
    expect(placeOf(components, 3)).toBe('place 4 of 7, in the section “One”');
    expect(placeOf(components, 4)).toBe('place 5 of 7');
    expect(componentName(components[6])).toBe('Section');
  });

  it('move with everything in them', () => {
    const down = moveSection(sections(), 1, 1);
    expect(ids(down.draft)).toEqual(['top', 's2', 'r1', 's1', 'q1', 'c1', 's3']);
    expect(down.picked).toBe(3);
    expect(down.said).toBe('Moved the section “One” and 2 components in it to place 4 of 7.');
    const up = moveSection(down.draft, 3, -1);
    expect(up.draft).toEqual(sections());
  });

  it('do not take in what stands above the first section', () => {
    expect(canMoveSection(sections(), 1, -1)).toBe(false);
    expect(canMoveSection(sections(), 6, 1)).toBe(false);
    expect(canMoveSection(sections(), 6, -1)).toBe(true);
    expect(canMoveSection(sections(), 2, 1)).toBe(false);
    const draft = sections();
    expect(moveSection(draft, 1, -1).draft).toBe(draft);
  });

  it('are copied with their content, and inner conditions wait for the copy', () => {
    const { draft, picked, said } = duplicateComponent(sections(), 1);
    expect(ids(draft)).toEqual(['top', 's1', 'q1', 'c1', 's1_2', 'q1_2', 'c1_2', 's2', 'r1', 's3']);
    expect(picked).toBe(4);
    expect(said).toMatch(/^Duplicated “One” and 2 components in it/);
    expect(at(draft, 'c1_2').showWhen?.input).toBe('q1_2');
    expect(draftProblems(draft)).toEqual([]);
  });

  it('leave their content on the page when they are removed', () => {
    const { draft } = removeComponent(sections(), 4);
    expect(ids(draft)).toEqual(['top', 's1', 'q1', 'c1', 'r1', 's3']);
  });
});

describe('duplicating', () => {
  it('puts a copy with a new id after the component', () => {
    const edit = duplicateComponent(form(), 3);
    expect(ids(edit.draft)).toEqual(['answer', 'correct', 'tone', 'why', 'why_2', 'quote']);
    expect(edit.picked).toBe(4);
    expect(edit.said).toBe('Duplicated “Why”. The copy is at place 5 of 6.');
    // it still waits for the question the original waits for
    expect(edit.draft.components[4].showWhen).toEqual({ input: 'correct', equals: false });
    expect(draftProblems(edit.draft)).toEqual([]);
  });

  it('shares nothing with the original', () => {
    const { draft } = duplicateComponent(form(), 2);
    const changed = setChoiceLabel(draft, 3, 0, 'Kind', true);
    expect(at(changed, 'tone')).toMatchObject({ choices: [{ value: 'polite' }, {}] });
  });
});

describe('removing', () => {
  it('frees what waited for the input and says so', () => {
    const edit = removeComponent(form(), 1);
    expect(ids(edit.draft)).toEqual(['answer', 'tone', 'why', 'quote']);
    expect(at(edit.draft, 'why').showWhen).toBeUndefined();
    expect(at(edit.draft, 'quote').showWhen).toBeDefined();
    expect(edit.draft.mainInput).toBeUndefined();
    expect(edit.said).toBe(
      'Removed “Correct”, 4 components left. “Why” waited for it and is always shown now. The form has no main question any more.',
    );
    expect(draftProblems(edit.draft)).toEqual([]);
  });

  it('picks the next component, the last one, or nothing', () => {
    expect(removeComponent(form(), 0).picked).toBe(0);
    expect(removeComponent(form(), 4).picked).toBe(3);
    const one = addComponent(EMPTY, 'note', 0).draft;
    expect(removeComponent(one, 0)).toMatchObject({ picked: null, draft: EMPTY });
  });

  it('leaves problems that were there before', () => {
    const draft = form();
    draft.components[3].showWhen = { input: 'gone', equals: 'x' };
    expect(at(removeComponent(draft, 0).draft, 'why').showWhen?.input).toBe('gone');
  });
});

describe('putting back', () => {
  it('brings a removed component back to its place', () => {
    const saved = form();
    const { draft } = removeComponent(saved, 2);
    const edit = putBack(draft, saved, 'tone');
    expect(edit.draft).toEqual(saved);
    expect(edit).toMatchObject({ picked: 2, said: 'Put back “Tone” at place 3 of 5.' });
    // with the condition and the main question it took along
    expect(putBack(removeComponent(saved, 1).draft, saved, 'correct').draft).toEqual(saved);
    expect(putBack(EMPTY, saved, 'quote').picked).toBe(0);
    expect(putBack(draft, saved, 'nobody').draft).toBe(draft);
  });
});

describe('renaming', () => {
  it('changes the conditions and the main question with the id', () => {
    const draft = ok(renameComponent(form(), 1, ' is_right '));
    expect(draft.mainInput).toBe('is_right');
    expect(at(draft, 'why').showWhen).toEqual({ input: 'is_right', equals: false });
    expect(at(draft, 'quote').showWhen?.input).toBe('tone');
    expect(draftProblems(draft)).toEqual([]);
  });

  it('refuses an id that is taken or not allowed', () => {
    expect(renameComponent(form(), 1, 'Tone')).toEqual({
      ok: false,
      error: 'Another component has the id Tone',
    });
    expect(renameComponent(form(), 1, '1st')).toMatchObject({ ok: false });
    expect(renameComponent(form(), 1, 'constructor')).toMatchObject({ ok: false });
    expect(renameComponent(form(), 1, 'Correct')).toMatchObject({ ok: true }); // its own
  });

  it('leaves references alone while two components share the id', () => {
    const draft = form();
    draft.components[2].id = 'correct';
    const next = ok(renameComponent(draft, 2, 'tone'));
    expect(at(next, 'why').showWhen?.input).toBe('correct');
    expect(next.mainInput).toBe('correct');
  });

  it('lets an id follow its question until somebody chose it', () => {
    let draft = addComponent(form(), 'rating', 5).draft;
    expect(draft.components[5].id).toBe('rating');
    for (const label of ['T', 'To', 'Ton', 'Tone', 'Tone of voice']) {
      draft = setLabel(draft, 5, label, true);
      expect(draftProblems(draft)).toEqual([]);
    }
    expect(draft.components[5].id).toBe('tone_of_voice');
    // through an empty label and back
    draft = setLabel(setLabel(draft, 5, '', true), 5, 'Overall', true);
    expect(draft.components[5].id).toBe('overall');
    draft = ok(renameComponent(draft, 5, 'score'));
    expect(setLabel(draft, 5, 'Final score', true).components[5].id).toBe('score');
  });

  it('keeps the id when it may not follow', () => {
    const draft = setLabel(form(), 1, 'Right?', false);
    expect(draft.components[1]).toMatchObject({ id: 'correct', label: 'Right?' });
  });

  it('follows with the references', () => {
    const draft = setLabel(form(), 1, 'Right', true);
    expect(at(draft, 'why').showWhen?.input).toBe('right');
    expect(draft.mainInput).toBe('right');
  });
});

describe('choices', () => {
  it('are added after a place, with values of their own, up to the limit', () => {
    const draft = addChoices(form(), 2, 1, ['Neutral', 'polite']);
    expect(at(draft, 'tone')).toMatchObject({
      choices: [
        { value: 'polite' },
        { value: 'neutral', label: 'Neutral' },
        { value: 'polite_2', label: 'polite' },
        { value: 'rude' },
      ],
    });
    const many = addChoices(
      form(),
      2,
      2,
      Array.from({ length: 80 }, (_, i) => `c${i}`),
    );
    expect(at(many, 'tone')).toHaveProperty('choices.length', MAX_CHOICES);
    expect(draftProblems(many)).toEqual([]);
  });

  it('keep a stored value in step with the label only when asked', () => {
    const followed = setChoiceLabel(form(), 2, 1, 'Impolite', true);
    expect(at(followed, 'tone')).toMatchObject({ choices: [{}, { value: 'impolite' }] });
    expect(at(followed, 'quote').showWhen?.equals).toBe('impolite');
    const kept = setChoiceLabel(form(), 2, 1, 'Impolite', false);
    expect(at(kept, 'tone')).toMatchObject({ choices: [{}, { value: 'rude', label: 'Impolite' }] });
  });

  it('can be given a value, which conditions follow', () => {
    const draft = ok(setChoiceValue(form(), 2, 1, 'R'));
    expect(at(draft, 'quote').showWhen?.equals).toBe('R');
    expect(setChoiceValue(form(), 2, 1, 'POLITE')).toMatchObject({ ok: false });
    expect(setChoiceValue(form(), 2, 1, '  ')).toMatchObject({ ok: false });
  });

  it('free what waited for them when they go', () => {
    const edit = removeChoice(addChoices(form(), 2, 2, ['Flat']), 2, 1);
    expect(at(edit.draft, 'quote').showWhen).toBeUndefined();
    expect(edit.said).toBe('Removed “Rude”. “Quote” waited for it and is always shown now.');
    expect(at(moveChoice(form(), 2, 1, 0), 'tone')).toMatchObject({
      choices: [{ value: 'rude' }, { value: 'polite' }],
    });
  });
});

describe('changing the type of a question', () => {
  it('keeps what both types have', () => {
    const edit = changeType(form(), 2, 'multi_choice');
    expect(edit.draft.components[2]).toEqual({ ...form().components[2], type: 'multi_choice' });
    expect(edit.said).toBe('“Tone” is Multiple choice now.');
    expect(draftProblems(edit.draft)).toEqual([]);
  });

  it('drops the main question when it can no longer be one', () => {
    const draft = setMainInput(form(), 'tone');
    expect(changeType(draft, 2, 'multi_choice').draft.mainInput).toBeUndefined();
  });

  it('refuses types that have nothing in common', () => {
    const draft = form();
    expect(changeType(draft, 2, 'rating').draft).toBe(draft);
  });
});

describe('conditions', () => {
  it('can only wait for earlier inputs with a fixed set of answers', () => {
    expect(conditionSources(form(), 4).map((c) => c.id)).toEqual(['correct', 'tone']);
    expect(conditionSources(form(), 1)).toEqual([]);
  });

  it('start with the first answer, and can be taken away', () => {
    const waiting = setCondition(form(), 3, 'tone');
    expect(at(waiting, 'why').showWhen).toEqual({ input: 'tone', equals: 'polite' });
    expect(draftProblems(waiting)).toEqual([]);
    expect(at(setCondition(waiting, 3, null), 'why')).not.toHaveProperty('showWhen');
    // an input further down cannot be waited for
    expect(at(setCondition(form(), 2, 'why'), 'tone').showWhen).toBeUndefined();
  });

  it('are put in words', () => {
    const draft = form();
    expect(describeCondition(draft, { input: 'correct', equals: false })).toBe('“Correct” is No');
    expect(describeCondition(draft, { input: 'tone', equals: 'rude' })).toBe('“Tone” is Rude');
    expect(describeCondition(draft, { input: 'gone', equals: 3 })).toBe('gone is 3');
    expect(conditionValues({ type: 'rating', id: 'r', label: 'R', max: 3 })).toHaveLength(3);
    expect(conditionValues({ type: 'number', id: 'n', label: 'N' })).toBeNull();
  });
});

describe('the main question', () => {
  it('is a single choice or a yes/no question', () => {
    expect(mainCandidates(form()).map((c) => c.id)).toEqual(['correct', 'tone']);
    expect(setMainInput(form(), null)).not.toHaveProperty('mainInput');
  });
});

describe('the preview', () => {
  it('leaves out what is not right yet and shows the rest', () => {
    const draft = form();
    draft.components[2] = { type: 'yes_no', id: 'tone', label: '' };
    const shown = previewSchema(draft);
    expect(shown).toMatchObject({ kind: 'form' });
    expect(shown && 'components' in shown && shown.components.map((c) => c.id)).toEqual([
      'answer',
      'correct',
      'why',
      'quote',
    ]);
    // "Quote" waited for the question that is left out: it is shown always
    expect(shown && 'components' in shown && shown.components[3].showWhen).toBeUndefined();
  });

  it('has nothing to show for an empty page or a broken schema', () => {
    expect(previewSchema(EMPTY)).toBeNull();
    expect(previewSchema({ ...SCHEMA_TEMPLATES.ner, entities: [] })).toBeNull();
    expect(previewSchema(SCHEMA_TEMPLATES.ner)).toEqual(SCHEMA_TEMPLATES.ner);
  });
});

it('no edit changes the draft it was given', () => {
  const draft = frozen(form());
  addComponent(draft, 'note', 0);
  moveComponent(draft, 0, 4);
  duplicateComponent(draft, 2);
  removeComponent(draft, 1);
  renameComponent(draft, 1, 'x');
  setLabel(draft, 1, 'x', true);
  updateComponent(draft, 1, { hint: undefined });
  addChoices(draft, 2, 0);
  setChoiceLabel(draft, 2, 0, 'x', true);
  setChoiceValue(draft, 2, 0, 'x');
  removeChoice(draft, 2, 1);
  moveChoice(draft, 2, 0, 1);
  changeType(draft, 2, 'multi_choice');
  setCondition(draft, 3, 'tone');
  setMainInput(draft, null);
  expect(draft).toEqual(form());
});

describe('box labels with their attributes', () => {
  const hidden = { key: 'hidden', label: 'Hidden', type: 'yes_no' } as const;
  const plate = { key: 'plate', label: 'Plate', type: 'short_text' } as const;
  const draft: DraftOf<'bbox'> = {
    kind: 'bbox',
    imageField: 'image',
    labels: ['car', 'person'],
    attributes: { car: [hidden, plate], person: [hidden] },
  };
  const write = (rows: BoxLabel[], from = draft) => ({ ...from, ...writeBoxLabels(from, rows) });
  const rename = (from: DraftOf<'bbox'>, index: number, name: string) =>
    write(
      boxLabels(from).map((row, i) => (i === index ? { ...row, name } : row)),
      from,
    );

  it('go where their label goes', () => {
    expect(rename(draft, 0, 'cars').attributes).toEqual({
      cars: [hidden, plate],
      person: [hidden],
    });
    const moved = write(moveItem(boxLabels(draft), 0, 1));
    expect(moved.labels).toEqual(['person', 'car']);
    expect(moved.attributes).toEqual(draft.attributes);
    expect(write(boxLabels(draft).slice(1)).attributes).toEqual({ person: [hidden] });
  });

  it('are not mixed up while a new name passes through one that exists', () => {
    // "person" typed on the way to "personnel"
    let typed = draft;
    for (const name of ['person', 'personn', 'personnel']) typed = rename(typed, 0, name);
    expect(typed.labels).toEqual(['personnel', 'person']);
    expect(typed.attributes).toEqual({ personnel: [hidden, plate], person: [hidden] });
    // the same the other way round, and for a label that has none
    typed = rename(rename(draft, 1, 'car'), 1, 'cart');
    expect(typed.attributes).toEqual({ car: [hidden, plate], cart: [hidden] });
    typed = { ...draft, attributes: { person: [hidden] } };
    typed = rename(rename(typed, 0, 'person'), 0, 'persona');
    expect(typed.attributes).toEqual({ person: [hidden] });
  });

  it('leave no property behind when there are none', () => {
    expect(write([{ name: 'car' }, { name: 'person', attributes: [] }]).attributes).toBeUndefined();
  });

  it('of a label that is not there are kept for the problem to be seen', () => {
    const odd = { ...draft, attributes: { ...draft.attributes, bus: [hidden] } };
    expect(rename(odd, 0, 'cars').attributes).toEqual({
      cars: [hidden, plate],
      person: [hidden],
      bus: [hidden],
    });
  });

  it('of an unknown type keep the builder shut', () => {
    const read = (attributes: unknown) =>
      readDraft(JSON.stringify({ kind: 'bbox', labels: ['car'], attributes }));
    expect(read({ car: [hidden] }).ok).toBe(true);
    expect(read({ car: [{ ...hidden, type: 'colour' }] }).ok).toBe(false);
    expect(read({ car: 'hidden' }).ok).toBe(false);
  });
});
