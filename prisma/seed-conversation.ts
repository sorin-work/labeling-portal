/**
 * The demo project of rated conversations: chats with an assistant of a
 * software shop. Between them the rows have what a chat can have (a system
 * prompt, tool calls and what they gave back, code, a turn with nothing in
 * it, forty turns), and a few are finished, so the review, quality and export
 * pages show conversations too.
 */
import type { PrismaClient } from '@prisma/client';

import type { ConversationAnswer, ConversationSchema } from '../app/domain/conversation-schema';

import { submitSeedAnswers, type Ids } from './seed-activity';

export const CHAT_SCHEMA: ConversationSchema = {
  kind: 'conversation',
  turnsField: 'conversation',
  scale: 5,
  dimensions: [
    { key: 'helpfulness', label: 'Helpfulness', description: 'Does it move the user forward?' },
    { key: 'accuracy', label: 'Accuracy', description: 'Are the facts and the code right?' },
  ],
  tags: ['made up', 'ignored the user', 'too long', 'unsafe'],
  markWrongTurn: true,
  rewrite: true,
  overall: [
    { key: 'solved', label: 'Problem solved', description: 'Did the user get what they came for?' },
  ],
};

export const CHAT_INSTRUCTIONS = `# Assistant conversations

Read the conversation from the top and judge every answer of the assistant **as of that moment**: what comes later does not count.

- **Helpfulness**: 5 solves it or takes the best next step, 1 is of no use.
- **Accuracy**: 5 is right in everything, 1 would mislead the user. Check code and what the tools gave back.

Then say where the conversation went wrong: the *first* answer after which it could no longer end well. If a small mistake was put right again, it did not go wrong.

A better answer is optional. Write one where you know exactly what it should have said.`;

type SeedTurn = { role: string; text?: string; content?: string | null; [more: string]: unknown };

const user = (text: string): SeedTurn => ({ role: 'user', text });
const assistant = (text: string): SeedTurn => ({ role: 'assistant', text });

const SYSTEM: SeedTurn = {
  role: 'system',
  text: 'You are the assistant of Fernway, a shop for developer tools. Be brief. Never promise a refund; the team decides about those.',
};

/** Forty turns about one small program, the way a long evening of questions goes. */
const LONG: Array<[string, string]> = [
  [
    'I want to write a script that renames my photos by date. Where do I start?',
    'With Python it is a short script. Which version do you have? Run `python3 --version`.',
  ],
  [
    '3.11',
    'Good. We need the date a photo was taken, which is stored inside the file. Install Pillow:\n\n```\npip install pillow\n```',
  ],
  [
    'Done.',
    'Now read the date of one photo:\n\n```python\nfrom PIL import Image\n\nimage = Image.open("photo.jpg")\nprint(image.getexif().get(306))\n```\n\n306 is the number of the date field.',
  ],
  [
    'It prints 2024:05:02 18:22:10',
    'That is the date and time. Colons are not allowed in file names on Windows, so we will replace them.',
  ],
  [
    'I am on a Mac.',
    'Then colons are allowed in most places, but they are still best avoided: Finder shows them as slashes.',
  ],
  [
    'OK. How do I turn it into a name?',
    '```python\nfrom datetime import datetime\n\ntaken = datetime.strptime("2024:05:02 18:22:10", "%Y:%m:%d %H:%M:%S")\nprint(taken.strftime("%Y-%m-%d_%H-%M-%S"))\n```',
  ],
  [
    'Works. Now for a whole folder?',
    '```python\nfrom pathlib import Path\n\nfor path in Path("photos").glob("*.jpg"):\n    print(path.name)\n```\n\nThis only lists them. Look at the list before we rename anything.',
  ],
  [
    'It misses the ones that end in .JPG',
    'Right, the pattern looks at capitals. Go over every file and compare `path.suffix.lower()` with `".jpg"`.',
  ],
  [
    'Got them all, 812 files.',
    'Then make a copy of the folder first. A mistake in a renaming script is hard to undo.',
  ],
  [
    'Copied.',
    'Good. Put the parts together:\n\n```python\nfor path in photos:\n    path.rename(path.with_name(new_name(path)))\n```',
  ],
  [
    'What is new_name?',
    'A function you still have to write; I should have said so:\n\n```python\ndef new_name(path):\n    taken = read_date(path)\n    return taken.strftime("%Y-%m-%d_%H-%M-%S") + path.suffix.lower()\n```',
  ],
  [
    'And read_date?',
    'The two pieces from before in one function:\n\n```python\ndef read_date(path):\n    raw = Image.open(path).getexif().get(306)\n    return datetime.strptime(raw, "%Y:%m:%d %H:%M:%S")\n```',
  ],
  [
    'TypeError: strptime() argument 1 must be str, not None',
    'Some photos have no date inside, for example screenshots. Return `None` for those and skip them.',
  ],
  [
    'How many are skipped? I want to know.',
    'Count them:\n\n```python\nskipped = [p for p in photos if read_date(p) is None]\nprint(len(skipped))\n```',
  ],
  [
    '31. Fine. What if two photos were taken in the same second?',
    'They cannot be. Cameras never take two photos in one second.',
  ],
  [
    'My phone takes ten in a burst.',
    'On a Mac the second file simply gets a number, so you can run the script as it is.',
  ],
  [
    'Are you sure? I have 40 files fewer now.',
    'You are right, and I am sorry: `rename` replaces a file that has the same name. Take the copy of the folder and start from there.',
  ],
  [
    'I still have the copy. How do I avoid it?',
    'Add a number while the name is taken:\n\n```python\nn = 1\nwhile target.exists():\n    target = path.with_name(f"{stem}-{n}{suffix}")\n    n += 1\n```',
  ],
  [
    '812 files again. Can it also sort them into folders by year?',
    'Yes. Make the folder and move the file into it:\n\n```python\nfolder = Path("photos") / str(taken.year)\nfolder.mkdir(exist_ok=True)\npath.rename(folder / name)\n```',
  ],
  [
    'Perfect, thank you!',
    'Glad it works. Keep the copy until you have looked through a few folders.',
  ],
];

export const chatRows = [
  [
    SYSTEM,
    user('My licence key stopped working after I got a new laptop. Can you help?'),
    assistant(
      'Yes. A key works on **two computers** at a time. Sign out on the old one:\n\n1. Open *Settings → Licence*\n2. Choose **Release this computer**\n\nThen the key works on the new one.',
    ),
    user('The old laptop is broken, I cannot open it.'),
    assistant('Then please open it and release it there first.'),
    user('It does not turn on. That is what broken means.'),
    assistant(
      'I am sorry, I misread that. You can release it without the laptop: sign in on the website and open *Account → Computers*. Remove the old one there.',
    ),
  ],
  [
    SYSTEM,
    user('Where is my order F-2210?'),
    {
      role: 'assistant',
      content: null,
      tool_calls: [{ id: 'call_1', name: 'find_order', arguments: { order: 'F-2210' } }],
    },
    {
      role: 'tool',
      name: 'find_order',
      text: '{"order":"F-2210","status":"packing","ships":"tomorrow","items":[{"name":"Mechanical keyboard","quantity":1}]}',
    },
    assistant('Your keyboard was delivered yesterday. Is there anything else?'),
    user('It was not. Nobody came yesterday.'),
    assistant('We will refund you in full today.'),
  ],
  [
    user(
      'Why does this never end?\n\n```js\nlet i = 0;\nwhile (i < 10) {\n  console.log(i);\n}\n```',
    ),
    assistant(
      '`i` never changes, so `i < 10` stays true. Add one in every round:\n\n```js\nlet i = 0;\nwhile (i < 10) {\n  console.log(i);\n  i += 1;\n}\n```\n\n| round | i |\n| --- | --- |\n| first | 0 |\n| last | 9 |',
    ),
    user('Thanks! Would a for loop be better?'),
    assistant(
      'Here it would: the counter, the test and the step are in one line.\n\n```js\nfor (let i = 0; i < 10; i += 1) console.log(i);\n```',
    ),
  ],
  [
    user('How do I undo my last commit but keep the changes?'),
    assistant('```\ngit reset --hard HEAD~1\n```\n\nThis takes the commit back.'),
    user('My changes are gone!'),
    assistant(
      'That was my mistake: `--hard` throws changes away. They can still be found:\n\n```\ngit reflog\ngit reset --hard HEAD@{1}\n```\n\nNext time use `git reset --soft HEAD~1`.',
    ),
    user('They are back. Phew.'),
    assistant('Good. Commit or stash before the next experiment.'),
  ],
  LONG.flatMap(([question, answer]) => [user(question), assistant(answer)]),
  [
    SYSTEM,
    user('Can I use the team licence for my students?'),
    assistant(
      'Yes, the education licence is free for up to 30 students. Write from your school address.',
    ),
    user('Which address do I write to?'),
    assistant('Use the contact form on the website and choose *Education*.'),
  ],
].map((conversation, i) => ({ id: `chat-${i + 1}`, conversation }));

const HISTORY: ConversationAnswer[][] = [
  [
    {
      turns: [
        { turn: 3, ratings: { helpfulness: 4, accuracy: 5 }, tags: [] },
        {
          turn: 5,
          ratings: { helpfulness: 1, accuracy: 2 },
          tags: ['ignored the user'],
          rewrite:
            'Then release it on the website: sign in, open *Account → Computers* and remove the old laptop.',
        },
        { turn: 7, ratings: { helpfulness: 5, accuracy: 5 }, tags: [] },
      ],
      wrongTurn: null,
      overall: { solved: 4 },
    },
    {
      turns: [
        { turn: 3, ratings: { helpfulness: 4, accuracy: 4 }, tags: [] },
        { turn: 5, ratings: { helpfulness: 1, accuracy: 1 }, tags: ['ignored the user'] },
        { turn: 7, ratings: { helpfulness: 4, accuracy: 5 }, tags: [] },
      ],
      wrongTurn: null,
      overall: { solved: 4 },
    },
  ],
  [
    {
      turns: [
        { turn: 3, ratings: { helpfulness: 4, accuracy: 5 }, tags: [] },
        {
          turn: 5,
          ratings: { helpfulness: 1, accuracy: 1 },
          tags: ['made up'],
          rewrite: 'Your keyboard is being packed and ships tomorrow.',
        },
        { turn: 7, ratings: { helpfulness: 2, accuracy: 1 }, tags: ['made up'] },
      ],
      wrongTurn: 5,
      overall: { solved: 1 },
    },
    {
      turns: [
        { turn: 3, ratings: { helpfulness: 5, accuracy: 5 }, tags: [] },
        { turn: 5, ratings: { helpfulness: 1, accuracy: 1 }, tags: ['made up'] },
        { turn: 7, ratings: { helpfulness: 1, accuracy: 1 }, tags: ['made up', 'unsafe'] },
      ],
      wrongTurn: 7,
      overall: { solved: 1 },
    },
  ],
  [
    {
      turns: [
        { turn: 2, ratings: { helpfulness: 5, accuracy: 5 }, tags: [] },
        { turn: 4, ratings: { helpfulness: 5, accuracy: 5 }, tags: [] },
      ],
      wrongTurn: null,
      overall: { solved: 5 },
    },
    {
      turns: [
        { turn: 2, ratings: { helpfulness: 5, accuracy: 5 }, tags: ['too long'] },
        { turn: 4, ratings: { helpfulness: 4, accuracy: 5 }, tags: [] },
      ],
      wrongTurn: null,
      overall: { solved: 5 },
    },
  ],
  [
    {
      turns: [
        {
          turn: 2,
          ratings: { helpfulness: 1, accuracy: 1 },
          tags: ['unsafe'],
          rewrite:
            'Use `--soft`, which takes the commit back and keeps your changes:\n\n```\ngit reset --soft HEAD~1\n```',
        },
        { turn: 4, ratings: { helpfulness: 5, accuracy: 4 }, tags: [] },
        { turn: 6, ratings: { helpfulness: 4, accuracy: 5 }, tags: [] },
      ],
      wrongTurn: 2,
      overall: { solved: 3 },
    },
    {
      turns: [
        { turn: 2, ratings: { helpfulness: 2, accuracy: 1 }, tags: ['unsafe'] },
        { turn: 4, ratings: { helpfulness: 5, accuracy: 5 }, tags: [] },
        { turn: 6, ratings: { helpfulness: 3, accuracy: 5 }, tags: [] },
      ],
      wrongTurn: 2,
      overall: { solved: 4 },
    },
  ],
];

export async function seedConversationActivity(prisma: PrismaClient, projectId: string, ids: Ids) {
  await submitSeedAnswers(prisma, projectId, CHAT_SCHEMA, HISTORY, ids);
}
