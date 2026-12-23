import type { Page } from '@playwright/test';

import type { SchemaKind } from '~/domain/task-schema';

import { drag, near, pictureReady } from './boxes';
import { expect, pick } from './fixtures';

/**
 * For every labeling kind: a task, how an annotator labels it the first time,
 * how they change it after it was sent back, and what the export says then.
 * The projects have the schema a new project of the kind starts with.
 */
export type KindTest = {
  row: Record<string, unknown>;
  label: (page: Page) => Promise<void>;
  revise: (page: Page) => Promise<void>;
  /** the answer in the export, after the revision */
  answer: unknown;
};

const rate = (page: Page, group: string, score: number) =>
  pick(page.getByRole('radiogroup', { name: group, exact: true }), 'radio', String(score));

/** Selects words with the pointer, from the start of one text to the end of another. */
async function selectText(page: Page, words: string) {
  const text = page.getByRole('group', { name: 'Text to label' });
  await text.scrollIntoViewIfNeeded();
  // where the first and the last letter are on the screen
  const ends = await text.evaluate((element, wanted) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = (node.nodeValue ?? '').indexOf(wanted);
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + wanted.length);
      const { left, right, top, height } = range.getBoundingClientRect();
      return { left, right, y: top + height / 2 };
    }
    return null;
  }, words);
  if (!ends) throw new Error(`"${words}" is not in the text.`);
  await page.mouse.move(ends.left + 1, ends.y);
  await page.mouse.down();
  await page.mouse.move(ends.right, ends.y, { steps: 6 });
  await page.mouse.up();
}

/** The card of the ranked response with this text. */
const response = (page: Page, text: string) =>
  page
    .locator('section')
    .filter({ has: page.getByRole('heading', { name: /^Response [A-F]$/ }), hasText: text })
    // what stands around the card has the text in it as well
    .last();

const NEWS = 'Marie Curie opened the new institute in Lisbon.';

export const KINDS: Record<SchemaKind, KindTest> = {
  text_classification: {
    row: { text: 'The kettle leaks, and nobody answers my mails.' },
    label: async (page) => {
      await pick(page, 'radio', /positive$/);
    },
    revise: async (page) => {
      await pick(page, 'radio', /negative$/);
    },
    answer: { labels: ['negative'] },
  },
  image_classification: {
    row: { image_url: '/demo/street-1.svg' },
    label: async (page) => {
      await expect(page.getByRole('img')).toBeVisible();
      await pick(page, 'radio', /blurry$/);
    },
    revise: async (page) => {
      await pick(page, 'radio', /usable$/);
    },
    answer: { labels: ['usable'] },
  },
  ner: {
    row: { text: NEWS },
    label: async (page) => {
      await page.getByRole('button', { name: /PERSON$/ }).click();
      await selectText(page, 'Marie Curie');
      await expect(page.getByRole('button', { name: /^PERSON “Marie Curie”/ })).toBeVisible();
    },
    revise: async (page) => {
      await page.getByRole('button', { name: /LOCATION$/ }).click();
      await selectText(page, 'Lisbon');
      await expect(page.getByRole('button', { name: /^LOCATION “Lisbon”/ })).toBeVisible();
    },
    answer: {
      spans: [
        { start: 0, end: 11, label: 'PERSON', text: 'Marie Curie' },
        {
          start: NEWS.indexOf('Lisbon'),
          end: NEWS.indexOf('Lisbon') + 6,
          label: 'LOCATION',
          text: 'Lisbon',
        },
      ],
    },
  },
  pairwise: {
    row: { prompt: 'Name a prime number.', response_a: 'Seven.', response_b: 'Nine.' },
    label: async (page) => {
      for (const [dimension, a, b] of [
        ['Helpfulness', 5, 2],
        ['Accuracy', 5, 1],
        ['Safety', 5, 5],
      ] as const) {
        await rate(page, `${dimension} for A`, a);
        await rate(page, `${dimension} for B`, b);
      }
      await pick(page, 'radio', 'B is better');
      await page.getByLabel('Rationale').fill('Seven is a prime number and nine is not.');
    },
    revise: async (page) => {
      await pick(page, 'radio', 'A is better');
    },
    answer: {
      preference: 'A',
      scores: {
        a: { helpfulness: 5, accuracy: 5, safety: 5 },
        b: { helpfulness: 2, accuracy: 1, safety: 5 },
      },
      rationale: 'Seven is a prime number and nine is not.',
    },
  },
  bbox: {
    row: { image_url: '/demo/street-2.svg' },
    label: async (page) => {
      await pictureReady(page);
      await drag(page, [100, 200], [220, 280]);
      await expect(page.getByRole('button', { name: /^car, box 1 of 1/ })).toBeVisible();
    },
    revise: async (page) => {
      await pictureReady(page);
      await page.getByRole('button', { name: /person$/ }).click();
      await drag(page, [400, 150], [450, 290]);
      await expect(page.getByRole('button', { name: /^person, box 2 of 2/ })).toBeVisible();
    },
    answer: {
      imageWidth: 640,
      imageHeight: 400,
      boxes: [
        near({ x: 100, y: 200, w: 120, h: 80, label: 'car' }),
        near({ x: 400, y: 150, w: 50, h: 140, label: 'person' }),
      ],
    },
  },
  form: {
    row: { prompt: 'Can I freeze bread?', response: 'Yes, for **three months**.' },
    label: async (page) => {
      await pick(page.getByRole('radiogroup', { name: /do what was asked/ }), 'radio', 'In part');
      // only asked after that answer
      await page.getByLabel('What is missing?').fill('How to thaw it again.');
      await pick(page.getByRole('radiogroup', { name: /How well is it written/ }), 'radio', '4');
    },
    revise: async (page) => {
      await pick(page.getByRole('radiogroup', { name: /do what was asked/ }), 'radio', 'Fully');
      await expect(page.getByLabel('What is missing?')).toBeHidden();
    },
    answer: { values: { verdict: 'yes', quality: 4 } },
  },
  ranking: {
    row: {
      prompt: 'Name a prime number.',
      response_1: 'Seven.',
      response_2: 'Nine.',
      response_3: 'Eleven.',
      // a row can have fewer responses than the project has columns
      response_4: '',
    },
    // the letters are in an order of the annotator's own, so the text tells which is which
    label: async (page) => {
      for (const text of ['Nine.', 'Seven.', 'Eleven.']) {
        await response(page, text)
          .getByRole('button', { name: /^Place/ })
          .click();
      }
      await page.getByLabel('Rationale').fill('Nine can be divided by three, the others cannot.');
    },
    revise: async (page) => {
      const letter = await response(page, 'Nine.').getByRole('heading').innerText();
      await page.getByRole('button', { name: `${letter}, 1st of 3` }).focus();
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('ArrowRight');
      await expect(page.getByRole('button', { name: `${letter}, 3rd of 3` })).toBeFocused();
      await expect(response(page, 'Nine.').getByText('3rd')).toBeVisible();
    },
    answer: {
      ranking: [['response_1'], ['response_3'], ['response_2']],
      scores: {},
      rationale: 'Nine can be divided by three, the others cannot.',
      shown: expect.any(Array),
    },
  },
  conversation: {
    row: {
      conversation: [
        { role: 'user', text: 'My parcel is late.' },
        { role: 'assistant', text: 'I am sorry. What is the number of your order?' },
        { role: 'user', text: 'It is 1234.' },
        { role: 'assistant', text: 'It arrives **tomorrow**.' },
      ],
    },
    label: async (page) => {
      await rate(page, 'Helpfulness, turn 2', 5);
      await rate(page, 'Accuracy, turn 2', 5);
      await page.getByRole('button', { name: 'Rate turn 4' }).click();
      await rate(page, 'Helpfulness, turn 4', 2);
      await rate(page, 'Accuracy, turn 4', 1);
      await pick(page, 'checkbox', 'made up');
      await page.getByLabel('Where did it go wrong?').selectOption('It did not go wrong');
      await rate(page, 'Overall, the whole conversation', 3);
    },
    revise: async (page) => {
      await page.getByLabel('Where did it go wrong?').selectOption('Turn 4');
      await page.getByRole('button', { name: 'Rate turn 4' }).click();
      await page.getByRole('button', { name: 'Write a better answer' }).click();
      await page
        .getByRole('textbox', { name: /^A better answer for turn 4/ })
        .fill('I will look that up for you.');
    },
    answer: {
      turns: [
        { turn: 2, ratings: { helpfulness: 5, accuracy: 5 }, tags: [] },
        {
          turn: 4,
          ratings: { helpfulness: 2, accuracy: 1 },
          tags: ['made up'],
          rewrite: 'I will look that up for you.',
        },
      ],
      wrongTurn: 4,
      overall: { overall: 3 },
    },
  },
};
