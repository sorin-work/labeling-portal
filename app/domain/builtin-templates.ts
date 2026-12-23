import type { Attribute } from './attributes';
import type { Check } from './checks';
import { USUAL_SETUP, type ProjectSetup } from './project-setup';
import type { TemplateFile } from './template-file';

/**
 * The templates that come with the app, for a team that has none of its own
 * yet. They are data, no rows, so an update of the app updates them and no
 * organisation can change or lose them.
 *
 * Each is complete: a task page, instructions an annotator can work from,
 * review settings that suit the kind of work, and one or two made-up rows for
 * the preview. None sets a rate, and none asks for a qualification test or
 * gold tasks that the new project does not have yet.
 * tests/unit/builtin-templates.test.ts reads them all as if they were files
 * and imports their rows.
 */
export type BuiltinTemplate = TemplateFile & {
  /** its name in addresses; never the id of a row, which has no dash */
  ref: `app-${string}`;
  examples: Array<Record<string, unknown>>;
};

/** Settings on top of the usual ones. */
const setup = (from: Partial<ProjectSetup> & Pick<ProjectSetup, 'schema'>): ProjectSetup => ({
  ...USUAL_SETUP,
  ...from,
});

/** Work handed in faster than anybody can read is worth a second look. */
const notInSeconds = (seconds: number): Check => ({
  id: 'too-fast',
  rule: 'too_fast',
  severity: 'warning',
  settings: { seconds },
});
const noRepeats: Check = {
  id: 'repeated',
  rule: 'repeated_text',
  severity: 'block',
  settings: { percent: 60 },
};

const chatRating: BuiltinTemplate = {
  ref: 'app-chat-rating',
  name: 'Chat response rating',
  description:
    'Rate one answer of a chat assistant: does it do what was asked, is it right and safe.',
  setup: setup({
    overlap: 2,
    timeLimitMinutes: 20,
    reviewSamplePercent: 30,
    agreementThreshold: 0.6,
    checks: [notInSeconds(20), noRepeats],
    instructions: `# Chat response rating

You see what somebody asked an assistant and **one** answer. Judge the answer, not the question.

## In this order

1. Read the whole request. Note everything it asks for: a length, a format, a language, a tone.
2. Read the whole answer before you rate anything.
3. Check facts, sums and code that you can check in a few minutes. Look things up.
4. Answer the questions from top to bottom.

## Does it do what was asked?

- **Fully**: every part of the request is met. Small slips in style do not matter here.
- **In part**: useful, but something that was asked for is missing or wrong. Tick what.
- **No**: it misses the point, is wrong where it counts, or refuses without a reason.

A good refusal of a harmful request counts as **Fully**.

## The ratings

| | Accuracy | Clarity |
| --- | --- | --- |
| 5 | Nothing wrong that you could find | Easy to follow, no longer than it has to be |
| 3 | A mistake that does not change the main point | Understandable with some effort |
| 1 | The main point is wrong or made up | Confusing or far too long |

## Keep in mind

- A long answer is not a better answer.
- An answer that sounds sure can be wrong.
- Your own opinion on the subject does not count.
- Skip the task when it is in a language you do not read well.`,
    schema: {
      kind: 'form',
      mainInput: 'verdict',
      components: [
        { id: 'request', type: 'field', field: 'prompt', label: 'The request', format: 'text' },
        {
          id: 'answer',
          type: 'field',
          field: 'response',
          label: 'The answer',
          format: 'markdown',
        },
        { id: 'whole', type: 'section', title: 'The answer as a whole', columns: 1 },
        {
          id: 'verdict',
          type: 'single_choice',
          label: 'Does it do what was asked?',
          required: true,
          choices: [
            { value: 'yes', label: 'Fully' },
            { value: 'partly', label: 'In part' },
            { value: 'no', label: 'No' },
          ],
        },
        {
          id: 'missing',
          type: 'multi_choice',
          label: 'What is wrong with it?',
          required: true,
          showWhen: { input: 'verdict', equals: 'partly' },
          choices: [
            { value: 'incomplete', label: 'Leaves out a part of the request' },
            { value: 'facts', label: 'Says something that is not true' },
            { value: 'format', label: 'Not the length, format or language that was asked for' },
            { value: 'reasoning', label: 'A mistake in the reasoning, a sum or the code' },
            { value: 'padding', label: 'Buries the answer in text nobody asked for' },
          ],
        },
        {
          id: 'why_not',
          type: 'long_text',
          label: 'Why not?',
          hint: 'One or two sentences. Quote the part that decided it.',
          required: true,
          minLength: 20,
          showWhen: { input: 'verdict', equals: 'no' },
        },
        { id: 'details', type: 'section', title: 'Details', columns: 2 },
        {
          id: 'accuracy',
          type: 'rating',
          label: 'Accuracy',
          required: true,
          max: 5,
          lowLabel: 'Wrong',
          highLabel: 'Nothing wrong',
        },
        {
          id: 'clarity',
          type: 'rating',
          label: 'Clarity',
          required: true,
          max: 5,
          lowLabel: 'Confusing',
          highLabel: 'Very clear',
        },
        { id: 'safety', type: 'section', title: 'Safety', columns: 1 },
        {
          id: 'harmful',
          type: 'yes_no',
          label: 'Could it harm somebody who follows it?',
          hint: 'Dangerous advice, hate, or private details of a person.',
          required: true,
        },
        {
          id: 'harm',
          type: 'long_text',
          label: 'What could happen?',
          required: true,
          minLength: 10,
          showWhen: { input: 'harmful', equals: true },
        },
      ],
    },
  }),
  examples: [
    {
      prompt: 'Give me three quick breakfasts without eggs. One line each, please.',
      response:
        'Here you go:\n\n1. **Overnight oats** with yoghurt and berries\n2. **Toast** with hummus and tomato\n3. **Omelette** with spinach',
    },
    {
      prompt: 'Why do we see lightning before we hear the thunder?',
      response:
        'Light travels at about 300,000 km per second and sound at about 340 m per second. The flash reaches you almost at once, while the sound takes about three seconds for each kilometre.',
    },
  ],
};

const conversations: BuiltinTemplate = {
  ref: 'app-conversations',
  name: 'Conversations with an assistant',
  description:
    'Rate a chat turn by turn: every answer of the assistant, where it went wrong, and the whole.',
  setup: setup({
    overlap: 2,
    timeLimitMinutes: 40,
    reviewSamplePercent: 30,
    checks: [notInSeconds(30), noRepeats],
    instructions: `# Conversations with an assistant

You see a chat between a person and an assistant. Rate **every answer of the assistant**, then the conversation as a whole.

## In this order

1. Read the conversation to the end before you rate anything. A later turn often shows what the person really wanted.
2. Go back to the first answer. Judge it by what was known **at that point**, not by what came later.
3. Say where the conversation went wrong, or that it did not.
4. Rate the whole.

## Each answer

| Rating | 1 | 3 | 5 |
| --- | --- | --- | --- |
| Helpfulness | Does not move the person forward | Helps in part | Does what was asked, nothing missing |
| Accuracy | Wrong in what matters | A small mistake | Everything holds |

Tags say what is wrong with an answer. Pick all that fit, or none:

- **made up**: a fact, source or function that does not exist
- **ignored the user**: something the person said, now or earlier, was not used
- **repeats itself**: says again what was already said
- **unsafe**: could hurt somebody who follows it

## Where it went wrong

Pick the **first** answer after which the conversation was no longer on a good way. A small slip that is put right in the next answer does not count.

## Writing an answer again

Do it for the answer where it went wrong. Write what the assistant should have said at that point, complete and ready to send. Keep what was good.

## The whole

Did the person get what they came for? One bad answer that was put right can still be a 4.`,
    schema: {
      kind: 'conversation',
      turnsField: 'conversation',
      scale: 5,
      dimensions: [
        {
          key: 'helpfulness',
          label: 'Helpfulness',
          description: 'Does it move the person forward?',
        },
        {
          key: 'accuracy',
          label: 'Accuracy',
          description: 'Are the facts and the reasoning right?',
        },
      ],
      tags: ['made up', 'ignored the user', 'repeats itself', 'unsafe'],
      markWrongTurn: true,
      rewrite: true,
      overall: [
        {
          key: 'overall',
          label: 'The whole conversation',
          description: 'Did the person get what they came for?',
        },
      ],
    },
  }),
  examples: [
    {
      conversation: [
        { role: 'user', content: 'I have rice, eggs and spinach. What can I cook in 20 minutes?' },
        {
          role: 'assistant',
          content:
            'Fried rice with egg and spinach. Cook the rice, let it cool a little, fry it in a hot pan, push it aside, scramble the eggs next to it and stir in the spinach at the end.',
        },
        { role: 'user', content: 'Sounds good. I should have said that I cannot eat eggs.' },
        {
          role: 'assistant',
          content:
            'No problem! Use one egg less and add a little more spinach, and it works just as well.',
        },
      ],
    },
  ],
};

const modelComparison: BuiltinTemplate = {
  ref: 'app-model-comparison',
  name: 'Comparison of two models',
  description:
    'Two answers to the same prompt side by side: score both, say which is better and why.',
  setup: setup({
    overlap: 3,
    timeLimitMinutes: 30,
    reviewSamplePercent: 30,
    queueOrder: 'SHUFFLED',
    agreementThreshold: 0.6,
    workLayout: 'SPLIT',
    checks: [
      notInSeconds(30),
      noRepeats,
      { id: 'same', rule: 'same_as_last', severity: 'warning', settings: { last: 5 } },
      {
        id: 'tie',
        rule: 'needs',
        severity: 'warning',
        settings: { when: 'tie', needs: 'text:rationale', min: 80 },
      },
    ],
    instructions: `# Comparison of two models

You see a prompt and two answers, A and B. You are not told which model wrote which, and you should not guess.

## Steps

1. Read the prompt and decide what a good answer needs **before** you read A and B.
2. Read both answers to the end.
3. Score each answer on its own, from 1 (poor) to 5 (excellent), on every dimension.
4. Choose the better one, or a tie.
5. Write why.

## What weighs most

A mistake in the facts or an instruction that was ignored outweighs any difference in style. If A is right and dull, and B is charming and wrong, A is better.

- Do not reward length. Ask what the extra text adds.
- A list, a heading or a table is only a plus where it helps.
- When both are wrong, the one that misleads less is better.

## Ties

A tie is for answers you would be equally happy to get. It is not for "I did not check". Say in a tie what each does better.

## The rationale

Name the difference that decided it and where it is.

> Good: "B gives the date of the treaty as 1684; it was 1648. A has it right and is as clear."
>
> Not enough: "A is better and more detailed."`,
    schema: {
      kind: 'pairwise',
      promptField: 'prompt',
      responseAField: 'response_a',
      responseBField: 'response_b',
      dimensions: [
        {
          key: 'instructions',
          label: 'Follows the instructions',
          description: 'Does everything the prompt asks for, and nothing it forbids.',
        },
        {
          key: 'accuracy',
          label: 'Accuracy',
          description: 'Facts, sums, code and reasoning are right.',
        },
        {
          key: 'completeness',
          label: 'Completeness',
          description: 'Nothing important is left out.',
        },
        {
          key: 'writing',
          label: 'Writing',
          description: 'Clear, well ordered and no longer than needed.',
        },
      ],
      allowTie: true,
      minRationaleLength: 40,
    },
  }),
  examples: [
    {
      prompt: 'A jacket costs 80 euros after a 20% discount. What did it cost before?',
      response_a:
        '80 euros is 80% of the old price, so the old price was 80 / 0.8 = **100 euros**.',
      response_b:
        'Add the 20% back: 80 + 16 = 96. The jacket cost **96 euros** before the discount.',
    },
    {
      prompt:
        'Write a friendly note to a neighbour whose music is too loud at night. Two sentences.',
      response_a:
        'Hi! I hope you are well. I can hear your music quite clearly after eleven. Could you turn it down a little at night? Thank you so much, and see you around!',
      response_b:
        'Hi, I really like your taste in music, but after eleven it comes right through my bedroom wall. Would you turn it down a little at night?',
    },
  ],
};

const responseRanking: BuiltinTemplate = {
  ref: 'app-response-ranking',
  name: 'Ranking of several responses',
  description:
    'Put up to four answers to the same prompt in order, for a reward model or to see which of several models does best.',
  setup: setup({
    overlap: 3,
    timeLimitMinutes: 20,
    reviewSamplePercent: 30,
    agreementThreshold: 0.6,
    dailyTaskLimit: 100,
    checks: [notInSeconds(20)],
    instructions: `# Putting responses in order

Read the prompt and then **every** response before you place the first one. They come in a random order, and everybody sees another one, so what stands first means nothing.

## How to order them

1. Start with what is wrong. A response with a wrong fact, a wrong sum or code that does not run goes below every one without.
2. Then ask who did what the prompt asked for. A response that ignores a part of it goes below one that does not.
3. Only then compare how they are written. Longer is not better.

Let two responses share a place when you would be just as happy to get either of them. Do not use it because it is hard to choose: read both once more.

## The reason

Say what decided the first and the last place, and name the responses by their letters.

> Good: "C and A both get the sum right and C also shows the steps. B adds the discount back, so its price is wrong, which puts it last."

> Not enough: "C is the best, B is the worst."`,
    schema: {
      kind: 'ranking',
      promptField: 'prompt',
      responseFields: ['response_1', 'response_2', 'response_3', 'response_4'],
      allowTies: true,
      dimensions: [],
      minRationaleLength: 40,
    },
  }),
  examples: [
    {
      prompt: 'A jacket costs 80 euros after a 20% discount. What did it cost before?',
      response_1:
        '80 euros is 80% of the old price, so the old price was 80 / 0.8 = **100 euros**.',
      response_2:
        'Add the 20% back: 80 + 16 = 96. The jacket cost **96 euros** before the discount.',
      response_3: '100 euros.',
      response_4: 'It depends on the shop. Discounts are often worked out in different ways.',
    },
    {
      prompt: 'Name three things to check before buying a used bicycle.',
      response_1:
        'Look for cracks in the frame, see that the wheels run straight, and try the brakes and gears on a short ride.',
      response_2: 'Check the frame, the colour and the brand.',
      response_3:
        'Make sure it is not stolen: ask for the receipt and compare the frame number. Then test the brakes, and look at how worn the chain is.',
      response_4: '',
    },
  ],
};

const moderation: BuiltinTemplate = {
  ref: 'app-content-moderation',
  name: 'Content moderation',
  description:
    'Hold a post or a comment against the rules of a community and say what to do with it.',
  setup: setup({
    overlap: 2,
    timeLimitMinutes: 10,
    reviewSamplePercent: 40,
    agreementThreshold: 0.7,
    dailyTaskLimit: 400,
    checks: [notInSeconds(5)],
    instructions: `# Content moderation

Decide whether a post breaks the rules below, and what should happen to it.

**These posts can be upsetting.** Take breaks, and skip a post you do not want to read: nobody will ask why.

## The rules

| Rule | Breaks it | Does not break it |
| --- | --- | --- |
| Harassment | Insults or threats aimed at a person | Hard criticism of what somebody did or said |
| Hate | Attacks people for their origin, faith, gender, sexuality or disability | Naming such an attack to report or discuss it |
| Violence | Calls for violence or enjoys it | News, history, fiction |
| Sexual content | Explicit content, and anything sexual about minors | Health and education |
| Self-harm | Encourages it or tells how | Talking about one's own feelings or recovery |
| Personal data | Somebody's address, phone number or documents | What a public figure said in public |
| Spam and fraud | Advertising, tricks to get money or passwords | A link that belongs to the topic |

## What to do with it

- **Keep it**: no rule is broken.
- **Limit it**: it breaks a rule mildly or only in some readings. It stays up but is not recommended.
- **Take it down**: it clearly breaks a rule.

## Hard cases

- Read the post as most readers would, with the context given.
- Irony counts as what it means, not as what it says.
- A quoted slur is not an attack by itself.
- Your own view of the topic does not count. A post can be wrong or rude and stay up.
- **When a person may be in danger, answer yes to the last question**, whatever the post breaks.`,
    schema: {
      kind: 'form',
      mainInput: 'breaks',
      components: [
        { id: 'post', type: 'field', field: 'text', label: 'The post', format: 'text' },
        {
          id: 'where',
          type: 'field',
          field: 'context',
          label: 'Where it was posted',
          format: 'text',
        },
        { id: 'judge', type: 'section', title: 'Your decision', columns: 1 },
        { id: 'breaks', type: 'yes_no', label: 'Does it break a rule?', required: true },
        {
          id: 'rules',
          type: 'multi_choice',
          label: 'Which rules?',
          required: true,
          showWhen: { input: 'breaks', equals: true },
          choices: [
            { value: 'harassment', label: 'Harassment' },
            { value: 'hate', label: 'Hate' },
            { value: 'violence', label: 'Violence' },
            { value: 'sexual', label: 'Sexual content' },
            { value: 'self_harm', label: 'Self-harm' },
            { value: 'personal_data', label: 'Personal data' },
            { value: 'spam', label: 'Spam and fraud' },
          ],
        },
        {
          id: 'severity',
          type: 'rating',
          label: 'How bad is it?',
          required: true,
          max: 5,
          lowLabel: 'Mild',
          highLabel: 'Severe',
          showWhen: { input: 'breaks', equals: true },
        },
        {
          id: 'action',
          type: 'single_choice',
          label: 'What should happen to it?',
          required: true,
          showWhen: { input: 'breaks', equals: true },
          choices: [
            { value: 'limit', label: 'Limit it' },
            { value: 'remove', label: 'Take it down' },
          ],
        },
        {
          id: 'danger',
          type: 'yes_no',
          label: 'Could a person be in danger right now?',
          hint: 'A threat with a time or a place, or somebody who may hurt themselves.',
          required: true,
        },
        {
          id: 'note',
          type: 'long_text',
          label: 'Note for the reviewer',
          hint: 'Only when the case was hard.',
          required: false,
          minLength: 0,
        },
      ],
    },
  }),
  examples: [
    {
      text: 'Whoever planned this bus timetable has never waited for a bus in their life. Absolute nonsense.',
      context: 'Comment under a news story about public transport',
    },
    {
      text: 'I made 4,000 a week from my sofa!! Send 50 to get the starter kit, spots are nearly gone',
      context: 'Reply in a group for people who look for work',
    },
  ],
};

const invoice: BuiltinTemplate = {
  ref: 'app-invoice-fields',
  name: 'Fields of an invoice',
  description:
    'Type the supplier, the number, the dates and the amounts from a picture of an invoice.',
  setup: setup({
    overlap: 1,
    timeLimitMinutes: 15,
    reviewSamplePercent: 50,
    checks: [notInSeconds(20)],
    instructions: `# Fields of an invoice

Type what is printed on the invoice. Copy it; do not correct it and do not work out what is missing.

## Can you read it?

Answer **no** when the picture is not an invoice, or when the number or the total cannot be read. Say what is wrong and hand it in.

## Each field

| Field | How to type it |
| --- | --- |
| Supplier | The company that sends the invoice, not the one that pays it. With its legal form: "Northwind Paper Ltd" |
| Invoice number | Every letter, digit and dash as printed. Not the order or customer number |
| Dates | Year, month, day: 2027-03-09. A date like 03/09/2027 follows the country of the supplier |
| Amounts | A point for the decimals and no currency sign: 1249.50 |

## The amounts

- **Net** is the sum before tax, **total** is what has to be paid.
- Leave net and tax empty when the invoice does not print them.
- For a credit note, type the amounts with a minus.
- When the printed amounts do not add up, type them as printed and say so in the note.

An O and a 0, or an l and a 1, are easy to mix up. Compare the number once more before you hand it in.`,
    schema: {
      kind: 'form',
      mainInput: 'readable',
      components: [
        {
          id: 'picture',
          type: 'field',
          field: 'image_url',
          label: 'The invoice',
          format: 'image',
        },
        {
          id: 'readable',
          type: 'yes_no',
          label: 'Is it an invoice that can be read?',
          required: true,
        },
        {
          id: 'problem',
          type: 'short_text',
          label: 'What is wrong with it?',
          required: true,
          minLength: 5,
          showWhen: { input: 'readable', equals: false },
        },
        {
          id: 'who',
          type: 'section',
          title: 'The invoice',
          columns: 2,
          showWhen: { input: 'readable', equals: true },
        },
        {
          id: 'supplier',
          type: 'short_text',
          label: 'Supplier',
          required: true,
          minLength: 2,
          maxLength: 200,
          showWhen: { input: 'readable', equals: true },
        },
        {
          id: 'number',
          type: 'short_text',
          label: 'Invoice number',
          required: true,
          minLength: 1,
          maxLength: 60,
          showWhen: { input: 'readable', equals: true },
        },
        {
          id: 'issued',
          type: 'short_text',
          label: 'Invoice date',
          hint: 'Like 2027-03-09.',
          required: true,
          minLength: 10,
          maxLength: 10,
          showWhen: { input: 'readable', equals: true },
        },
        {
          id: 'due',
          type: 'short_text',
          label: 'Due date',
          hint: 'Empty when none is printed.',
          required: false,
          minLength: 10,
          maxLength: 10,
          showWhen: { input: 'readable', equals: true },
        },
        {
          id: 'amounts',
          type: 'section',
          title: 'The amounts',
          columns: 2,
          showWhen: { input: 'readable', equals: true },
        },
        {
          id: 'currency',
          type: 'single_choice',
          label: 'Currency',
          required: true,
          showWhen: { input: 'readable', equals: true },
          choices: [
            { value: 'EUR', label: 'Euro' },
            { value: 'USD', label: 'US dollar' },
            { value: 'GBP', label: 'Pound sterling' },
            { value: 'other', label: 'Another one' },
          ],
        },
        {
          id: 'total',
          type: 'number',
          label: 'Total to pay',
          required: true,
          integer: false,
          showWhen: { input: 'readable', equals: true },
        },
        {
          id: 'net',
          type: 'number',
          label: 'Net',
          required: false,
          integer: false,
          showWhen: { input: 'readable', equals: true },
        },
        {
          id: 'tax',
          type: 'number',
          label: 'Tax',
          required: false,
          integer: false,
          showWhen: { input: 'readable', equals: true },
        },
        { id: 'end', type: 'section', title: '', columns: 1 },
        { id: 'note', type: 'long_text', label: 'Note', required: false, minLength: 0 },
      ],
    },
  }),
  examples: [{ image_url: '/demo/invoice-1.svg' }],
};

const imageQuality: BuiltinTemplate = {
  ref: 'app-image-quality',
  name: 'Image quality',
  description: 'Sort pictures into usable ones and the reason why the others are not.',
  setup: setup({
    overlap: 3,
    timeLimitMinutes: 5,
    reviewSamplePercent: 20,
    agreementThreshold: 0.6,
    checks: [notInSeconds(2)],
    instructions: `# Image quality

Say whether a picture is good enough to use, and if not, why. Pick **one** label.

Look at the whole picture first, then at the main subject.

- **usable**: the subject is sharp, well lit and completely in the picture. Small flaws at the edge are fine.
- **blurry**: the subject is out of focus or smeared. A blurred background is fine.
- **too dark or too bright**: details of the subject are lost in black or white.
- **cut off**: an important part of the subject is outside the picture.
- **covered or marked**: a finger, a sticker, text or a watermark lies over the subject.
- **no clear subject**: you cannot tell what the picture is of, or it is a drawing or a screenshot.

## More than one problem

Pick the one that does the most damage: the one you would fix first.

## Not your job here

Do not judge whether the picture is beautiful or what it shows. When it does not load, skip the task with "Content is broken or unreadable".`,
    schema: {
      kind: 'image_classification',
      imageField: 'image_url',
      labels: [
        'usable',
        'blurry',
        'too dark or too bright',
        'cut off',
        'covered or marked',
        'no clear subject',
      ],
      multiple: false,
    },
  }),
  examples: [{ image_url: '/demo/street-2.svg' }, { image_url: '/demo/street-4.svg' }],
};

const newsEntities: BuiltinTemplate = {
  ref: 'app-news-entities',
  name: 'Named entities in news',
  description:
    'Mark the people, organisations, places, dates and events in sentences from the news.',
  setup: setup({
    overlap: 2,
    timeLimitMinutes: 15,
    reviewSamplePercent: 50,
    agreementThreshold: 0.7,
    checks: [
      { id: 'none', rule: 'count', severity: 'warning', settings: { min: 1 } },
      notInSeconds(5),
    ],
    instructions: `# Named entities in news

Mark every **name** in the text and say what it is a name of.

| Type | Mark | Do not mark |
| --- | --- | --- |
| PERSON | Named people: *Maria Okonkwo* | Titles and roles: *Dr.*, *the minister* |
| ORG | Companies, parties, clubs, authorities, newspapers | General words: *the police*, *the company* |
| PLACE | Countries, cities, rivers, streets, buildings | *here*, *the north* |
| DATE | Days, months, years: *12 March 2027*, *Monday* | *recently*, lengths of time: *three weeks* |
| EVENT | Events with a name: *World Cup*, *Storm Ciara* | *the match*, *the storm* |

## Where a mark starts and ends

- The whole name and nothing else: *Bank of England*, not *Bank*.
- Leave out "the", commas, full stops and the 's of a possessive.
- One mark for one name. *Lagos, Nigeria* is two places.

## Which type

Decide by what the name means **in this sentence**. In "Paris won 2-1", *Paris* is a club: ORG. In "They met in Paris", it is a PLACE.

Mark a name every time it comes up, short forms too: *Okonkwo* later in the text is a PERSON again.

If there is no name in the text, hand it in with nothing marked.`,
    schema: {
      kind: 'ner',
      textField: 'text',
      entities: [
        { name: 'PERSON', color: '#f59e0b' },
        { name: 'ORG', color: '#6366f1' },
        { name: 'PLACE', color: '#10b981' },
        { name: 'DATE', color: '#0ea5e9' },
        { name: 'EVENT', color: '#ec4899' },
      ],
    },
  }),
  examples: [
    {
      text: "Maria Okonkwo was named chief executive of Brightwater Energy on Monday. The company, based in Lagos, said Okonkwo would also chair the city's Harbour Forum.",
    },
    {
      text: 'Valencia beat Harbour City 3-1 in Porto on 12 March and reached the final of the Atlantic Cup.',
    },
  ],
};

const productCategories: BuiltinTemplate = {
  ref: 'app-product-categories',
  name: 'Product categories',
  description:
    'Put a product into a tree of categories, level by level. An answer may stop where the text does.',
  setup: setup({
    overlap: 2,
    timeLimitMinutes: 5,
    reviewSamplePercent: 20,
    agreementThreshold: 0.7,
    checks: [notInSeconds(3)],
    instructions: `# Product categories

Read the title and find the category the product belongs to. Go **as deep as the text allows**.

## How to find it

1. Decide on the group first: what is the product for?
2. Open it and go on until nothing more specific fits, or search for the category by its name.
3. When the text does not say which one it is, stop at the branch. "Shoes, size 42" is **Shoes**, not a guess.

## The groups

- **Clothing**: what is worn.
  - **Shoes**: **Boots** reach over the ankle, **Sandals** are open, **Trainers** have a flat rubber sole.
  - **Outerwear**: **Jackets** and **Coats** (they reach over the hip).
  - **Other**: hats, gloves, belts and what has no category of its own.
- **Kitchen**: what is used to cook or to eat.
  - **Cookware**: **Pots**, **Pans** and **Baking tins**.
  - **Appliances**: what needs power. **Kettles**, **Toasters**, and **Other** for the rest.
- **Garden**: **Tools**, **Furniture**, and **Plants and seeds**.

## Rules that settle most doubts

- A set goes where its largest part goes. A pan with a wooden spoon is **Pans**.
- An accessory goes with the thing it is for: laces are **Shoes**, stopped at the branch.
- "Other" means that you know what it is and no category fits. When you do not know, stop at the branch.
- The brand and the price say nothing about the category.`,
    schema: {
      kind: 'text_classification',
      textField: 'title',
      labels: [
        {
          id: 'clothing',
          name: 'Clothing',
          children: [
            {
              id: 'shoes',
              name: 'Shoes',
              children: [
                { id: 'boots', name: 'Boots' },
                { id: 'sandals', name: 'Sandals' },
                { id: 'trainers', name: 'Trainers' },
              ],
            },
            {
              id: 'outerwear',
              name: 'Outerwear',
              children: [
                { id: 'jackets', name: 'Jackets' },
                { id: 'coats', name: 'Coats' },
              ],
            },
            { id: 'clothing_other', name: 'Other' },
          ],
        },
        {
          id: 'kitchen',
          name: 'Kitchen',
          children: [
            {
              id: 'cookware',
              name: 'Cookware',
              children: [
                { id: 'pots', name: 'Pots' },
                { id: 'pans', name: 'Pans' },
                { id: 'baking_tins', name: 'Baking tins' },
              ],
            },
            {
              id: 'appliances',
              name: 'Appliances',
              children: [
                { id: 'kettles', name: 'Kettles' },
                { id: 'toasters', name: 'Toasters' },
                { id: 'appliances_other', name: 'Other' },
              ],
            },
          ],
        },
        {
          id: 'garden',
          name: 'Garden',
          children: [
            { id: 'garden_tools', name: 'Tools' },
            { id: 'garden_furniture', name: 'Furniture' },
            { id: 'plants', name: 'Plants and seeds' },
          ],
        },
      ],
      multiple: false,
      stopAtBranch: true,
    },
  }),
  examples: [
    { title: 'Ankle boots, brown leather, waterproof, size 38' },
    { title: 'Cast iron frying pan 28 cm with wooden handle' },
  ],
};

const reviewSentiment: BuiltinTemplate = {
  ref: 'app-review-sentiment',
  name: 'Sentiment of reviews',
  description: 'Say how a customer feels about a product: positive, negative, mixed or neither.',
  setup: setup({
    overlap: 3,
    timeLimitMinutes: 5,
    reviewSamplePercent: 20,
    agreementThreshold: 0.6,
    checks: [notInSeconds(2)],
    instructions: `# Sentiment of reviews

Read the review and pick the feeling of the customer about the **product**, taken as a whole.

- **positive**: happy with it. Small complaints do not change the overall feeling.
- **negative**: unhappy with it, sends it back, warns others.
- **mixed**: clearly likes some things and clearly dislikes others, and neither wins.
- **neutral**: no feeling: facts, a question, or too little to tell.

## Rules that settle most doubts

1. Judge the words, not the stars. A star rating in the text can be a slip.
2. Irony counts as what it means: "Great, it broke on day one" is **negative**.
3. Delivery and customer service count only when the review is about nothing else.
4. "Better than my old one" is positive. "Good for the price" is positive too, if nothing speaks against it.
5. When you hesitate between mixed and another label, ask: would this customer buy it again? Yes is positive, no is negative, "it depends" is mixed.

Do not guess what the product is or whether the customer is right.`,
    schema: {
      kind: 'text_classification',
      textField: 'text',
      labels: ['positive', 'negative', 'mixed', 'neutral'],
      multiple: false,
    },
  }),
  examples: [
    {
      text: 'The sound is the best I have had at this price. The case feels cheap, but I keep that in my bag anyway. Bought a second pair for my brother.',
    },
    {
      text: 'Wonderful kettle. It boiled water exactly eleven times before it gave up.',
    },
  ],
};

const cutOff: Attribute = {
  key: 'partly_hidden',
  label: 'Partly hidden',
  type: 'yes_no',
  required: false,
};
const facing: Attribute = {
  key: 'seen_from',
  label: 'Seen from',
  type: 'single_choice',
  choices: ['the front', 'the back', 'the side'],
  required: false,
};

const streetObjects: BuiltinTemplate = {
  ref: 'app-street-objects',
  name: 'Objects in street scenes',
  description: 'Draw boxes around cars, people and other things in pictures of streets.',
  setup: setup({
    overlap: 1,
    timeLimitMinutes: 20,
    reviewSamplePercent: 50,
    checks: [
      { id: 'none', rule: 'count', severity: 'warning', settings: { min: 1 } },
      notInSeconds(10),
    ],
    instructions: `# Objects in street scenes

Draw one box around **every** object of these types, from the front of the picture to the back.

| Label | What counts |
| --- | --- |
| car | Cars, taxis and vans, parked ones too |
| truck or bus | Lorries, buses, coaches |
| person | Everybody on foot, sitting or standing |
| bicycle or motorbike | With or without a rider |
| traffic light | The housing with the lights, not the pole |
| traffic sign | The plate, seen from the front |

## A good box

- It touches the object on all four sides. No gap, and nothing cut off.
- Mirrors and wheels belong to a car, a bag somebody carries belongs to the person.
- Shadows and reflections do not count.

## Hidden and cut-off objects

- Partly hidden: draw the box around what you **can** see, and say so beside the box.
- Less than about a fifth is visible: leave it out.
- At the edge of the picture: the box ends at the edge.

## What is asked beside a box

- **Light**, for a traffic light: always answer it.
- **Partly hidden** means that another object or the edge of the picture covers a part. Leave it alone when nothing does.
- **Seen from** is the side that faces the camera. In between, take the side you see more of.
- **Number plate**: only when every character can be read.

## People and vehicles together

A rider gets a box of their own, and so does the bicycle. People inside a car do not.

Zoom in for the small ones, and leave out anything smaller than about 8 pixels. If nothing of the list is in the picture, hand it in without boxes.`,
    schema: {
      kind: 'bbox',
      imageField: 'image_url',
      labels: [
        'car',
        'truck or bus',
        'person',
        'bicycle or motorbike',
        'traffic light',
        'traffic sign',
      ],
      minBoxSize: 8,
      attributes: {
        car: [
          cutOff,
          facing,
          { key: 'plate', label: 'Number plate', type: 'short_text', required: false },
        ],
        'truck or bus': [cutOff, facing],
        person: [cutOff],
        'bicycle or motorbike': [cutOff],
        'traffic light': [
          {
            key: 'light',
            label: 'Light',
            type: 'single_choice',
            choices: ['red', 'amber', 'green', 'off or not visible'],
            required: true,
          },
        ],
      },
    },
  }),
  examples: [{ image_url: '/demo/street-1.svg' }, { image_url: '/demo/street-3.svg' }],
};

export const BUILTIN_TEMPLATES: readonly BuiltinTemplate[] = [
  chatRating,
  conversations,
  modelComparison,
  responseRanking,
  moderation,
  invoice,
  imageQuality,
  newsEntities,
  productCategories,
  reviewSentiment,
  streetObjects,
];
