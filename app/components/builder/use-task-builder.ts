import { useMemo, useState } from 'react';

import * as history from '~/domain/history';
import { diffSchema, type SchemaChange, type SchemaUsage } from '~/domain/schema-diff';
import {
  draftProblems,
  readDraft,
  writeDraft,
  type DraftProblem,
  type ReadDraft,
  type TaskDraft,
} from '~/domain/task-builder';
import { parseTaskSchema, type ParseResult } from '~/domain/task-schema';

/** One step of the builder: the schema text, the component picked with it, and what the step did. */
type Step = { text: string; picked: number | null; said?: string };

export type EditOptions = {
  /** steps in a row with the same tag are one undo step: typing in one field */
  tag?: string;
  /** the component to pick; left out, the pick stays */
  picked?: number | null;
  /** what the live region says */
  said?: string;
};

export type TaskBuilderState = {
  /** the schema as JSON: what the form posts, and what both tabs edit */
  text: string;
  read: ReadDraft;
  problems: DraftProblem[];
  /** the text checked the way the server checks it */
  checked: ParseResult;
  /** what the edit changes compared with the saved schema, and what it would break */
  changes: SchemaChange[];
  /** the saved schema and what stored work uses from it; null for a new project */
  saved: { draft: TaskDraft; usage: SchemaUsage } | null;
  picked: number | null;
  said: string;
  canUndo: boolean;
  canRedo: boolean;
  edit: (draft: TaskDraft, options?: EditOptions) => void;
  type: (text: string) => void;
  pick: (index: number | null) => void;
  say: (said: string) => void;
  undo: () => void;
  redo: () => void;
};

const sentence = (word: string, said?: string) => (said ? `${word}: ${said}` : `${word}.`);

/**
 * The state of the task builder. There is one: the schema text with its
 * history. The controls read it as a draft and write it back, so switching
 * between the builder and the JSON never has two versions to agree on.
 */
export function useTaskBuilder(initial: string, usage?: SchemaUsage): TaskBuilderState {
  const [steps, setSteps] = useState(() =>
    history.startHistory<Step>({ text: initial, picked: null }),
  );
  const [said, setSaid] = useState('');
  const { text, picked } = steps.present;

  const read = useMemo(() => readDraft(text), [text]);
  const checked = useMemo(() => parseTaskSchema(text), [text]);
  // a schema that passed is not checked a second time for what is wrong with it
  const problems = useMemo(
    () => (read.ok && !checked.ok ? draftProblems(read.draft) : []),
    [read, checked.ok],
  );
  const saved = useMemo(() => {
    const before = readDraft(initial);
    return usage && before.ok ? { draft: before.draft, usage } : null;
  }, [initial, usage]);
  const changes = useMemo(() => {
    const before = usage ? parseTaskSchema(initial) : null;
    if (!usage || !before?.ok || !checked.ok) return [];
    return diffSchema(before.schema, checked.schema, usage);
  }, [initial, usage, checked]);

  const canUndo = history.canUndo(steps);
  const canRedo = history.canRedo(steps);

  return {
    text,
    read,
    problems,
    checked,
    changes,
    saved,
    picked,
    said,
    canUndo,
    canRedo,
    edit: (draft, options = {}) => {
      const next = writeDraft(draft);
      if (options.said) setSaid(options.said);
      setSteps((s) =>
        history.commit(
          s,
          {
            text: next,
            picked: options.picked === undefined ? s.present.picked : options.picked,
            said: options.said,
          },
          options.tag ?? null,
        ),
      );
    },
    type: (next) => setSteps((s) => history.commit(s, { text: next, picked: null }, 'json')),
    pick: (index) =>
      setSteps((s) =>
        s.present.picked === index ? s : history.amend(s, { ...s.present, picked: index }),
      ),
    say: setSaid,
    undo: () => {
      if (!canUndo) return;
      setSaid(sentence('Undone', steps.present.said));
      setSteps(history.undo(steps));
    },
    redo: () => {
      if (!canRedo) return;
      const next = history.redo(steps);
      setSaid(sentence('Redone', next.present.said));
      setSteps(next);
    },
  };
}
