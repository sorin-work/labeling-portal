import type { TaskSchema } from '~/domain/task-schema';

/** One project of each labeling kind, with a task to go with it. */
export const KINDS = {
  text_classification: {
    schema: {
      kind: 'text_classification',
      textField: 'text',
      labels: ['positive', 'negative', 'neutral'],
      multiple: false,
    },
    data: { text: 'The delivery was quick and the box was intact.' },
  },
  image_classification: {
    schema: {
      kind: 'image_classification',
      imageField: 'image',
      labels: ['person', 'car', 'empty street'],
      multiple: true,
    },
    data: { image: '/street.png' },
  },
  ner: {
    schema: {
      kind: 'ner',
      textField: 'text',
      entities: [{ name: 'PERSON' }, { name: 'PLACE', color: '#0ea5e9' }],
    },
    data: { text: 'Ada Lovelace was born in London in 1815.' },
  },
  pairwise: {
    schema: {
      kind: 'pairwise',
      promptField: 'prompt',
      responseAField: 'a',
      responseBField: 'b',
      dimensions: [
        { key: 'helpful', label: 'Helpfulness' },
        { key: 'correct', label: 'Correctness', description: 'Facts are right' },
      ],
      allowTie: true,
      minRationaleLength: 20,
    },
    data: { prompt: 'Name a prime number.', a: 'Seven.', b: 'Nine.' },
  },
  bbox: {
    schema: { kind: 'bbox', imageField: 'image', labels: ['car', 'person'], minBoxSize: 4 },
    data: { image: '/street.png' },
  },
  form: {
    schema: {
      kind: 'form',
      mainInput: 'fits',
      components: [
        { id: 'intro', type: 'heading', text: 'Check the product' },
        { id: 'rules', type: 'note', markdown: 'Read the **title** first.' },
        { id: 'title', type: 'field', field: 'title', label: 'Title', format: 'text' },
        { id: 'body', type: 'field', field: 'body', format: 'markdown' },
        { id: 'specs', type: 'field', field: 'specs', label: 'Specs', format: 'code' },
        { id: 'photo', type: 'field', field: 'photo', label: 'Photo', format: 'image' },
        { id: 'questions', type: 'section', title: 'Questions', columns: 2 },
        { id: 'fits', type: 'yes_no', label: 'Does the photo fit the title?', required: true },
        {
          id: 'wrong',
          type: 'multi_choice',
          label: 'What is wrong with it?',
          required: true,
          choices: [
            { value: 'colour', label: 'Colour' },
            { value: 'product', label: 'Another product' },
          ],
          showWhen: { input: 'fits', equals: false },
        },
        {
          id: 'brand',
          type: 'short_text',
          label: 'Brand',
          hint: 'As printed on the box',
          required: false,
          minLength: 0,
        },
        { id: 'items', type: 'number', label: 'Items', required: true, min: 1, integer: true },
        { id: 'rest', type: 'section', title: '', columns: 1 },
        {
          id: 'clear',
          type: 'rating',
          label: 'How clear is it?',
          required: true,
          max: 5,
          lowLabel: 'Not at all',
          highLabel: 'Very',
        },
        {
          id: 'size',
          type: 'single_choice',
          label: 'Size',
          required: false,
          choices: [
            { value: 's', label: 'Small' },
            { value: 'l', label: 'Large' },
          ],
        },
        { id: 'why', type: 'long_text', label: 'Why?', required: false, minLength: 10 },
      ],
    },
    data: {
      title: 'Red kettle',
      body: '# Kettle\n\nHolds *two* litres.',
      specs: '{"litres": 2}',
      photo: '/kettle.png',
    },
  },
  conversation: {
    schema: {
      kind: 'conversation',
      turnsField: 'chat',
      scale: 5,
      dimensions: [
        { key: 'helpful', label: 'Helpfulness', description: 'Does it move the user forward?' },
        { key: 'correct', label: 'Correctness' },
      ],
      tags: ['made up', 'repeats itself'],
      markWrongTurn: true,
      rewrite: true,
      overall: [{ key: 'overall', label: 'Overall' }],
    },
    data: {
      chat: [
        { role: 'system', text: 'You help the customers of a bakery.' },
        { role: 'user', text: 'Can I freeze a loaf?' },
        { role: 'assistant', text: '# Yes\n\nSlice it **first**.' },
        { role: 'user', text: 'When will my order come?' },
        {
          role: 'assistant',
          text: '',
          tool_calls: [{ name: 'find_order', arguments: { id: 7 } }],
        },
        { role: 'tool', name: 'find_order', text: '{"status":"sent"}' },
        { role: 'assistant', text: 'It was sent. Track it with:\n\n```\ncurl /orders/7\n```' },
      ],
    },
  },
  ranking: {
    schema: {
      kind: 'ranking',
      promptField: 'prompt',
      responseFields: ['r1', 'r2', 'r3'],
      allowTies: true,
      dimensions: [{ key: 'helpful', label: 'Helpfulness', description: 'Does it help?' }],
      minRationaleLength: 20,
    },
    data: {
      prompt: 'Name a prime number.',
      r1: 'Seven.',
      r2: 'Nine.',
      r3: 'Two, the only even one.',
      _shown: ['r2', 'r3', 'r1'],
    },
  },
} satisfies Record<string, { schema: TaskSchema; data: Record<string, unknown> }>;

export type Kind = keyof typeof KINDS;
export const KIND_NAMES = Object.keys(KINDS) as Kind[];
