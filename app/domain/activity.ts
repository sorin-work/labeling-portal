/**
 * The audit trail: the actions it records, the shape of a settings change,
 * and the sentence each entry reads as on the activity tab and `/audit`.
 *
 * Entries never hold a secret or an answer. A password event says who and
 * whose. A settings change holds the instructions as two lengths. A review or
 * a gold edit names the task, not what was answered.
 */
import type { ApiScope } from '@prisma/client';

import { describeScopes } from './api-scopes';
import { describeAudience, joinNames, readAudienceNames } from './audience';
import { describeProposal, isPersonAction } from './automations';
import { checkTitle } from './checks';
import { describeCategoryChanges } from './error-categories';
import { describeCheckChanges, llmModelName } from './llm-check';
import { describeRunEvent, describeSuggestChanges } from './llm-suggest';
import { toolName } from './moving/common';
import { centsToDecimal, formatCents } from './payouts';
import { spokenDuration } from './release-claim';
import { describeSchemaChange } from './schema-diff';
import { sameText } from './text-diff';

/** Every action the trail records, with how the filter on `/audit` names it. */
export const ACTIVITY_ACTIONS = {
  'project.created': 'Project created',
  'project.settings': 'Project settings changed',
  'project.status': 'Project launched, paused or archived',
  'project.instructions_lifted': 'Confirmation of the instructions lifted',
  'project.duplicated': 'Project copied',
  'project.prelabel': 'Suggestion rule changed',
  'project.checks': 'Rule checks changed',
  'project.llm_check': 'Language model check changed',
  'project.llm_trial': 'Language model check tried',
  'project.llm_suggest': 'Suggestions from a language model changed',
  'project.limits': 'Due date or budget changed',
  'project.sorting': 'Client or labels of a project changed',
  'template.saved': 'Project saved as a template',
  'template.imported': 'Project template imported',
  'template.changed': 'Project template renamed',
  'template.removed': 'Project template removed',
  'project.error_categories': 'Categories for what was wrong changed',
  'project.stages': 'Review stages changed',
  'project.model_columns': 'Columns that name the models changed',
  'batch.prelabel': 'Suggestions run again',
  'batch.llm_suggest': 'Language model run over a batch',
  'batch.imported': 'Batch imported',
  'batch.deleted': 'Batch deleted',
  'batch.suggestions': 'Suggested answers handed in',
  'batch.priority': 'Batch priority changed',
  'batch.paused': 'Batch paused',
  'batch.resumed': 'Batch resumed',
  'batch.audience': 'Who a batch is for changed',
  'task.adjudicated': 'Task settled in adjudication',
  'task.escalated': 'Task sent to adjudication',
  'task.moved': 'Tasks moved to another batch',
  'view.shared': 'Shared view of the tasks changed',
  'assignment.released': 'Claim released by a manager',
  'member.added': 'Added to a project',
  'member.removed': 'Removed from a project',
  'member.tags': 'Tags on a project changed',
  'qualification.reset': 'Qualification reset',
  'practice.added': 'Practice tasks added',
  'practice.edited': 'Practice task changed',
  'practice.removed': 'Practice task taken out',
  'practice.restored': 'Practice task brought back',
  'practice.pay': 'Pay for practice',
  'gold.marked': 'Tasks made into gold',
  'gold.created': 'Gold tasks made',
  'gold.edited': 'Gold answer changed',
  'gold.retired': 'Gold task retired',
  'gold.restored': 'Gold task brought back',
  'gold.rescored': 'Gold task rescored',
  'review.decided': 'Review decision',
  'review.spot_checked': 'Spot check',
  'review.hold_released': 'Review reservation released',
  'dispute.resolved': 'Dispute settled',
  'comment.removed': 'Comment removed',
  'person.added': 'Person added',
  'person.invited': 'Invitation sent again',
  'person.role': 'Role changed',
  'person.password': 'Password set by an admin',
  'person.removed': 'Person removed',
  'person.sessions_ended': 'Sessions ended',
  'team.created': 'Team made',
  'team.renamed': 'Team renamed',
  'team.members': 'People put in or taken out of a team',
  'team.deleted': 'Team deleted',
  'account.password': 'Own password changed',
  'account.password_link': 'Password set with a link from a mail',
  'account.two_step': 'Two-step sign-in turned on or off',
  'person.two_step_reset': 'Two-step sign-in reset by an admin',
  'org.created': 'Organisation made',
  'org.start_list': 'List of first steps put away',
  'org.two_step_rule': 'Two-step rule changed',
  'org.mail_hour': 'Hour of the daily mail changed',
  'token.created': 'API token made',
  'token.revoked': 'API token revoked',
  'auth.signed_in': 'Signed in',
  'auth.locked': 'Sign-in locked',
  'auth.two_step_locked': 'Second step locked',
  'dataset.created': 'Version of the dataset made',
  'dataset.renamed': 'Version of the dataset renamed',
  'dataset.deleted': 'Version of the dataset deleted',
  'model_run.created': 'Model run uploaded',
  'model_run.renamed': 'Model run renamed',
  'model_run.deleted': 'Model run deleted',
  'export.labels': 'Labels downloaded',
  'export.scheduled_file': 'File of a scheduled export downloaded',
  'scheduled_export.created': 'Scheduled export made',
  'scheduled_export.changed': 'Scheduled export changed',
  'scheduled_export.switched': 'Scheduled export turned on or off',
  'scheduled_export.started_over': 'Scheduled export starts over',
  'scheduled_export.started': 'Scheduled export started by hand or by an automation',
  'scheduled_export.written': 'Scheduled export wrote a file',
  'scheduled_export.removed': 'Scheduled export removed',
  'export.quality': 'Quality table downloaded',
  'export.model_results': 'Results by model downloaded',
  'export.payouts': 'Pay report downloaded',
  'export.numbers': 'Numbers of all projects downloaded',
  'export.template': 'Project template downloaded',
  'payrun.closed': 'Pay period closed as paid',
  'payline.made': 'Bonus or correction of pay made',
  'payline.decided': 'Bonus or correction of pay decided',
  'org.pay_line_limit': 'Second admin for pay lines changed',
  'quality_audit.created': 'Quality audit made',
  'quality_audit.asked': 'Reviewer asked to audit',
  'quality_audit.unasked': 'Reviewer taken off an audit',
  'quality_audit.closed': 'Quality audit closed',
  'export.quality_audit': 'Quality audit downloaded',
  'automation.created': 'Automation made',
  'automation.changed': 'Automation changed',
  'automation.switched': 'Automation turned on or off',
  'automation.removed': 'Automation removed',
  'automation.turned_off': 'Automation turned itself off',
  'automation.told': 'Automation told people',
  'automation.called': 'Automation called a webhook',
  'automation.proposed': 'Automation proposed something about a person',
  'automation.accepted': 'Proposal of an automation accepted',
  'automation.declined': 'Proposal of an automation declined',
  'hold.ended': 'Measure about a person ended',
  'sign.reviews': 'Reviews asked for after a sign of careless work',
  'sign.put_aside': 'Sign of careless work put aside',
  'webhook.created': 'Webhook made',
  'webhook.changed': 'Webhook changed',
  'webhook.secret': 'New secret for a webhook',
  'webhook.deleted': 'Webhook deleted',
  'client.added': 'Client added to a project',
  'client.removed': 'Client removed from a project',
  'client.export': 'Downloads by clients allowed or stopped',
  'client.accepted': 'Batch accepted by the client',
  'client.sent_back': 'Batch sent back by the client',
  'client.settled': 'Task from the client settled',
  'client.thread': 'Comment thread opened or closed to clients',
  'client.audit': 'Audit result opened or closed to clients',
} as const;

export type ActivityAction = keyof typeof ACTIVITY_ACTIONS;

export function isActivityAction(value: unknown): value is ActivityAction {
  return typeof value === 'string' && Object.hasOwn(ACTIVITY_ACTIONS, value);
}

/** The project settings a `project.settings` entry compares. */
export type ProjectSettings = {
  name: string;
  description: string;
  instructions: string;
  overlap: number;
  timeLimitMinutes: number;
  reviewRequired: boolean;
  reviewSamplePercent: number;
  disputeWindowDays: number;
  goldFeedback: boolean;
  queueOrder: string;
  goldEvery: number | null;
  agreementThreshold: number | null;
  maxExtraAnnotators: number;
  dailyTaskLimit: number | null;
  qualificationRequired: boolean;
  qualificationPassPercent: number;
  payMode: string;
  rateCents: number;
  /** left out by a save that did not have the field */
  reviewRateCents?: number | null;
  workLayout: string;
  workLayoutLocked: boolean;
};

const COMPARED = [
  'name',
  'description',
  'overlap',
  'timeLimitMinutes',
  'reviewRequired',
  'reviewSamplePercent',
  'disputeWindowDays',
  'goldFeedback',
  'queueOrder',
  'goldEvery',
  'agreementThreshold',
  'maxExtraAnnotators',
  'dailyTaskLimit',
  'qualificationRequired',
  'qualificationPassPercent',
  'payMode',
  'rateCents',
  'reviewRateCents',
  'workLayout',
  'workLayoutLocked',
] as const satisfies ReadonlyArray<keyof ProjectSettings>;

export type SettingsChanges = Record<string, [unknown, unknown]>;

/**
 * What a save changed, as `changes` in the shape the roadmap fixed: a field
 * name to `[before, after]`. Fields that stayed the same are left out. The
 * instructions are two lengths, not the text. The schema is not compared
 * here: `updateProject` adds the two schemas under `schema` when the schema
 * diff finds a change, so the entry can be diffed again when it is read.
 */
export function settingsChanges(before: ProjectSettings, after: ProjectSettings): SettingsChanges {
  const changes: SettingsChanges = {};
  for (const field of COMPARED) {
    if (after[field] !== undefined && before[field] !== after[field])
      changes[field] = [before[field], after[field]];
  }
  if (!sameText(before.instructions, after.instructions)) {
    changes.instructions = [before.instructions.length, after.instructions.length];
  }
  return changes;
}

const FIELD_NAMES: Record<string, string> = {
  name: 'the name',
  description: 'the description',
  overlap: 'the overlap',
  timeLimitMinutes: 'the time limit',
  reviewRequired: 'review',
  reviewSamplePercent: 'the review sample',
  disputeWindowDays: 'the dispute window',
  goldFeedback: 'gold feedback',
  queueOrder: 'the task order',
  goldEvery: 'gold spacing',
  agreementThreshold: 'the agreement threshold',
  maxExtraAnnotators: 'the extra annotators',
  dailyTaskLimit: 'the daily limit',
  qualificationRequired: 'the qualification test',
  qualificationPassPercent: 'the pass mark',
  payMode: 'the pay mode',
  rateCents: 'the rate',
  reviewRateCents: 'the pay for a review decision',
  workLayout: 'the labeling layout',
  workLayoutLocked: 'one layout for everyone',
};

function formatValue(field: string, value: unknown): string {
  if (value === null || value === undefined) return 'none';
  if (typeof value === 'boolean') return value ? 'on' : 'off';
  switch (field) {
    case 'rateCents':
    case 'reviewRateCents':
      return typeof value === 'number' ? `$${centsToDecimal(value)}` : String(value);
    case 'timeLimitMinutes':
      return `${String(value)} minutes`;
    case 'disputeWindowDays':
      return `${String(value)} days`;
    case 'reviewSamplePercent':
    case 'qualificationPassPercent':
      return `${String(value)}%`;
    case 'goldEvery':
      return `one in ${String(value)}`;
    case 'dailyTaskLimit':
      return `${String(value)} tasks a day`;
    case 'agreementThreshold':
    case 'maxExtraAnnotators':
      return String(value);
    case 'payMode':
      return value === 'HOURLY' ? 'hourly' : 'per task';
    case 'queueOrder':
    case 'workLayout':
      return String(value).toLowerCase();
    default:
      return `“${String(value)}”`;
  }
}

/** The parts of a settings entry as phrases: `the rate from $0.08 to $0.10`. */
export function describeSettingsChanges(changes: unknown): string[] {
  if (typeof changes !== 'object' || changes === null) return [];
  const map = changes as Record<string, unknown>;
  const parts: string[] = [];
  for (const [field, pair] of Object.entries(map)) {
    if (!Array.isArray(pair) || pair.length !== 2) continue;
    if (field === 'schema') {
      const schema = describeSchemaChange(pair);
      parts.push(schema.length ? `the task schema (${schema.join(', ')})` : 'the task schema');
    } else if (field === 'instructions') {
      parts.push(`the instructions (${String(pair[0])} to ${String(pair[1])} characters)`);
    } else {
      const name = FIELD_NAMES[field] ?? field;
      parts.push(`${name} from ${formatValue(field, pair[0])} to ${formatValue(field, pair[1])}`);
    }
  }
  return parts;
}

type Detail = Record<string, unknown>;

const DECISIONS: Record<string, string> = {
  APPROVE: 'approved',
  SEND_BACK: 'sent back',
  FIX: 'fixed',
  RETURN: 'sent back to the stage before',
};

function plural(n: unknown, one: string, many = `${one}s`): string {
  return `${String(n)} ${n === 1 ? one : many}`;
}

/** What an import did with rows that were in the project or in the file already. */
function describeDuplicateRows(d: Record<string, unknown>): string {
  if (typeof d.leftOut === 'number') {
    return `, leaving out ${plural(d.leftOut, 'row')} that ${d.leftOut === 1 ? 'was' : 'were'} there already`;
  }
  return typeof d.duplicates === 'number' ? `, ${d.duplicates} of them there already` : '';
}

/** Where work that was moved over came from. */
function describeMoved(d: Record<string, unknown>): string {
  if (typeof d.from !== 'string') return '';
  const finished = typeof d.finished === 'number' && d.finished > 0 ? d.finished : 0;
  return ` from ${toolName(d.from)}${finished ? `, ${finished} of them finished there` : ''}`;
}

/** One person, or the two something is about. */
const bothOf = (d: Detail, who: string) =>
  typeof d.otherName === 'string' ? `${who} and ${d.otherName}` : who;

/**
 * An entry as a sentence that follows the actor's name. An action this does
 * not know, from a newer version, reads as its name.
 */
export function describeActivity(action: string, detail: unknown): string {
  const d: Detail = typeof detail === 'object' && detail !== null ? (detail as Detail) : {};
  const token = d.apiToken as { name?: unknown } | null | undefined;
  const said = sentenceOf(action, d);
  if (!token) return said;
  // two sentences say already that it was done through the API
  return `${said}${d.via === 'api' ? '' : ', through the API'} with the token “${String(token.name)}”`;
}

function sentenceOf(action: string, d: Detail): string {
  const who = typeof d.userName === 'string' ? d.userName : 'someone';
  const project = typeof d.projectName === 'string' ? ` “${d.projectName}”` : '';
  switch (action as ActivityAction) {
    case 'project.created':
      return `created the project${project}${
        typeof d.template === 'string' ? ` from the template “${d.template}”` : ''
      }`;
    case 'project.settings': {
      const parts = describeSettingsChanges(d.changes);
      const confirm =
        d.mustConfirm === true
          ? `. Annotators have to confirm version ${String(d.instructionsVersion)} of the instructions`
          : '';
      return parts.length
        ? `changed ${parts.join('; ')}${confirm}`
        : 'saved the project settings without changes';
    }
    case 'project.status':
      return `changed the status from ${String(d.from).toLowerCase()} to ${String(d.to).toLowerCase()}`;
    case 'project.instructions_lifted':
      return 'stopped asking annotators to confirm the instructions';
    case 'project.duplicated':
      return 'made a copy of this project';
    case 'project.prelabel':
      return typeof d.rule === 'string'
        ? `set the suggestion rule to ${d.rule} (${plural(d.terms, 'word or phrase', 'words and phrases')})`
        : 'turned the suggestion rule off';
    case 'project.checks': {
      const rules = Array.isArray(d.rules) ? d.rules.map((r) => checkTitle(String(r))) : [];
      return rules.length
        ? `set the rule checks: ${plural(d.blocks, 'block')} and ${plural(d.warnings, 'warning')} (${rules.join(', ')})`
        : 'turned the rule checks off';
    }
    case 'project.llm_check':
      return describeCheckChanges(d.changes);
    case 'project.llm_trial':
      return `tried the language model check, which sent ${plural(d.submissions, 'reviewed submission')} to an outside service (${llmModelName(String(d.model))})`;
    case 'project.llm_suggest':
      return describeSuggestChanges(d.changes);
    case 'batch.llm_suggest':
      return describeRunEvent(d);
    case 'project.limits': {
      const day = (value: unknown) => (typeof value === 'string' ? value : 'none');
      const money = (value: unknown) =>
        typeof value === 'number' ? `$${centsToDecimal(value)}` : 'none';
      const parts: string[] = [];
      if (Array.isArray(d.dueDate)) {
        parts.push(`the due date from ${day(d.dueDate[0])} to ${day(d.dueDate[1])}`);
      }
      if (Array.isArray(d.budgetCents)) {
        parts.push(`the budget from ${money(d.budgetCents[0])} to ${money(d.budgetCents[1])}`);
      }
      return `changed ${parts.join(' and ') || 'the due date or the budget'}`;
    }
    case 'project.sorting': {
      const labels = (value: unknown) =>
        Array.isArray(value) && value.length > 0 ? value.join(', ') : 'none';
      const parts: string[] = [];
      if (Array.isArray(d.client)) {
        const [from, to] = d.client.map((name) => (name ? `“${String(name)}”` : 'none'));
        parts.push(`the client from ${from} to ${to}`);
      }
      if (Array.isArray(d.labels)) {
        parts.push(`the labels from ${labels(d.labels[0])} to ${labels(d.labels[1])}`);
      }
      return `changed ${parts.join(' and ') || 'the client or the labels'}`;
    }
    case 'template.saved':
      return `saved the project${project} as the template “${String(d.name)}”`;
    case 'template.imported':
      return `imported the project template “${String(d.name)}” from a file`;
    case 'template.changed':
      return d.from === d.name
        ? `changed the description of the project template “${String(d.name)}”`
        : `renamed the project template “${String(d.from)}” to “${String(d.name)}”`;
    case 'template.removed':
      return `removed the project template “${String(d.name)}”`;
    case 'project.error_categories':
      return describeCategoryChanges(d);
    case 'project.stages': {
      const list = (value: unknown) => (typeof value === 'string' ? value : 'one review');
      const moved =
        typeof d.moved === 'number' && d.moved > 0
          ? `, which moved ${plural(d.moved, 'unfinished submission')}`
          : '';
      return `changed the review stages from ${list(d.from)} to ${list(d.to)}${moved}`;
    }
    case 'project.model_columns': {
      const { a, b } = (d.to ?? {}) as { a?: unknown; b?: unknown };
      return d.to
        ? `named ${String(a)} and ${String(b)} as the columns that say which model wrote each side`
        : 'stopped naming columns that say which model wrote each side, so they are shown with the tasks again';
    }
    case 'batch.prelabel':
      return `ran the suggestion rule again over “${String(d.name)}”, taking back ${plural(d.reset, 'earlier suggestion')}`;
    case 'batch.imported':
      return `imported ${String(d.tasks)} tasks as “${String(d.name)}”${d.qualification ? ' (qualification test)' : ''}${d.audience ? `, for ${describeAudience(readAudienceNames(d.audience))}` : ''}${describeMoved(d)}${d.via === 'api' ? ' through the API' : ''}${describeDuplicateRows(d)}`;
    case 'batch.deleted':
      return `deleted ${typeof d.name === 'string' ? `the batch “${d.name}” of` : 'a batch of'} ${plural(d.tasks, 'task')}`;
    case 'batch.priority':
      return `set the priority of “${String(d.name)}” to ${String(d.to)} (it was ${String(d.from)})`;
    case 'batch.paused':
      return `paused “${String(d.name)}”: nothing from it is handed out`;
    case 'batch.resumed':
      return `resumed “${String(d.name)}”`;
    case 'batch.audience':
      return `changed who “${String(d.name)}” is for, from ${describeAudience(readAudienceNames(d.from))} to ${describeAudience(readAudienceNames(d.to))}`;
    case 'task.adjudicated':
      return `settled task #${String(d.position)} in adjudication (${
        d.how === 'own'
          ? 'with an answer of their own'
          : d.how === 'consensus'
            ? 'kept the consensus'
            : 'used one of the answers'
      })`;
    case 'task.escalated':
      return `sent task #${String(d.position)} to adjudication without waiting for an extra annotator`;
    case 'task.moved': {
      const from = Array.isArray(d.from)
        ? (d.from as Array<{ name?: unknown; tasks?: unknown }>)
        : [];
      return `moved ${plural(d.tasks, 'task')} to ${d.newBatch ? 'the new batch ' : ''}“${String(d.to)}” from ${
        from.map((b) => `“${String(b.name)}” (${String(b.tasks)})`).join(', ') || 'other batches'
      }${typeof d.numbers === 'string' ? `: ${d.numbers}` : ''}`;
    }
    case 'view.shared': {
      const name = `“${String(d.name)}”`;
      if (d.change === 'deleted') return `deleted the shared task view ${name}`;
      if (d.change === 'unshared') return `made the shared task view ${name} private`;
      if (d.change === 'changed') return `changed the shared task view ${name}`;
      return `shared the task view ${name} with the project`;
    }
    case 'assignment.released':
      return `released the claim of ${who} on task #${String(d.position)}${
        typeof d.seconds === 'number' && d.seconds > 0
          ? `, crediting ${spokenDuration(d.seconds)} of their time`
          : ''
      }`;
    case 'member.added':
      return `added ${who} to the project`;
    case 'member.removed':
      return `removed ${who} from the project`;
    case 'member.tags': {
      const tags = (value: unknown) =>
        Array.isArray(value) && value.length > 0
          ? joinNames(value.map((tag) => `“${String(tag)}”`))
          : 'none';
      return `changed the tags of ${who} on the project from ${tags(d.from)} to ${tags(d.to)}`;
    }
    case 'qualification.reset':
      return `reset the qualification of ${who}, removing ${plural(d.attempts, 'attempt')}`;
    case 'gold.created':
      return `made ${plural(d.tasks, 'gold task')} from completed tasks`;
    case 'gold.edited':
      return `changed the expected answer of gold task #${String(d.position)}: ${String(d.reason)}`;
    case 'gold.retired':
      return `retired gold task #${String(d.position)}: ${String(d.reason)}`;
    case 'gold.restored':
      return `brought gold task #${String(d.position)} back: ${String(d.reason)}`;
    case 'gold.rescored': {
      const count = (value: unknown) => (Array.isArray(value) ? value.length : 0);
      const flags = [
        count(d.newlyFlagged) ? `${count(d.newlyFlagged)} newly flagged` : '',
        count(d.noLongerFlagged) ? `${count(d.noLongerFlagged)} no longer flagged` : '',
      ].filter(Boolean);
      return `rescored gold task #${String(d.position)}: ${plural(d.scores, 'score')} changed for ${plural(d.annotators, 'annotator')}${flags.length ? ` (${flags.join(', ')})` : ''}`;
    }
    case 'review.decided':
      return `${DECISIONS[String(d.decision)] ?? 'reviewed'} the work of ${who} on task #${String(d.position)}${typeof d.stage === 'string' ? ` in “${d.stage}”` : ''} (QA ${String(d.qaScore)})`;
    case 'review.spot_checked':
      return `spot checked the work of ${who} on task #${String(d.position)}: ${
        d.decision === 'SEND_BACK' ? 'would have sent it back' : 'fine'
      } (QA ${String(d.qaScore)})`;
    case 'review.hold_released':
      return `released the reservation ${typeof d.holderName === 'string' ? d.holderName : 'a reviewer'} had on the work of ${who} on task #${String(d.position)}`;
    case 'dispute.resolved':
      return `${d.outcome === 'OVERTURNED' ? 'overturned' : 'upheld'} a review of the work of ${who} on task #${String(d.position)} after a dispute`;
    case 'comment.removed':
      return `removed a comment by ${who} on task #${String(d.position)}`;
    case 'person.added':
      return `added ${who} as ${String(d.role).toLowerCase().replace('_', ' ')}${d.invited === true ? ' and sent an invitation' : ''}`;
    case 'person.invited':
      return `sent the invitation of ${who} again`;
    case 'person.role':
      return `changed the role of ${who} from ${String(d.from).toLowerCase().replace('_', ' ')} to ${String(d.to).toLowerCase().replace('_', ' ')}`;
    case 'person.password':
      return `set a new password for ${who}`;
    case 'person.removed':
      return `removed ${who} from the organisation${
        Array.isArray(d.teams) && d.teams.length > 0
          ? ` and from ${d.teams.length === 1 ? 'the team' : 'the teams'} ${joinNames(d.teams.map((t) => `“${String(t)}”`))}`
          : ''
      }`;
    case 'team.created':
      return `made the team “${String(d.name)}”`;
    case 'team.renamed':
      return `renamed the team “${String(d.from)}” to “${String(d.to)}”`;
    case 'team.members': {
      const names = (value: unknown) => (Array.isArray(value) ? value.map(String) : []);
      const added = names(d.added);
      const removed = names(d.removed);
      const team = `the team “${String(d.name)}”`;
      return (
        [
          added.length ? `added ${joinNames(added)} to ${team}` : '',
          removed.length ? `took ${joinNames(removed)} out of ${team}` : '',
        ]
          .filter(Boolean)
          .join(' and ') || `changed ${team}`
      );
    }
    case 'team.deleted':
      return `deleted the team “${String(d.name)}” of ${plural(d.members, 'person', 'people')}`;
    case 'person.sessions_ended':
      return d.own === true ? 'signed out everywhere' : `ended every session of ${who}`;
    case 'account.password':
      return 'changed their own password';
    case 'account.password_link':
      return d.purpose === 'INVITE'
        ? 'took up the invitation and set a password'
        : 'set a new password with a link from a mail';
    case 'account.two_step':
      return d.on === false ? 'turned off two-step sign-in' : 'turned on two-step sign-in';
    case 'person.two_step_reset':
      return `reset the two-step sign-in of ${who}`;
    case 'org.created':
      return `made the organisation “${String(d.name)}”`;
    case 'org.start_list':
      return 'put away the list of first steps';
    case 'org.two_step_rule':
      return d.required === false
        ? 'stopped requiring two-step sign-in for admins and project managers'
        : 'required two-step sign-in for admins and project managers';
    case 'org.mail_hour':
      return `set the daily mail to ${String(d.hour)}`;
    case 'token.created':
      return Array.isArray(d.scopes)
        ? `made the API token “${String(d.name)}” (${String(d.prefix)}…), which may ${describeScopes(d.scopes as ApiScope[])}`
        : `made the ${d.readOnly === false ? 'read and write' : 'read-only'} API token “${String(d.name)}” (${String(d.prefix)}…)`;
    case 'token.revoked':
      return `revoked the API token “${String(d.name)}” (${String(d.prefix)}…)${typeof d.userName === 'string' ? ` of ${who}` : ''}`;
    case 'auth.signed_in':
      return d.twoStep === 'recovery'
        ? 'signed in with a recovery code'
        : d.twoStep === 'code'
          ? 'signed in with a two-step code'
          : 'signed in';
    case 'auth.two_step_locked':
      return 'was locked out of the second sign-in step after too many wrong codes';
    case 'auth.locked':
      return 'was locked out of signing in after too many failed attempts';
    case 'dataset.created':
      return `made version ${String(d.number)} of the dataset, “${String(d.name)}”, from ${plural(d.tasks, 'finished task')}${d.filter ? ` (${String(d.filter)})` : ''}`;
    case 'dataset.renamed':
      return d.from === d.name
        ? `changed the note of version ${String(d.number)} of the dataset, “${String(d.name)}”`
        : `renamed version ${String(d.number)} of the dataset from “${String(d.from)}” to “${String(d.name)}”`;
    case 'dataset.deleted':
      return `deleted version ${String(d.number)} of the dataset, “${String(d.name)}”, with ${plural(d.tasks, 'task')}`;
    case 'model_run.created':
      return `uploaded the model run “${String(d.name)}”, ${plural(d.lines, 'line')}, to compare it with ${typeof d.version === 'number' ? `version ${d.version} of the dataset` : d.batch ? `the batch “${String(d.batch)}”` : 'the finished tasks'}`;
    case 'model_run.renamed':
      return d.from === d.name
        ? `changed the note of the model run “${String(d.name)}”`
        : `renamed the model run “${String(d.from)}” to “${String(d.name)}”`;
    case 'model_run.deleted':
      return `deleted the model run “${String(d.name)}” with ${plural(d.answers, 'answer')}`;
    case 'export.labels':
      return `downloaded the labels${project}${typeof d.version === 'number' ? ` of version ${d.version} of the dataset` : ''}${typeof d.part === 'string' ? ` (${d.part})` : ''} as ${String(d.format)}${d.batch ? ', one batch' : ''}${typeof d.tasks === 'number' ? `, ${plural(d.tasks, 'task')} chosen in the task table` : ''}${d.annotators === 'email' ? ', with email addresses' : ''}${d.via === 'api' ? ', through the API' : ''}${d.via === 'client' ? ', as a client' : ''}`;
    case 'export.quality':
      return `downloaded the quality table${project}`;
    case 'export.model_results':
      return `downloaded the results by model${d.table === 'pairs' ? ', pair by pair,' : ''}${project}${
        typeof d.field === 'string' ? ` for a part of the tasks, chosen by ${d.field}` : ''
      }`;
    case 'batch.suggestions':
      return `handed in suggested answers for ${plural(d.tasks, 'task')} of “${String(d.name)}”`;
    case 'practice.added':
      return `added ${plural(d.tasks, 'practice task')}${project}`;
    case 'practice.edited':
      return d.answer
        ? `changed the right answer of practice task ${String(d.position)}${project}`
        : `changed the explanation of practice task ${String(d.position)}${project}`;
    case 'practice.removed':
      return `took practice task ${String(d.position)} out${project}`;
    case 'practice.restored':
      return `brought practice task ${String(d.position)} back${project}`;
    case 'practice.pay':
      return d.paid
        ? `turned pay for the first pass through practice on${project}`
        : `turned pay for practice off${project}`;
    case 'gold.marked':
      return `made ${plural(d.tasks, 'task')} into gold: ${String(d.reason)}`;
    case 'export.template':
      return `downloaded the project template “${String(d.name)}”`;
    case 'export.numbers':
      return `downloaded the numbers of all projects${d.table === 'months' ? ' by month' : ''}`;
    case 'export.payouts':
      return d.runId
        ? `downloaded the closed pay run for ${String(d.from)} to ${String(d.to)}`
        : `downloaded the pay report for ${String(d.from)} to ${String(d.to)}${project}`;
    case 'payrun.closed': {
      const total =
        typeof d.totalCents === 'number' ? `$${centsToDecimal(d.totalCents)}` : 'an amount';
      const carried =
        typeof d.carriedCents === 'number'
          ? `, with ${formatCents(d.carriedCents)} carried over into the next period`
          : '';
      return `closed ${String(d.from)} to ${String(d.to)} as paid: ${total} for ${plural(d.people, 'person', 'people')}${carried}`;
    }
    case 'payline.made':
      return `${lineText(d, who)}${project ? ` for the project${project}` : ''}${
        d.waits === true ? ', which waits for a second admin' : ''
      }`;
    case 'payline.decided': {
      const did =
        d.decision === 'approve' ? 'approved' : d.decision === 'decline' ? 'declined' : 'withdrew';
      return `${did} a pay line: ${lineAmount(d)} for ${who}`;
    }
    case 'org.pay_line_limit': {
      const limit = (value: unknown) =>
        typeof value === 'number' ? `lines over ${formatCents(value)}` : 'no line';
      return `changed what needs a second admin from ${limit(d.from)} to ${limit(d.to)}`;
    }
    case 'quality_audit.created':
      return `made the quality audit “${String(d.name)}”: ${plural(d.items, 'item')} drawn from ${String(d.population)}`;
    case 'quality_audit.asked':
      return `asked ${who} to work on the quality audit “${String(d.name)}”`;
    case 'quality_audit.unasked':
      return `took ${who} off the quality audit “${String(d.name)}”`;
    case 'quality_audit.closed':
      return `closed the quality audit “${String(d.name)}”: ${String(d.wrong)} of ${plural(d.audited, 'audited item')} wrong${
        typeof d.items === 'number' && typeof d.audited === 'number' && d.items > d.audited
          ? `, ${d.items - d.audited} not audited`
          : ''
      }`;
    case 'export.scheduled_file':
      return `downloaded the file ${String(d.file)}${
        d.part === 'taken-back' ? ' (what was taken back)' : ''
      } of the scheduled export “${String(d.name)}”`;
    // what is in it and when, as the sentence its page shows
    case 'scheduled_export.created':
      return `made the scheduled export “${String(d.name)}”: ${String(d.rule)}`;
    case 'scheduled_export.changed':
      return `changed the scheduled export “${String(d.name)}”${
        typeof d.from === 'string' ? `, which was called “${d.from}”` : ''
      }: ${String(d.rule)}`;
    case 'scheduled_export.switched':
      return `turned the scheduled export “${String(d.name)}” ${d.on === false ? 'off' : 'on'}`;
    case 'scheduled_export.started_over':
      return `let the next file of the scheduled export “${String(d.name)}” hold everything again`;
    case 'scheduled_export.started':
      return `started the scheduled export “${String(d.name)}”${
        typeof d.what === 'string' ? `, since ${d.what}` : ''
      }`;
    case 'scheduled_export.written':
      return `wrote ${plural(d.tasks, 'task')} to the file storage${
        typeof d.takenBack === 'number' && d.takenBack > 0
          ? ` and named ${plural(d.takenBack, 'task')} that no longer ${d.takenBack === 1 ? 'counts' : 'count'}`
          : ''
      }${d.annotators === 'email' ? ', with the email addresses of the annotators' : ''}`;
    case 'scheduled_export.removed':
      return `removed the scheduled export “${String(d.name)}” and its files`;
    case 'export.quality_audit':
      return `downloaded the results of the quality audit “${String(d.name)}”${d.open === true ? ' while it was open' : ''}`;
    // the rule is kept as its sentence, with the names as they were
    case 'automation.created':
      return `made the automation “${String(d.name)}”: ${String(d.rule)}`;
    case 'automation.changed':
      return `changed the automation “${String(d.name)}”: ${String(d.rule)}${
        typeof d.before === 'string' ? ` It was: ${d.before}` : ''
      }`;
    case 'automation.switched':
      return `turned the automation “${String(d.name)}” ${d.on === false ? 'off' : 'on'}`;
    case 'automation.removed':
      return `removed the automation “${String(d.name)}”: ${String(d.rule)}`;
    case 'automation.turned_off':
      return `turned itself off after ${plural(d.failures, 'failed run')} in a row: ${String(d.why)}`;
    case 'automation.told':
      return `told ${plural(d.people, 'person', 'people')} (${String(d.to)}) that ${String(d.what)}`;
    case 'automation.called':
      return `called the webhook to ${String(d.host)}, since ${String(d.what)}`;
    case 'automation.proposed':
      return `proposed to ${aboutPerson(d.kind, who)}`;
    case 'automation.accepted':
      return `accepted a proposal of the automation “${String(d.name)}”: ${aboutPerson(d.kind, who)}`;
    case 'automation.declined':
      return `declined a proposal of the automation “${String(d.name)}”: ${aboutPerson(d.kind, who)}`;
    case 'hold.ended':
      return d.kind === 'take_off_queue'
        ? `put ${who} back on the queue`
        : `ended the review of all of the work of ${who}`;
    case 'sign.reviews':
      return `looked at a sign in the work of ${bothOf(d, who)} and had all of the work reviewed from now on`;
    case 'sign.put_aside':
      return `put aside a sign in the work of ${bothOf(d, who)}: ${String(d.reason)}`;
    case 'webhook.created':
      return `made a webhook to ${String(d.host)} for ${eventList(d.events)}`;
    case 'webhook.changed': {
      if (typeof d.on === 'boolean') {
        return `turned the webhook to ${String(d.host)} ${d.on ? 'on' : 'off'}`;
      }
      const parts = [
        d.address === true ? 'its address' : '',
        Array.isArray(d.events) ? `its events to ${eventList(d.events)}` : '',
      ].filter(Boolean);
      return `changed the webhook to ${String(d.host)}: ${parts.join(' and ')}`;
    }
    case 'webhook.secret':
      return `made a new secret for the webhook to ${String(d.host)}`;
    case 'webhook.deleted':
      return `deleted the webhook to ${String(d.host)}`;
    case 'client.added':
      return `gave ${who} access as a client`;
    case 'client.removed':
      return `took the access as a client from ${who}`;
    case 'client.export':
      return d.allowed === true
        ? 'let the clients download the finished labels'
        : 'stopped the clients from downloading the labels';
    case 'client.accepted':
      return `accepted the batch “${String(d.name)}” as a client (${plural(d.tasks, 'task')})`;
    case 'client.sent_back':
      return `sent back ${plural(d.tasks, 'task')} of the batch “${String(d.name)}” as a client`;
    case 'client.settled': {
      const which =
        typeof d.position === 'number' ? `task #${d.position}` : plural(d.tasks, 'task');
      return d.outcome === 'CORRECTED'
        ? `corrected the result of ${which}, which the client had sent back`
        : `kept the result of ${which}, which the client had sent back`;
    }
    case 'client.thread':
      return `${d.open === true ? 'opened' : 'closed'} a comment thread on task #${String(d.position)} to the clients`;
    case 'client.audit':
      return `${d.open === true ? 'showed' : 'hid'} the result of the quality audit “${String(d.name)}” ${d.open === true ? 'to' : 'from'} the clients`;
    default:
      return action;
  }
}

function lineAmount(d: Detail): string {
  const cents = typeof d.amountCents === 'number' ? d.amountCents : 0;
  return `${cents > 0 ? '+' : ''}${formatCents(cents)}`;
}

function lineText(d: Detail, who: string): string {
  const cents = typeof d.amountCents === 'number' ? d.amountCents : 0;
  return cents < 0
    ? `took ${formatCents(-cents)} off the pay of ${who}`
    : `added ${formatCents(cents)} to the pay of ${who}`;
}

function aboutPerson(kind: unknown, who: string): string {
  return isPersonAction(kind) ? describeProposal(kind, who) : `do something about ${who}`;
}

function eventList(events: unknown): string {
  return Array.isArray(events) ? events.map(String).join(', ') : 'no events';
}
