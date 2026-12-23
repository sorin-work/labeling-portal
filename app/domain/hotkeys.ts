import { hasAttributes, MAX_ATTRIBUTE_CHOICES, mostChoices } from './attributes';
import { MAX_TAGS } from './conversation-schema';
import { mostOptions } from './form-answer';
import { isTree, labelTree, type Labeled, type LabelNode } from './label-tree';
import { MAX_RESPONSES } from './ranking-schema';
import { TOP_SCORE } from './rubric';
import {
  isClassification,
  KIND_LABELS,
  type ConversationSchema,
  type RankingSchema,
  type SchemaKind,
  type TaskSchema,
} from './task-schema';

/**
 * The one key map of the app. Every keyboard shortcut is a row in the tables
 * below: which page or labeling kind it belongs to, the action, the keys and
 * the words the cheat sheet shows. The key handlers, the cheat sheet behind
 * "?" and the hints next to buttons all read these tables, so they cannot
 * drift apart. New shortcuts are added here first; `tests/unit/hotkeys.test.ts`
 * fails when a key ends up with two meanings on one page.
 *
 * Key names: digits are '0' to '9', letters are lower case, other keys use
 * their `KeyboardEvent.key` name ('Delete', 'Escape', '?', 'ArrowLeft').
 * 'Mod+' is Ctrl or Cmd, and only 'Mod+Enter', 'Mod+z', 'Mod+Shift+z',
 * 'Mod+y' and 'Mod+k' exist. 'Shift+' is only written for the arrow keys and Tab; elsewhere Shift
 * is part of typing the character. '*' stands for any other key.
 */

export type Page = 'work' | 'review' | 'revise' | 'qualityAudit';

/** A part of an interface whose digits mean something else than in the rest of it. */
export type Within = 'attributes' | 'scores';

export type KeyBinding = {
  action: string;
  keys: readonly string[];
  /** what the cheat sheet says the keys do */
  label: string;
  /** limited to one mode of its page (see `PAGES`); left out: every mode */
  when?: string;
  /** also works while the cursor is in a text field */
  typing?: boolean;
  /** belongs to the open cheat sheet; nothing else works while it is open */
  dialog?: boolean;
  /** throws work away: never on a plain letter or digit, see the tests */
  destructive?: boolean;
  /**
   * Hands something in for good: a task, a skip, a review decision. Such a
   * key must name the one mode it belongs to (`when`), so that it can never
   * commit something else than what is on the screen.
   */
  commits?: boolean;
  /** interface keys: also works in a read-only view */
  readOnly?: boolean;
  /** keeps acting while the key is held down (moving a box, zooming) */
  repeat?: boolean;
  /**
   * Only while the focus is on the questions about one box or entity, or on
   * the scores of a ranking. In there
   * the other interface keys rest, but for undo and redo: a digit answers the
   * question and does not change the label of the box it is about.
   */
  within?: Within;
  /** page keys: not in there, where the key goes back to the box */
  outside?: 'attributes';
  /**
   * Listed in the cheat sheet but not handled through the key map: the browser
   * does it (Tab), it only means something while the pointer is down, or the
   * box the cursor is in handles it before the page sees it (a comment).
   */
  passive?: boolean;
};

const ARROWS = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'];

// ---------- label keys ----------

/**
 * Letters that mean something else somewhere and are therefore never a label
 * key: a, e and s are page keys; f, n and r belong to the box interface (fit
 * to view, new box, resize). Skipping them everywhere keeps a label on the
 * same key on every page.
 */
const NOT_LABEL_LETTERS = 'aefnrs';

/** 1 to 9, 0 for the tenth label, then the free letters. */
export const LABEL_KEYS: readonly string[] = [...'1234567890abcdefghijklmnopqrstuvwxyz'].filter(
  (key) => !NOT_LABEL_LETTERS.includes(key),
);

/** The keys for `count` labels, in label order. Labels past the last key have none. */
export function labelKeys(count: number): string[] {
  return LABEL_KEYS.slice(0, Math.max(0, count));
}

/** Letters the conversation interface needs itself, for going around and for the wrong turn. */
const CONVERSATION_LETTERS = 'jkugxw';

/** The keys of the tags of a turn: letters, as the digits are for the ratings. */
export const TAG_KEYS: readonly string[] = LABEL_KEYS.filter(
  (key) => /[a-z]/.test(key) && !CONVERSATION_LETTERS.includes(key),
).slice(0, MAX_TAGS);

// ---------- the tables ----------

/** Work on every page of the app, whatever has the focus: the menu is in the header. */
const APP_KEYS: KeyBinding[] = [
  {
    action: 'search',
    keys: ['Mod+k'],
    label: 'Search, or go to any page (on a Mac Cmd + K)',
    typing: true,
  },
];

const HELP_KEYS: KeyBinding[] = [
  { action: 'help', keys: ['?'], label: 'Show this list' },
  { action: 'closeHelp', keys: ['?', 'Escape'], label: 'Close this list', dialog: true },
];

/** In a row's keys: every key that no other live row of the page takes. */
export const ANY_OTHER_KEY = '*';

/**
 * After a review decision the next submission loads on the same page. Keys
 * that decide are ignored until it has been on screen this long, so a key
 * that is still held or pressed twice cannot decide on work nobody has seen.
 */
export const DECISION_PAUSE_MS = 800;

export function decisionsOpen(shownAt: number, now: number): boolean {
  return now - shownAt >= DECISION_PAUSE_MS;
}

/** "e" on the pages where someone labels; on the review page it starts a fix. */
const INSTRUCTIONS_KEY: KeyBinding = {
  action: 'instructions',
  keys: ['e'],
  label: 'Go to the instructions, and back; in the focus layout: open and close them',
};

/**
 * Keys of a page. `labeling` names the mode in which the keys of the labeling
 * interface are on: while the skip form is open, or while a reviewer only
 * looks at a submission, the interface keys are off and the page may use the
 * same key for something else ("a" is for approving, and picks response A in
 * a fix).
 *
 * Ctrl or Cmd with Enter always commits what the current mode is about: the
 * task while labeling, the skip while the skip form is open. A review
 * decision takes two keys: "a" only arms the approval and Enter records it.
 *
 * The audit view never edits an answer, so its `labeling` is null.
 */
export const PAGES: Record<Page, { labeling: string | null; keys: KeyBinding[] }> = {
  work: {
    labeling: 'labeling',
    keys: [
      {
        action: 'submit',
        keys: ['Mod+Enter'],
        label: 'Submit and go to the next task',
        when: 'labeling',
        typing: true,
        commits: true,
      },
      { action: 'skip', keys: ['s'], label: 'Open the skip form', when: 'labeling' },
      {
        action: 'confirmSkip',
        keys: ['Mod+Enter'],
        label: 'In the skip form: skip the task',
        when: 'skipping',
        typing: true,
        commits: true,
      },
      {
        action: 'closeSkip',
        keys: ['Escape'],
        label: 'Close the skip form',
        when: 'skipping',
        typing: true,
      },
      {
        action: 'postComment',
        keys: ['Mod+Enter'],
        label: 'In a comment: post it',
        passive: true,
      },
      INSTRUCTIONS_KEY,
    ],
  },
  review: {
    labeling: 'fixing',
    keys: [
      {
        action: 'score',
        keys: ['1', '2', '3', '4', '5'],
        label: 'Set the quality score',
        when: 'viewing',
      },
      {
        action: 'armApprove',
        keys: ['a'],
        label: 'Get ready to approve: Enter then approves',
        when: 'viewing',
      },
      {
        action: 'approve',
        keys: ['Enter'],
        label: 'After a: approve',
        when: 'approving',
        commits: true,
      },
      {
        action: 'disarm',
        keys: ['Escape', ANY_OTHER_KEY],
        label: 'After a: do not approve',
        when: 'approving',
        typing: true,
      },
      {
        action: 'feedback',
        keys: ['s'],
        label: 'Go to the feedback box, to send the work back',
        when: 'viewing',
      },
      {
        action: 'categories',
        keys: ['w'],
        label: 'Go to what was wrong, to pick from the list',
        when: 'viewing',
      },
      {
        action: 'pickCategory',
        keys: ['1', '2', '3', '4', '5', '6', '7', '8', '9'],
        label: 'In what was wrong: pick the one with that number, or take it off',
        when: 'picking',
      },
      {
        action: 'feedback',
        keys: ['s'],
        label: 'In what was wrong: go on to the feedback box',
        when: 'picking',
      },
      {
        action: 'leaveCategories',
        keys: ['Escape'],
        label: 'In what was wrong: leave it',
        when: 'picking',
      },
      { action: 'fix', keys: ['e'], label: 'Fix it myself', when: 'viewing' },
      { action: 'compare', keys: ['c'], label: 'Go to the comparison', when: 'viewing' },
      {
        action: 'cancelFix',
        keys: ['Escape'],
        label: 'Cancel the fix',
        when: 'fixing',
        outside: 'attributes',
      },
      // not "w", which a project with many labels has as a label key
      {
        action: 'categories',
        keys: ['s'],
        label: 'Go to what was wrong, to pick from the list',
        when: 'fixing',
      },
      {
        action: 'postComment',
        keys: ['Mod+Enter'],
        label: 'In a comment: post it',
        passive: true,
      },
    ],
  },
  // 'auditing' while the findings can be written, 'looking' while they cannot
  qualityAudit: {
    labeling: null,
    keys: [
      { action: 'nextItem', keys: ['n'], label: 'Next item' },
      { action: 'previousItem', keys: ['p'], label: 'Previous item' },
      { action: 'verdictRight', keys: ['r'], label: 'The answer is right', when: 'auditing' },
      { action: 'verdictWrong', keys: ['w'], label: 'The answer is wrong', when: 'auditing' },
      {
        action: 'addFinding',
        keys: ['1', '2', '3', '4', '5', '6', '7', '8', '9'],
        label: 'Add a finding of the category with that number',
        when: 'auditing',
      },
      { action: 'auditNote', keys: ['e'], label: 'Go to the note', when: 'auditing' },
      {
        action: 'saveAudit',
        keys: ['Mod+Enter'],
        label: 'Save, and go to the next open item',
        when: 'auditing',
        typing: true,
        commits: true,
      },
    ],
  },
  revise: {
    labeling: 'labeling',
    keys: [
      INSTRUCTIONS_KEY,
      {
        action: 'postComment',
        keys: ['Mod+Enter'],
        label: 'In a comment: post it',
        passive: true,
      },
    ],
  },
};

/** For the questions about one box or entity. A project without any does not have these rows. */
const attributeKeys = (object: string): KeyBinding[] => [
  {
    action: 'attributes',
    keys: ['a'],
    label: `Go to the questions about the ${object}`,
  },
  {
    action: 'choice',
    keys: LABEL_KEYS.slice(0, MAX_ATTRIBUTE_CHOICES),
    label: 'In the questions: give the first, second, … answer and go on; again to take it off',
    within: 'attributes',
  },
  {
    action: 'onward',
    keys: ['Enter'],
    label: `In the questions: go on to the next, and after the last back to the ${object}`,
    within: 'attributes',
    typing: true,
  },
  {
    action: 'leave',
    keys: ['Escape'],
    label: `In the questions: go back to the ${object}`,
    within: 'attributes',
    typing: true,
  },
];

const ATTRIBUTE_ACTIONS = ['attributes', 'choice', 'onward', 'leave'];

/** What still works while the focus is on the questions about an object. */
const WITH_ATTRIBUTES = ['undo', 'redo'];

/** Keys of each labeling interface. The label keys are cut to the project's labels. */
export const INTERFACE_KEYS: Record<SchemaKind, KeyBinding[]> = {
  text_classification: [{ action: 'label', keys: LABEL_KEYS, label: 'Pick a label' }],
  image_classification: [{ action: 'label', keys: LABEL_KEYS, label: 'Pick a label' }],
  ner: [
    {
      action: 'label',
      keys: LABEL_KEYS,
      label: 'Choose the entity type, or change the type of the selected span',
    },
    // Not Backspace: a reviewer who clicks a span leaves the feedback box, and
    // the next Backspace is meant for text.
    { action: 'remove', keys: ['Delete'], label: 'Remove the selected span', destructive: true },
    { action: 'undo', keys: ['Mod+z'], label: 'Undo' },
    { action: 'redo', keys: ['Mod+Shift+z', 'Mod+y'], label: 'Redo' },
    // The text keys only act while the text has focus (Tab to it); anywhere
    // else the arrows and Enter keep what they do.
    {
      action: 'cursor',
      keys: ['ArrowLeft', 'ArrowRight'],
      label: 'In the text: go to the previous or the next word',
      repeat: true,
    },
    {
      action: 'extend',
      keys: ['Shift+ArrowLeft', 'Shift+ArrowRight'],
      label: 'In the text: select one word more or less',
      repeat: true,
    },
    {
      action: 'mark',
      keys: ['Enter'],
      label: 'In the text: mark the selected words as the entity type',
    },
    ...attributeKeys('selected span, or the last one marked'),
  ],
  pairwise: [
    {
      action: 'score',
      keys: ['1', '2', '3', '4', '5'],
      label: 'Score the row that has focus, or the first empty one, and move on',
    },
    { action: 'preferA', keys: ['a'], label: 'A is better' },
    { action: 'preferB', keys: ['b'], label: 'B is better' },
    { action: 'preferTie', keys: ['t'], label: 'About the same' },
  ],
  bbox: [
    {
      action: 'label',
      keys: LABEL_KEYS,
      label: 'Choose the box label, or relabel the selected box',
    },
    { action: 'new', keys: ['n'], label: 'Put a new box in the middle of the view' },
    {
      action: 'select',
      keys: ['Tab', 'Shift+Tab'],
      label: 'Go to the next or the previous box',
      passive: true,
    },
    {
      action: 'nudge',
      keys: ARROWS,
      label: 'Move the box that has focus by one pixel',
      repeat: true,
    },
    {
      action: 'nudgeFar',
      keys: ARROWS.map((key) => `Shift+${key}`),
      label: 'Move it by ten pixels',
      repeat: true,
    },
    {
      action: 'resizeMode',
      keys: ['r'],
      label: 'Make the arrows resize the box instead of moving it, and back',
    },
    {
      action: 'remove',
      keys: ['Delete', 'Backspace'],
      label: 'Remove the selected box',
      destructive: true,
    },
    { action: 'undo', keys: ['Mod+z'], label: 'Undo' },
    { action: 'redo', keys: ['Mod+Shift+z', 'Mod+y'], label: 'Redo' },
    { action: 'zoomIn', keys: ['+', '='], label: 'Zoom in', readOnly: true, repeat: true },
    { action: 'zoomOut', keys: ['-'], label: 'Zoom out', readOnly: true, repeat: true },
    { action: 'fit', keys: ['f'], label: 'Fit the whole image', readOnly: true },
    {
      action: 'pan',
      keys: ['Space'],
      label: 'Hold and drag to move a zoomed view',
      readOnly: true,
      passive: true,
    },
    {
      action: 'cancelDrag',
      keys: ['Escape'],
      label: 'While dragging: put the box back',
      passive: true,
    },
    ...attributeKeys('selected box'),
  ],
  // The row keeps the action of the label keys: it is cut to the most
  // options one question has. Text and number boxes take what is typed.
  form: [
    {
      action: 'label',
      keys: LABEL_KEYS,
      label:
        'Answer the question that has focus, or the first open one, with its first, second, … option',
    },
  ],
  // The keys for going from turn to turn also work where the answer is only
  // looked at. The others are cut to what the project asks (`interfaceKeys`).
  conversation: [
    { action: 'nextTurn', keys: ['j'], label: 'Next answer to rate', readOnly: true, repeat: true },
    {
      action: 'previousTurn',
      keys: ['k'],
      label: 'Previous answer',
      readOnly: true,
      repeat: true,
    },
    { action: 'openTurn', keys: ['u'], label: 'First answer that is not rated yet' },
    {
      action: 'score',
      keys: LABEL_KEYS.slice(0, 10),
      label: 'Rate the row that has focus, or the first empty one of the turn (0 is 10)',
    },
    {
      action: 'tag',
      keys: TAG_KEYS,
      label: 'Put the tag with that letter on the turn, or take it off',
    },
    { action: 'wrongHere', keys: ['x'], label: 'It went wrong at this turn' },
    { action: 'wrongNowhere', keys: ['g'], label: 'It did not go wrong' },
    { action: 'rewrite', keys: ['w'], label: 'Write a better answer for this turn' },
  ],
  // The arrows, `t` and Delete are for the response that has the focus in the
  // order; a digit puts it there. Cut to what the project has (`interfaceKeys`).
  ranking: [
    {
      action: 'pick',
      keys: LABEL_KEYS.slice(0, MAX_RESPONSES),
      label: 'Give response A, B, … the next place, or go to it if it has one',
    },
    {
      action: 'better',
      keys: ['ArrowLeft', 'ArrowUp'],
      label: 'In the order: move the response one place up',
    },
    {
      action: 'worse',
      keys: ['ArrowRight', 'ArrowDown'],
      label: 'In the order: move the response one place down',
    },
    {
      action: 'tie',
      keys: ['t'],
      label: 'In the order: share the place above, or leave a shared place',
    },
    {
      action: 'remove',
      keys: ['Delete'],
      label: 'In the order: take the response out again',
      destructive: true,
    },
    { action: 'scores', keys: ['g'], label: 'Go to the scores' },
    {
      action: 'score',
      keys: LABEL_KEYS.slice(0, TOP_SCORE),
      label: 'In the scores: score the row that has focus, and move on',
      within: 'scores',
    },
    {
      action: 'order',
      keys: ['g'],
      label: 'In the scores: go back to the order',
      within: 'scores',
    },
  ],
};

/**
 * Classification with labels in a tree. The numbers go to what is on the
 * screen and not to a label, so there are nine of them however many labels
 * the project has. Letters stay free for the way around.
 */
export const LABEL_TREE_KEYS: KeyBinding[] = [
  {
    action: 'label',
    keys: LABEL_KEYS.slice(0, 9),
    label: 'Pick the label with that number on the screen, or open it if it has labels under it',
  },
  { action: 'stop', keys: ['0'], label: 'Pick the branch that is open, without going deeper' },
  { action: 'up', keys: ['u'], label: 'Go up one level' },
  { action: 'find', keys: ['f'], label: 'Find a label by its name' },
  {
    action: 'walk',
    keys: ARROWS,
    label: 'In the list: go through the labels, into one and back up',
    passive: true,
  },
];

function labelTreeKeys(schema: Labeled & { labels: LabelNode[] }): KeyBinding[] {
  const { roots, all } = labelTree(schema.labels);
  const most = Math.max(roots.length, ...all.map((label) => label.children.length));
  return LABEL_TREE_KEYS.flatMap((b): KeyBinding[] => {
    switch (b.action) {
      case 'label':
        return [{ ...b, keys: b.keys.slice(0, most) }];
      case 'stop':
        return schema.stopAtBranch ? [b] : [];
      default:
        return [b];
    }
  });
}

/**
 * Keys of the task builder on the project form. They belong to the builder and
 * not to the page: they act while the focus is inside it, those with
 * `when: 'canvas'` only while it is on a component of the canvas, and the one
 * with `when: 'full'` only while the builder fills the window.
 */
export const BUILDER_KEYS: KeyBinding[] = [
  {
    action: 'step',
    keys: ['ArrowUp', 'ArrowDown'],
    label: 'Go to the component above or below',
    when: 'canvas',
    repeat: true,
  },
  {
    action: 'ends',
    keys: ['Home', 'End'],
    label: 'Go to the first or the last component',
    when: 'canvas',
  },
  {
    action: 'move',
    keys: ['Shift+ArrowUp', 'Shift+ArrowDown'],
    label: 'Move the component up or down',
    when: 'canvas',
    repeat: true,
  },
  { action: 'properties', keys: ['Enter'], label: 'Go to its properties', when: 'canvas' },
  { action: 'duplicate', keys: ['d'], label: 'Duplicate it', when: 'canvas' },
  {
    action: 'remove',
    keys: ['Delete', 'Backspace'],
    label: 'Remove it (undo brings it back)',
    when: 'canvas',
    destructive: true,
  },
  { action: 'undo', keys: ['Mod+z'], label: 'Undo' },
  { action: 'redo', keys: ['Mod+Shift+z', 'Mod+y'], label: 'Redo' },
  {
    action: 'leaveFull',
    keys: ['Escape'],
    label: 'Leave the full size',
    when: 'full',
    typing: true,
  },
];

/** The builder action a key stands for, or null. `index` is its place in the row. */
export function builderAction(
  key: string,
  context: { canvas: boolean; full: boolean; typing: boolean; repeat?: boolean },
): InterfaceHit | null {
  for (const binding of BUILDER_KEYS) {
    const index = binding.keys.indexOf(key);
    if (index < 0) continue;
    if (context.typing && !binding.typing) continue;
    if (context.repeat && !binding.repeat) continue;
    if (binding.when === 'canvas' && !context.canvas) continue;
    if (binding.when === 'full' && !context.full) continue;
    return { action: binding.action, index };
  }
  return null;
}

/** The builder's keys with their words, for the list under the canvas. */
export function builderHelp(): HelpSection['rows'] {
  return BUILDER_KEYS.map((b) => ({ keys: showKeys(b.keys), label: b.label }));
}

/** The keys of a page, with those of every page. Pages without keys still have "?" and Ctrl+K. */
export function pageKeys(page: Page | null): KeyBinding[] {
  return [...(page ? PAGES[page].keys : []), ...APP_KEYS, ...HELP_KEYS];
}

function labelCount(schema: TaskSchema): number {
  switch (schema.kind) {
    case 'text_classification':
    case 'image_classification':
    case 'bbox':
      return schema.labels.length;
    case 'ner':
      return schema.entities.length;
    case 'pairwise':
      return 0;
    case 'form':
      return mostOptions(schema);
    // its keys have rows of their own
    case 'conversation':
      return 0;
    case 'ranking':
      return 0;
  }
}

/** The keys of a conversation, without those for what the project does not ask. */
function conversationKeys(schema: ConversationSchema): KeyBinding[] {
  const rates = schema.dimensions.length > 0;
  return INTERFACE_KEYS.conversation.flatMap((b): KeyBinding[] => {
    switch (b.action) {
      case 'openTurn':
        return rates ? [b] : [];
      case 'score':
        return rates || schema.overall.length > 0
          ? [
              {
                ...b,
                keys: b.keys.slice(0, schema.scale),
                label: schema.scale === 10 ? b.label : b.label.replace(' (0 is 10)', ''),
              },
            ]
          : [];
      case 'tag':
        return schema.tags.length > 0 ? [{ ...b, keys: b.keys.slice(0, schema.tags.length) }] : [];
      case 'wrongHere':
      case 'wrongNowhere':
        return schema.markWrongTurn ? [b] : [];
      case 'rewrite':
        return schema.rewrite ? [b] : [];
      default:
        return [b];
    }
  });
}

function rankingKeys(schema: RankingSchema): KeyBinding[] {
  return INTERFACE_KEYS.ranking.flatMap((b): KeyBinding[] => {
    switch (b.action) {
      case 'pick':
        return [{ ...b, keys: b.keys.slice(0, schema.responseFields.length) }];
      case 'tie':
        return schema.allowTies ? [b] : [];
      case 'scores':
      case 'score':
      case 'order':
        return schema.dimensions.length > 0 ? [b] : [];
      default:
        return [b];
    }
  });
}

/** The interface keys for one project: as many label keys as it has labels, no tie key without ties. */
export function interfaceKeys(schema: TaskSchema): KeyBinding[] {
  if (schema.kind === 'conversation') return conversationKeys(schema);
  if (schema.kind === 'ranking') return rankingKeys(schema);
  if (isClassification(schema) && isTree(schema.labels)) {
    return labelTreeKeys({ ...schema, labels: schema.labels });
  }
  return INTERFACE_KEYS[schema.kind]
    .filter((b) => b.action !== 'preferTie' || (schema.kind === 'pairwise' && schema.allowTie))
    .filter((b) => !ATTRIBUTE_ACTIONS.includes(b.action) || hasAttributes(schema))
    .map((b) => {
      if (b.action === 'label') return { ...b, keys: labelKeys(labelCount(schema)) };
      // a project that only asks for texts has no answers to pick
      if (b.action === 'choice') return { ...b, keys: labelKeys(mostChoices(schema)) };
      return b;
    });
}

/** True when a read-only interface of this kind still has keys (to look around, not to edit). */
export function hasReadOnlyKeys(schema: TaskSchema): boolean {
  return INTERFACE_KEYS[schema.kind].some((b) => b.readOnly && !b.passive);
}

// ---------- from a key press to an action ----------

export type KeyPress = {
  key: string;
  code: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  isComposing?: boolean;
};

/** Pressed on their own they are not a key press for the map. */
const MODIFIER_KEYS = ['Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'CapsLock', 'Fn', 'OS'];

/** Characters the key map uses as themselves. On some layouts they are Shift with a digit key. */
const SYMBOL_KEYS = ['?', '+', '-', '='];

/**
 * The name a key press has in the key map, or null when it is not for the
 * app: a modifier on its own, text being composed, or anything with Ctrl, Cmd
 * or Alt, which belong to the browser and to screen readers. The exceptions
 * are Ctrl or Cmd with Enter (hand in) and with Z (undo, redo with Shift),
 * which the browser only uses inside text boxes, and there the key map leaves
 * them alone, and the key of the search: Cmd with K on a Mac, where Ctrl with
 * K deletes the rest of the line in a text box, and Ctrl with K elsewhere.
 *
 * A digit is taken as typed, so a layout with its digits in another order
 * gets the label it shows. Only when the key did not type a digit is the
 * physical key read: that makes the digit row work on layouts where it needs
 * Shift (AZERTY). The number pad types digits while Num Lock is on. A symbol
 * the map uses wins when it is typed with Shift on a digit key ("?" on
 * Shift+6, "+" on Shift+1). Without Shift the digit wins, which costs AZERTY
 * its "-" on the 6 key; the number pad has another.
 */
export function keyName(press: KeyPress, mac = false): string | null {
  if (press.isComposing || press.altKey) return null;
  if (MODIFIER_KEYS.includes(press.key)) return null;
  if (press.ctrlKey || press.metaKey) {
    if (press.key === 'Enter') return 'Mod+Enter';
    if (press.key.toLowerCase() === 'z') return press.shiftKey ? 'Mod+Shift+z' : 'Mod+z';
    // the other common redo key
    if (press.key.toLowerCase() === 'y' && !press.shiftKey) return 'Mod+y';
    if (press.key.toLowerCase() === 'k' && !press.shiftKey) {
      return Boolean(press.metaKey) === mac && Boolean(press.ctrlKey) !== mac ? 'Mod+k' : null;
    }
    return null;
  }
  if (/^\d$/.test(press.key)) return press.key;
  const digit = /^Digit(\d)$/.exec(press.code);
  if (digit) return press.shiftKey && SYMBOL_KEYS.includes(press.key) ? press.key : digit[1];
  if (press.shiftKey && (ARROWS.includes(press.key) || press.key === 'Tab')) {
    return `Shift+${press.key}`;
  }
  return press.key.length === 1 ? press.key.toLowerCase() : press.key;
}

/** What the key handler needs to know about the element that has focus. */
export type FocusTarget = { tag: string; type?: string | null; editable?: boolean };

const INPUTS_WITHOUT_TEXT = [
  'checkbox',
  'radio',
  'button',
  'submit',
  'reset',
  'image',
  'file',
  'range',
  'color',
];

/**
 * True when typing goes into the element: text inputs, textareas, selects and
 * editable content. A focused radio button or checkbox is not text entry, so
 * shortcuts keep working there.
 */
export function isTextEntry(target: FocusTarget | null): boolean {
  if (!target) return false;
  if (target.editable) return true;
  const tag = target.tag.toUpperCase();
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return tag === 'INPUT' && !INPUTS_WITHOUT_TEXT.includes((target.type ?? 'text').toLowerCase());
}

/**
 * Keys that the focused control uses itself and that a shortcut must never
 * take away: the arrows and Space in a radio group, Space on a checkbox,
 * Enter and Space on a button or link.
 */
export function isNativeKey(target: FocusTarget | null, key: string): boolean {
  if (!target) return false;
  const tag = target.tag.toUpperCase();
  const type = (target.type ?? '').toLowerCase();
  if (tag === 'INPUT' && (type === 'radio' || type === 'range')) {
    return ARROWS.includes(key) || key === ' ';
  }
  if (tag === 'INPUT' && type === 'checkbox') return key === ' ';
  if (tag === 'BUTTON' || tag === 'A' || tag === 'SUMMARY') return key === 'Enter' || key === ' ';
  return false;
}

export type KeyContext = {
  /** the page's keys and the mode it is in; null on a page without keys of its own */
  page: { name: Page; mode: string } | null;
  /** the cheat sheet is open */
  dialog: boolean;
  /** the cursor is in a text field */
  typing: boolean;
  /** the key is being held down and this is one of its repeats */
  repeat?: boolean;
  /** the focus is on the questions about one box or entity, or on the scores of a ranking */
  within?: Within | null;
};

function isLive(binding: KeyBinding, context: KeyContext): boolean {
  if (binding.passive) return false;
  if (context.repeat && !binding.repeat) return false;
  // first of all: what is typed into a text box is text, also "?" and Escape
  // while the cheat sheet is open
  if (context.typing && !binding.typing) return false;
  if (context.dialog) return binding.dialog === true;
  if (binding.dialog) return false;
  if (binding.outside && binding.outside === context.within) return false;
  return binding.when === undefined || binding.when === context.page?.mode;
}

function livePageKeys(context: KeyContext): KeyBinding[] {
  return pageKeys(context.page?.name ?? null).filter((b) => isLive(b, context));
}

/** True while the page lets the labeling interface have its keys. */
export function interfaceKeysOn(context: KeyContext): boolean {
  if (context.dialog || context.typing) return false;
  return !context.page || PAGES[context.page.name].labeling === context.page.mode;
}

type InterfaceContext = KeyContext & { readOnly: boolean };

/**
 * An interface that can be edited has all its keys, or none while the page
 * holds them back (the skip form is open). A read-only one has only the keys
 * marked `readOnly`: looking around, never changing.
 */
function liveInterfaceKeys(schema: TaskSchema, context: InterfaceContext): KeyBinding[] {
  if (context.dialog) return [];
  if (!context.readOnly && !interfaceKeysOn({ ...context, typing: false })) return [];
  return interfaceKeys(schema).filter((b) => {
    if (b.passive || (context.repeat && !b.repeat) || (context.readOnly && !b.readOnly)) {
      return false;
    }
    if (context.typing && !b.typing) return false;
    if (context.within) return b.within === context.within || WITH_ATTRIBUTES.includes(b.action);
    return !b.within;
  });
}

/** The page action a key stands for right now, or null. */
export function pageAction(key: string, context: KeyContext): string | null {
  const live = livePageKeys(context);
  const hit =
    live.find((b) => b.keys.includes(key)) ?? live.find((b) => b.keys.includes(ANY_OTHER_KEY));
  return hit?.action ?? null;
}

/** `index` is the position of the key in its row: the label, or the score minus one. */
export type InterfaceHit = { action: string; index: number };

/** The interface action a key stands for right now, or null. */
export function interfaceAction(
  schema: TaskSchema,
  key: string,
  context: InterfaceContext,
): InterfaceHit | null {
  for (const binding of liveInterfaceKeys(schema, context)) {
    const index = binding.keys.indexOf(key);
    if (index >= 0) return { action: binding.action, index };
  }
  return null;
}

/**
 * Every key that does something in one situation, page and interface
 * together. A key that shows up twice here has two meanings at once.
 */
export function liveKeys(
  schema: TaskSchema,
  context: InterfaceContext,
): Array<{ key: string; action: string }> {
  return [...livePageKeys(context), ...liveInterfaceKeys(schema, context)].flatMap((b) =>
    b.keys.map((key) => ({ key, action: b.action })),
  );
}

/**
 * Which interface the keys go to. A page with one interface has no choice to
 * make. With several (the qualification test) it is the one whose card holds
 * the focus or was clicked last, and none before that: a key must never
 * change an answer that the person is not looking at.
 */
export function activeInterface<T>(mounted: readonly T[], lastUsed: T | null): T | null {
  if (mounted.length === 1) return mounted[0];
  return lastUsed !== null && mounted.includes(lastUsed) ? lastUsed : null;
}

// ---------- pairwise: typing the rubric ----------

export type ScoreGroup = { dimension: string; side: 'a' | 'b' };
type Scores = { a: Record<string, number>; b: Record<string, number> };

/** The order in which typed scores fill the rubric: A, then B, for each dimension. */
export function scoreGroups(dimensions: readonly string[]): ScoreGroup[] {
  return dimensions.flatMap((dimension) => [
    { dimension, side: 'a' as const },
    { dimension, side: 'b' as const },
  ]);
}

const sameGroup = (a: ScoreGroup, b: ScoreGroup) =>
  a.dimension === b.dimension && a.side === b.side;

/** Where a typed score goes: the group that has focus, else the first one without a score. */
export function scoreTarget(
  groups: readonly ScoreGroup[],
  focused: ScoreGroup | null,
  scores: Scores,
): ScoreGroup | null {
  if (focused) return groups.find((g) => sameGroup(g, focused)) ?? null;
  return groups.find((g) => scores[g.side][g.dimension] === undefined) ?? null;
}

/** The group that takes focus after a score was typed. The last one keeps it. */
export function nextScoreGroup(groups: readonly ScoreGroup[], current: ScoreGroup): ScoreGroup {
  const index = groups.findIndex((g) => sameGroup(g, current));
  return groups[index + 1] ?? current;
}

// ---------- showing keys ----------

const KEY_WORDS: Record<string, string> = {
  'Mod+Enter': 'Ctrl + Enter',
  'Mod+z': 'Ctrl + Z',
  'Mod+Shift+z': 'Ctrl + Shift + Z',
  'Mod+y': 'Ctrl + Y',
  'Mod+k': 'Ctrl + K',
  'Shift+Tab': 'Shift + Tab',
  ArrowLeft: '←',
  ArrowRight: '→',
  'Shift+ArrowLeft': 'Shift + ←',
  'Shift+ArrowRight': 'Shift + →',
  ArrowUp: '↑',
  ArrowDown: '↓',
  'Shift+ArrowUp': 'Shift + ↑',
  'Shift+ArrowDown': 'Shift + ↓',
  Escape: 'Esc',
  [ANY_OTHER_KEY]: 'any other key',
};

/** Keys the way the cheat sheet and the hints print them. */
export function showKeys(keys: readonly string[]): string {
  if (keys.length === ARROWS.length && keys.every((key) => ARROWS.includes(key))) return 'Arrows';
  if (keys.length === ARROWS.length && keys.every((key) => ARROWS.includes(key.slice(6)))) {
    return 'Shift + arrows';
  }
  const labels = keys.length > 0 && keys.every((key, i) => key === LABEL_KEYS[i]);
  if (labels && keys.length > 10) return '1 - 9, 0, then the letter on the label';
  if (labels && keys.length === 10) return '1 - 9, 0';
  if (labels && keys.length > 2) return `1 - ${keys.length}`;
  return keys.map((key) => KEY_WORDS[key] ?? key).join(' / ');
}

/** The keys of a page action, for the hint next to its button; `mode` when they differ by mode. */
export function pageShortcut(page: Page, action: string, mode?: string): string {
  const row = PAGES[page].keys.find(
    (b) => b.action === action && (mode === undefined || b.when === mode),
  );
  return showKeys(row?.keys ?? []);
}

/** The keys of some interface actions of a project, for the hint next to the controls. */
export function interfaceShortcut(schema: TaskSchema, actions: string[]): string {
  return interfaceKeys(schema)
    .filter((b) => actions.includes(b.action))
    .map((b) => showKeys(b.keys))
    .join(', ');
}

export type HelpSection = { title: string; rows: Array<{ keys: string; label: string }> };

/** The cheat sheet for a page and a project, straight from the tables. */
export function helpSections(page: Page | null, schema: TaskSchema): HelpSection[] {
  const row = (b: KeyBinding) => ({ keys: showKeys(b.keys), label: b.label });
  const interfaceRows = interfaceKeys(schema)
    .filter((b) => b.keys.length > 0)
    .map(row);
  const own = pageKeys(page).filter((b) => !b.dialog);
  const kind = KIND_LABELS[schema.kind];

  if (page === 'review') {
    const fixing = PAGES.review.labeling;
    return [
      { title: 'Review', rows: own.filter((b) => b.when !== fixing).map(row) },
      {
        title: `While fixing: ${kind.toLowerCase()}`,
        rows: [...own.filter((b) => b.when === fixing).map(row), ...interfaceRows],
      },
    ];
  }
  if (page === 'qualityAudit') {
    // the answer is only looked at, so only the keys for looking around
    const looking = interfaceKeys(schema).filter((b) => b.readOnly);
    return [
      { title: 'Audit', rows: own.map(row) },
      ...(looking.length > 0 ? [{ title: kind, rows: looking.map(row) }] : []),
    ];
  }
  return [
    { title: kind, rows: interfaceRows },
    { title: page === 'work' ? 'Task' : 'This page', rows: own.map(row) },
  ];
}
