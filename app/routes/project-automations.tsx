import type { ReactNode } from 'react';
import { Form, Link, useNavigation } from 'react-router';

import { RUN_BADGES } from '~/components/automation-runs';
import { Badge, Button, Card, EmptyState } from '~/components/ui';
import { describeProposal, isPersonAction } from '~/domain/automations';
import { requireUser } from '~/lib/auth.server';
import { redirectWithFlash } from '~/lib/flash.server';
import { formatDateTime } from '~/lib/format';
import { badRequest } from '~/lib/http';
import { projectTitle } from '~/lib/meta';
import { endHold, listHolds } from '~/models/annotator-holds.server';
import {
  decideProposal,
  listAutomations,
  listProposals,
  presentText,
  switchAutomation,
  type DecideRefusal,
} from '~/models/automations.server';
import { requireProject } from '~/models/projects.server';

import type { Route } from './+types/project-automations';

export function meta({ matches }: Route.MetaArgs) {
  return projectTitle(matches, 'Automations');
}

export async function loader({ request, params }: Route.LoaderArgs) {
  const current = await requireUser(request);
  const project = await requireProject(current, params.projectId, 'manageProjects');
  const [automations, proposals, holds] = await Promise.all([
    listAutomations(project),
    listProposals(project, current.user.id),
    listHolds(project.id),
  ]);
  return { projectId: project.id, automations, proposals, holds };
}

const REFUSED: Record<DecideRefusal, string> = {
  not_found: 'That proposal is not there any more.',
  decided: 'Someone else has decided on that proposal already.',
  own: 'The proposal is about you, so another manager has to decide.',
};

export async function action({ request, params }: Route.ActionArgs) {
  const current = await requireUser(request);
  const project = await requireProject(current, params.projectId, 'manageProjects');
  const form = await request.formData();
  const intent = form.get('intent');
  const text = (name: string) => String(form.get(name) ?? '');
  const say = (message: string) =>
    redirectWithFlash(request, `/projects/${project.id}/automations`, message);

  if (intent === 'on' || intent === 'off') {
    const on = intent === 'on';
    const done = await switchAutomation(project, text('automationId'), on, current.user.id);
    if (!done.ok) return say('That automation is not there any more.');
    return say(on ? `Turned on.${presentText(done.present)}` : 'Turned off.');
  }
  if (intent === 'accept' || intent === 'decline') {
    const accept = intent === 'accept';
    const done = await decideProposal(project, text('proposalId'), accept, current.user.id);
    if (!done.ok) return say(REFUSED[done.error]);
    return say(
      accept
        ? `Accepted. It holds for ${done.userName} from now on and changes nothing about work that was handed in.`
        : 'Declined. Nothing changes.',
    );
  }
  if (intent === 'end-hold') {
    const kind = form.get('kind');
    if (!isPersonAction(kind)) throw badRequest('Unknown measure');
    const ended = await endHold(project, text('userId'), kind, current.user.id);
    return say(ended ? 'Ended.' : 'That was ended already.');
  }
  throw badRequest('Unknown action');
}

type Proposals = Route.ComponentProps['loaderData']['proposals'];

export default function ProjectAutomations({ loaderData }: Route.ComponentProps) {
  const { projectId, automations, proposals, holds } = loaderData;
  const busy = useNavigation().state !== 'idle';
  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <Link
            to={`/projects/${projectId}/settings`}
            className="text-sm text-indigo-700 hover:underline"
          >
            Back to the settings
          </Link>
          <h2 className="mt-1 text-lg font-semibold">Automations</h2>
        </div>
        {automations.length > 0 && <NewLink projectId={projectId} />}
      </div>

      {proposals.open.length > 0 && (
        <section aria-labelledby="proposals" className="space-y-3">
          <h3 id="proposals" className="font-semibold">
            Waiting for your decision
          </h3>
          <ul className="space-y-3">
            {proposals.open.map((proposal) => (
              <OpenProposal
                key={proposal.id}
                proposal={proposal}
                projectId={projectId}
                busy={busy}
              />
            ))}
          </ul>
        </section>
      )}

      {automations.length === 0 ? (
        <EmptyState title="No automations yet" action={<NewLink projectId={projectId} />}>
          An automation is a sentence: when a batch is done, then tell the managers.
        </EmptyState>
      ) : (
        <ul className="divide-y divide-slate-200 rounded-lg bg-white shadow-sm ring-1 ring-slate-200">
          {automations.map((automation) => (
            <li key={automation.id} className="flex flex-wrap items-start gap-3 px-4 py-3">
              <div className="min-w-0 flex-1 basis-72 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <Link
                    to={`/projects/${projectId}/automations/${automation.id}`}
                    className="min-w-0 break-words font-medium text-indigo-700 hover:underline"
                  >
                    {automation.name}
                  </Link>
                  <Badge tone={automation.enabled ? 'emerald' : 'slate'}>
                    {automation.enabled ? 'On' : 'Off'}
                  </Badge>
                </div>
                <p className="break-words text-sm text-slate-600">{automation.sentence}</p>
                {automation.turnedOffAt && (
                  <p className="break-words text-sm text-rose-700">
                    It turned itself off on {formatDateTime(automation.turnedOffAt)}:{' '}
                    {automation.turnedOffWhy}
                  </p>
                )}
                <p className="text-xs text-slate-500">
                  {automation.lastRun
                    ? `Last run ${formatDateTime(automation.lastRun.createdAt)}: ${RUN_BADGES[automation.lastRun.state].label.toLowerCase()}`
                    : 'Has not run yet'}
                </p>
              </div>
              <Form method="post">
                <input type="hidden" name="automationId" value={automation.id} />
                <Button
                  name="intent"
                  value={automation.enabled ? 'off' : 'on'}
                  variant="secondary"
                  disabled={busy}
                  aria-label={`Turn ${automation.enabled ? 'off' : 'on'} ${automation.name}`}
                >
                  Turn {automation.enabled ? 'off' : 'on'}
                </Button>
              </Form>
            </li>
          ))}
        </ul>
      )}

      {holds.length > 0 && (
        <section aria-labelledby="measures" className="space-y-3">
          <h3 id="measures" className="font-semibold">
            In force for people
          </h3>
          <ul className="divide-y divide-slate-200 rounded-lg bg-white shadow-sm ring-1 ring-slate-200">
            {holds.map((hold) => (
              <li key={hold.userId} className="space-y-2 px-4 py-3 text-sm">
                <Link
                  to={`/projects/${projectId}/annotators/${hold.userId}`}
                  className="font-medium text-indigo-700 hover:underline"
                >
                  {hold.name}
                </Link>
                {hold.reviewAllAt && (
                  <HoldLine
                    userId={hold.userId}
                    kind="review_all"
                    busy={busy}
                    button={`End the review of all work of ${hold.name}`}
                  >
                    All of their work is reviewed since {formatDateTime(hold.reviewAllAt)}
                  </HoldLine>
                )}
                {hold.offQueueAt && (
                  <HoldLine
                    userId={hold.userId}
                    kind="take_off_queue"
                    busy={busy}
                    button={`Put ${hold.name} back on the queue`}
                  >
                    They get no new tasks since {formatDateTime(hold.offQueueAt)}
                  </HoldLine>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {proposals.decided.length > 0 && <Decided decided={proposals.decided} />}
    </div>
  );
}

function NewLink({ projectId }: { projectId: string }) {
  return (
    <Link
      to={`/projects/${projectId}/automations/new`}
      className="inline-flex rounded-md bg-indigo-600 px-3 py-2 text-sm font-medium text-white shadow-sm hover:bg-indigo-500"
    >
      New automation
    </Link>
  );
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** What each proposal does when it is accepted, and what it leaves alone. */
const CONSEQUENCES = {
  review_all:
    'Everything they hand in from now on goes to a reviewer. What was accepted before stays accepted and paid.',
  take_off_queue:
    'They get no new tasks in this project. What they have started or got back can still be handed in, and nothing about their pay changes.',
} as const;

function OpenProposal({
  proposal,
  projectId,
  busy,
}: {
  proposal: Proposals['open'][number];
  projectId: string;
  busy: boolean;
}) {
  const what = capital(describeProposal(proposal.kind, proposal.userName));
  const person = `/projects/${projectId}/annotators/${proposal.userId}`;
  return (
    <li>
      <Card className="space-y-2 text-sm">
        <h4 className="break-words text-base font-semibold">{what}?</h4>
        <p className="break-words text-slate-700">
          {proposal.event} on {formatDateTime(proposal.createdAt)}
          {proposal.numbers.length > 0 && <>: {proposal.numbers.join(', ')}</>}.
        </p>
        {proposal.today.length > 0 && (
          <p className="text-slate-700">Now: {proposal.today.join(', ')}.</p>
        )}
        <p className="text-slate-600">{CONSEQUENCES[proposal.kind]}</p>
        {proposal.kind === 'review_all' && proposal.unseen > 0 && (
          <p className="text-slate-600">
            {proposal.unseen} accepted submission{proposal.unseen === 1 ? '' : 's'} of theirs never
            had a reviewer. You can spot check {proposal.unseen === 1 ? 'it' : 'them'} from their
            page.
          </p>
        )}
        <p className="break-words text-xs text-slate-500">
          Proposed by the automation “{proposal.automationName}”.
        </p>
        <div className="flex flex-wrap items-center gap-2 pt-1">
          {proposal.own ? (
            <p className="text-slate-700">This is about you, so another manager has to decide.</p>
          ) : (
            <Form method="post" className="flex gap-2">
              <input type="hidden" name="proposalId" value={proposal.id} />
              <Button name="intent" value="accept" disabled={busy} aria-label={`Accept: ${what}`}>
                Accept
              </Button>
              <Button
                name="intent"
                value="decline"
                variant="secondary"
                disabled={busy}
                aria-label={`Decline: ${what}`}
              >
                Decline
              </Button>
            </Form>
          )}
          <Link to={person} className="px-2 py-1 text-indigo-700 hover:underline">
            Their work
          </Link>
        </div>
      </Card>
    </li>
  );
}

function HoldLine({
  userId,
  kind,
  busy,
  button,
  children,
}: {
  userId: string;
  kind: 'review_all' | 'take_off_queue';
  busy: boolean;
  button: string;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <span className="text-slate-700">{children}</span>
      <Form method="post">
        <input type="hidden" name="userId" value={userId} />
        <input type="hidden" name="kind" value={kind} />
        <Button
          name="intent"
          value="end-hold"
          variant="secondary"
          disabled={busy}
          aria-label={button}
        >
          End
        </Button>
      </Form>
    </div>
  );
}

function Decided({ decided }: { decided: Proposals['decided'] }) {
  return (
    <details className="text-sm">
      <summary className="cursor-pointer font-semibold">Last decisions</summary>
      <ul className="mt-2 space-y-2">
        {decided.map((proposal) => (
          <li key={proposal.id} className="break-words text-slate-700">
            <strong>{proposal.accepted ? 'Accepted' : 'Declined'}</strong>
            {proposal.decidedByName && ` by ${proposal.decidedByName}`}
            {proposal.decidedAt && `, ${formatDateTime(proposal.decidedAt)}`}:{' '}
            {describeProposal(proposal.kind, proposal.userName)}. {proposal.event}
            {proposal.numbers.length > 0 && `: ${proposal.numbers.join(', ')}`}.
          </li>
        ))}
      </ul>
    </details>
  );
}
