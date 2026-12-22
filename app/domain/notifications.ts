/**
 * Notifications inside the app: what each kind says. The app sends no mail;
 * a person sees these on `/notifications` and as a count in the header.
 *
 * A notification never holds an answer or a reason someone wrote, only what
 * the sentence needs: a task number, an outcome, two scores. A gold rescore
 * says that the task was gold, so it is only written where the project's
 * gold feedback already tells the annotator that after they submit.
 */

import { describeProposal, isPersonAction } from './automations';

export const NOTIFICATION_KINDS = {
  'review.sent_back': 'Work sent back',
  'review.fixed': 'Work corrected',
  'dispute.opened': 'Dispute opened',
  'dispute.resolved': 'Dispute settled',
  'gold.rescored': 'Gold score changed',
  'claim.released': 'Claim released',
  'project.instructions': 'Instructions changed',
  'forecast.due': 'Forecast past the due date',
  'forecast.budget': 'Forecast over the budget',
  'quality_audit.asked': 'Asked to audit',
  'comment.opened': 'New comment thread',
  'comment.reply': 'Reply to a comment',
  'comment.mention': 'Mentioned in a comment',
  'automation.message': 'Message from an automation',
  'automation.proposal': 'Proposal from an automation',
  'automation.turned_off': 'Automation turned itself off',
  'webhook.off': 'Webhook turned off',
  'pay.line': 'Bonus or correction in your pay',
  'pay.carried': 'Pay carried over',
  'pay.line_waiting': 'Pay line needs a second admin',
  'pay.line_decided': 'Pay line decided',
  'pay.limit': 'Second admin for pay lines changed',
} as const;

export type NotificationKind = keyof typeof NOTIFICATION_KINDS;

/** Read notifications older than this are removed when the page is opened. */
export const NOTIFICATION_RETENTION_DAYS = 90;

/** How many the page shows at a time. */
export const NOTIFICATIONS_SHOWN = 50;

type Detail = Record<string, unknown>;

function percent(value: unknown): string {
  return typeof value === 'number' ? `${Math.round(value * 100)}%` : 'none';
}

/** A notification as one sentence. A kind this does not know reads as its name. */
export function describeNotification(kind: string, detail: unknown): string {
  const d: Detail = typeof detail === 'object' && detail !== null ? (detail as Detail) : {};
  const project = typeof d.projectName === 'string' ? `“${d.projectName}”` : 'a project';
  const task = typeof d.position === 'number' ? `task #${d.position}` : 'a task';
  const who = typeof d.actorName === 'string' ? d.actorName : 'Someone';
  switch (kind as NotificationKind) {
    case 'review.sent_back':
      return `${who} sent back your work on ${task} in ${project}. It needs changes.`;
    case 'review.fixed':
      return `${who} corrected your work on ${task} in ${project}.`;
    case 'dispute.opened':
      return `${who} disputed a review decision on ${task} in ${project}.`;
    case 'dispute.resolved': {
      const outcome = d.outcome === 'OVERTURNED' ? 'overturned' : 'upheld';
      return d.role === 'reviewer'
        ? `${who} ${outcome} your decision on ${task} in ${project} after a dispute.`
        : `${who} ${outcome} the decision you disputed on ${task} in ${project}.`;
    }
    case 'gold.rescored':
      return `Your score on a gold task in ${project} changed from ${percent(d.from)} to ${percent(d.to)} after its expected answer was corrected.`;
    case 'claim.released':
      return `${who} released your claim on ${task} in ${project}. Your draft is gone and the task went back to the queue.`;
    case 'project.instructions':
      return `${who} changed the instructions of ${project}.${
        d.mustConfirm === true ? ' Read and confirm them before your next task.' : ''
      }`;
    case 'forecast.due':
      return `The forecast for ${project} is past its due date${
        typeof d.dueDate === 'string' ? ` (${d.dueDate})` : ''
      }.`;
    // no amounts: someone may read this after losing the role that sees money
    case 'forecast.budget':
      return `The cost of ${project}, with the estimate for what is left, is over its budget.`;
    case 'quality_audit.asked':
      return `${who} asked you to work on the quality audit “${String(d.name)}” in ${project}.`;
    // on their own work people are told its reference, as the work page shows it
    case 'comment.opened':
      return typeof d.ref === 'string'
        ? `${who} commented on your work ${d.ref} in ${project}.`
        : `${who} asked a question about ${task} in ${project}.`;
    case 'comment.reply':
      return typeof d.ref === 'string'
        ? `${who} replied to a comment on your work ${d.ref} in ${project}.`
        : `${who} replied to a comment on ${task} in ${project}.`;
    case 'comment.mention':
      return typeof d.ref === 'string'
        ? `${who} mentioned you in a comment on your work ${d.ref} in ${project}.`
        : `${who} mentioned you in a comment on ${task} in ${project}.`;
    case 'automation.message': {
      const what = typeof d.what === 'string' ? d.what : 'something happened';
      const message = typeof d.message === 'string' && d.message ? ` ${d.message}` : '';
      return `In ${project}, ${what}.${message}`;
    }
    case 'automation.proposal':
      return `The automation “${String(d.name)}” in ${project} proposes to ${
        isPersonAction(d.proposal)
          ? describeProposal(d.proposal, typeof d.userName === 'string' ? d.userName : 'someone')
          : 'do something about a person'
      }. It needs a decision.`;
    case 'automation.turned_off':
      return `The automation “${String(d.name)}” in ${project} failed several times in a row and turned itself off.`;
    case 'webhook.off':
      return `The webhook to ${String(d.host)} in ${project} was turned off: nothing reached it for a day.`;
    // no amounts and no reasons: the pages have them, for who may still open them
    case 'pay.line':
      return `${who} ${d.adds === false ? 'took something off' : 'added something to'} your pay${
        typeof d.projectName === 'string' ? ` for ${project}` : ''
      }. The amount and the reason are on your earnings page.`;
    case 'pay.carried':
      return `Your pay for ${String(d.from)} to ${String(d.to)} came out below zero, because more was taken off than you earned. Nothing was paid for it and you do not have to do anything: the difference is taken off what you earn next.`;
    case 'pay.line_waiting':
      return `${who} made a pay line that needs a second admin. It counts for nothing until somebody approves it.`;
    case 'pay.line_decided':
      return `${who} ${d.approved === true ? 'approved' : 'declined'} a pay line you made.`;
    case 'pay.limit':
      return `${who} changed the amount from which a pay line needs a second admin.`;
    default:
      return kind;
  }
}
