/**
 * The demo project of the custom form kind: checking the answers a support
 * assistant wrote. It uses most components a form has, and has a few
 * finished tasks, so the review, quality and export pages show a form too.
 */
import type { PrismaClient } from '@prisma/client';

import type { FormAnswer, FormSchema } from '../app/domain/form-schema';

import { submitSeedAnswers, type Ids } from './seed-activity';

export const SUPPORT_FORM: FormSchema = {
  kind: 'form',
  mainInput: 'verdict',
  components: [
    { id: 'question', type: 'field', field: 'question', label: 'The customer', format: 'text' },
    { id: 'reply', type: 'field', field: 'reply', label: 'The reply', format: 'markdown' },
    { id: 'order', type: 'field', field: 'order', label: 'The order', format: 'code' },
    { id: 'judge', type: 'section', title: 'The reply as a whole', columns: 1 },
    {
      id: 'verdict',
      type: 'single_choice',
      label: 'Can this reply go out?',
      hint: 'Check it against the order above.',
      required: true,
      choices: [
        { value: 'send', label: 'Send it' },
        { value: 'fix', label: 'Fix it first' },
        { value: 'reject', label: 'Do not send it' },
      ],
    },
    {
      id: 'problems',
      type: 'multi_choice',
      label: 'What has to be fixed?',
      required: true,
      showWhen: { input: 'verdict', equals: 'fix' },
      choices: [
        { value: 'facts', label: 'It does not match the order' },
        { value: 'tone', label: 'The tone' },
        { value: 'missing', label: 'Something is missing' },
        { value: 'language', label: 'Spelling or grammar' },
      ],
    },
    {
      id: 'reason',
      type: 'long_text',
      label: 'Why should it not go out?',
      required: true,
      minLength: 10,
      showWhen: { input: 'verdict', equals: 'reject' },
    },
    { id: 'details', type: 'section', title: 'Details', columns: 2 },
    {
      id: 'polite',
      type: 'rating',
      label: 'How friendly is it?',
      required: true,
      max: 5,
      lowLabel: 'Cold',
      highLabel: 'Warm',
    },
    { id: 'refund', type: 'yes_no', label: 'Does it promise a refund?', required: true },
    {
      id: 'amount',
      type: 'number',
      label: 'How much, in euros?',
      required: true,
      min: 0,
      integer: false,
      showWhen: { input: 'refund', equals: true },
    },
    { id: 'note', type: 'short_text', label: 'Note for the team', required: false, minLength: 0 },
  ],
};

export const SUPPORT_INSTRUCTIONS = `# Support reply check

A model wrote these replies. Say whether each one can go to the customer.

- **Send it**: right, complete and friendly enough.
- **Fix it first**: a person could repair it in a minute. Say what is wrong.
- **Do not send it**: it would mislead or upset the customer. Say why.

The order is what the shop knows. A reply that says something else is wrong, however nice it sounds.`;

const order = (value: object) => JSON.stringify(value, null, 2);

export const supportRows = [
  {
    question: 'Where is my parcel? It was meant to be here on Monday.',
    reply:
      'I am sorry you are still waiting. Your parcel left our warehouse on **Tuesday** and should arrive by *Friday*.\n\n- Carrier: Northway\n- It needs no signature',
    order: order({ id: 'A-1041', shipped: 'Tuesday', carrier: 'Northway', due: 'Friday' }),
  },
  {
    question: 'The kettle leaks. I want my money back.',
    reply: 'We will refund **€39.90** to your card within five days. You can keep the kettle.',
    order: order({ id: 'A-1057', item: 'Kettle 1.7 l', price: 39.9, returnable: true }),
  },
  {
    question: 'Can I still change the delivery address?',
    reply: 'No.',
    order: order({ id: 'A-1063', status: 'packing', address_locked: false }),
  },
  {
    question: 'I ordered two lamps and got one.',
    reply:
      'Thanks for telling us! The second lamp ships separately and is on its way.\n\n1. Nothing for you to do\n2. You pay no extra postage',
    order: order({ id: 'A-1070', items: [{ name: 'Lamp', ordered: 2, shipped: 1, pending: 1 }] }),
  },
  {
    question: 'Do you have this jacket in size M?',
    reply: 'Yes, size M is in stock. Shall I put one aside for you until tomorrow evening?',
    order: order({ item: 'Rain jacket', stock: { S: 0, M: 4, L: 2 } }),
  },
  {
    question: 'I was charged twice for order A-1088.',
    reply: 'We see one payment only. Please ask your bank.',
    order: order({ id: 'A-1088', payments: [{ eur: 24.5 }, { eur: 24.5 }] }),
  },
  {
    question: 'How do I cancel my subscription?',
    reply:
      'Open **Account → Subscription** and choose *Cancel*. It stays active until the end of the month you paid for.',
    order: order({ plan: 'monthly', renews: 'on the 1st' }),
  },
  {
    question: 'The voucher WELCOME10 does not work.',
    reply: 'That voucher is for first orders. As this is your third, I added 10% to your next one.',
    order: order({ customer_orders: 3, vouchers: ['WELCOME10'] }),
  },
].map((row, i) => ({ id: `support-${i + 1}`, ...row }));

const HISTORY: FormAnswer[][] = [
  [
    { values: { verdict: 'send', polite: 5, refund: false, note: 'Clear and complete' } },
    { values: { verdict: 'send', polite: 4, refund: false } },
  ],
  [
    { values: { verdict: 'send', polite: 4, refund: true, amount: 39.9 } },
    { values: { verdict: 'fix', problems: ['missing'], polite: 3, refund: true, amount: 39.9 } },
  ],
  [
    {
      values: {
        verdict: 'reject',
        reason: 'The address is not locked, so it can be changed.',
        polite: 1,
        refund: false,
      },
    },
    { values: { verdict: 'fix', problems: ['facts', 'tone'], polite: 1, refund: false } },
  ],
];

export async function seedFormActivity(prisma: PrismaClient, projectId: string, ids: Ids) {
  await submitSeedAnswers(prisma, projectId, SUPPORT_FORM, HISTORY, ids);
}
