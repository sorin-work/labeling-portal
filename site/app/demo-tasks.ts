import type { Answer } from '~/domain/answers';
import type { TaskSchema } from '~/domain/task-schema';

export type DemoTask = {
  id: string;
  tab: string;
  /** what the visitor can do here, in one line */
  hint: string;
  schema: TaskSchema;
  data: Record<string, unknown>;
  start: Answer | null;
};

const NEWS =
  'Fernway will open a second warehouse in Rotterdam in March 2027, chief executive Mara Quist said on Tuesday. The company, which sells tools for developers, expects to hire 40 people there.';

const span = (text: string, label: string) => {
  const start = NEWS.indexOf(text);
  return { start, end: start + text.length, label };
};

/** Made-up tasks for the demo on the page. The first one is there before any script runs. */
export const DEMO_TASKS: DemoTask[] = [
  {
    id: 'entities',
    tab: 'Mark entities',
    hint: 'Pick a type, then drag over words in the text. Try “Mara Quist”.',
    schema: {
      kind: 'ner',
      textField: 'text',
      entities: [
        { name: 'Company', color: '#4f46e5' },
        { name: 'Person', color: '#be185d' },
        { name: 'Place', color: '#047857' },
        { name: 'Date', color: '#b45309' },
      ],
    },
    data: { text: NEWS },
    start: { spans: [span('Fernway', 'Company'), span('Rotterdam', 'Place')] },
  },
  {
    id: 'compare',
    tab: 'Compare answers',
    hint: 'Say which answer is better, score both and give a reason.',
    schema: {
      kind: 'pairwise',
      promptField: 'prompt',
      responseAField: 'a',
      responseBField: 'b',
      dimensions: [
        { key: 'accuracy', label: 'Accuracy' },
        { key: 'clarity', label: 'Clarity' },
      ],
      allowTie: true,
      minRationaleLength: 20,
    },
    data: {
      prompt: 'How do I undo my last git commit but keep the changes?',
      a: 'Run git reset --soft HEAD~1. The commit is gone and your changes stay staged. If you already pushed it, use git revert instead.',
      b: 'You can delete the repository and clone it again, then copy your files back in. That way the last commit will not be there any more.',
    },
    start: null,
  },
  {
    id: 'boxes',
    tab: 'Draw boxes',
    hint: 'Pick a label and draw on the picture. Boxes can be moved and resized.',
    schema: {
      kind: 'bbox',
      imageField: 'image',
      labels: ['car', 'person', 'bus'],
      minBoxSize: 4,
    },
    data: { image: '/demo/street-1.svg' },
    start: {
      boxes: [{ x: 39, y: 254, w: 110, h: 73, label: 'car' }],
      imageWidth: 640,
      imageHeight: 400,
    },
  },
  {
    id: 'chat',
    tab: 'Rate a chat',
    hint: 'Rate each answer of the assistant, and say where it went wrong.',
    schema: {
      kind: 'conversation',
      turnsField: 'turns',
      scale: 5,
      dimensions: [{ key: 'helpfulness', label: 'Helpfulness' }],
      tags: ['made up', 'ignored the user', 'too long'],
      markWrongTurn: true,
      rewrite: false,
      overall: [],
    },
    data: {
      turns: [
        { role: 'user', text: 'My lamp arrived broken. Can I get a new one?' },
        { role: 'assistant', text: 'Sorry about that! Could you send me the order number?' },
        { role: 'user', text: 'It is A-1070.' },
        { role: 'assistant', text: 'Thanks. Your refund of $400 was paid out yesterday.' },
      ],
    },
    start: null,
  },
  {
    id: 'form',
    tab: 'A form you build',
    hint: 'Choose “Fix it first” and see the next question appear.',
    schema: {
      kind: 'form',
      mainInput: 'verdict',
      components: [
        { id: 'question', type: 'field', field: 'question', label: 'The customer', format: 'text' },
        { id: 'reply', type: 'field', field: 'reply', label: 'The reply', format: 'markdown' },
        {
          id: 'verdict',
          type: 'single_choice',
          label: 'Can this reply go out?',
          required: true,
          choices: [
            { value: 'send', label: 'Send it' },
            { value: 'fix', label: 'Fix it first' },
          ],
        },
        {
          id: 'problems',
          type: 'multi_choice',
          label: 'What has to be fixed?',
          required: true,
          showWhen: { input: 'verdict', equals: 'fix' },
          choices: [
            { value: 'facts', label: 'The facts' },
            { value: 'tone', label: 'The tone' },
            { value: 'missing', label: 'Something is missing' },
          ],
        },
        { id: 'polite', type: 'rating', label: 'How friendly is it?', required: true, max: 5 },
      ],
    },
    data: {
      question: 'I ordered two lamps and got one.',
      reply: 'Thanks for telling us! The second lamp ships separately and is **on its way**.',
    },
    start: null,
  },
];
