import { pageTaskData } from '~/models/files.server';
import { withoutModels } from '~/domain/model-columns';
import { useState } from 'react';
import { data, Form, Link, useNavigation } from 'react-router';

import { TextField } from '~/components/client/text-field';
import { LabelingInterface } from '~/components/labeling';
import { Alert, Badge, Button, Card } from '~/components/ui';
import { parseAnswerJson, type Answer } from '~/domain/answers';
import { MAX_CLIENT_NOTE, parseClientText, SETTLE_REFUSALS } from '~/domain/client-access';
import { finalAnswer } from '~/domain/outcome';
import { requireUser } from '~/lib/auth.server';
import { redirectWithFlash } from '~/lib/flash.server';
import { formatDateTime } from '~/lib/format';
import { badRequest, notFound } from '~/lib/http';
import { projectTitle } from '~/lib/meta';
import {
  findReturn,
  nextOpenReturn,
  settleRefusal,
  settleReturn,
  type SettleResult,
} from '~/models/client-batches.server';
import { projectSchema, requireProject } from '~/models/projects.server';

import type { Route } from './+types/client-return';

export function meta({ matches }: Route.MetaArgs) {
  return projectTitle(matches, 'From the client');
}

/** One task a client sent back, for a reviewer to look at again. */
export async function loader({ request, params }: Route.LoaderArgs) {
  const current = await requireUser(request);
  const project = await requireProject(current, params.projectId, 'review');
  const found = await findReturn(project.id, params.returnId);
  if (!found) throw notFound('Task not found');
  const { task } = found;
  const refusal = await settleRefusal(project, task.id, {
    userId: current.user.id,
    role: current.membership.role,
  });
  return {
    projectId: project.id,
    schema: projectSchema(project),
    id: found.id,
    task: {
      id: task.id,
      position: task.position,
      externalId: task.externalId,
      data: withoutModels(project, await pageTaskData(current.user.id, project, task)),
      result: task.consensus as Answer | null,
      complete: task.status === 'COMPLETE',
    },
    batch: found.batch.name,
    client: found.verdict && {
      by: found.verdict.decidedBy?.name ?? 'The client',
      at: found.verdict.createdAt,
      comment: found.verdict.comment,
      note: found.note,
    },
    answers: task.assignments.map((a) => ({
      id: a.id,
      annotator: a.user.name,
      answer: finalAnswer<Answer | null>(a.answer, a.reviews),
    })),
    settled: found.resolvedAt
      ? {
          by: found.resolvedBy?.name ?? 'Someone',
          at: found.resolvedAt,
          corrected: found.outcome === 'CORRECTED',
          reply: found.reply,
        }
      : null,
    refusal: refusal && SETTLE_REFUSALS[refusal],
  };
}

function refuse(result: Exclude<SettleResult, { ok: true }>) {
  switch (result.error) {
    case 'not_found':
      throw notFound('Task not found');
    case 'invalid':
      return data({ error: `The answer is not valid: ${result.message}` }, { status: 400 });
    case 'unchanged':
      return data(
        { error: 'That is the result already. Change it, or keep the result.' },
        { status: 400 },
      );
    case 'already_settled':
      return data({ error: 'Someone else settled this task just now.' }, { status: 409 });
    case 'not_finished':
      return data(
        { error: 'The work on this task was opened again, so it has no result to correct yet.' },
        { status: 409 },
      );
    case 'own_work':
    case 'other_stage':
    case 'four_eyes':
      return data({ error: SETTLE_REFUSALS[result.error] }, { status: 403 });
  }
}

/** POST: `keep` lets the result stand, `correct` gives the task another one. */
export async function action({ request, params }: Route.ActionArgs) {
  const current = await requireUser(request);
  const project = await requireProject(current, params.projectId, 'review');
  const form = await request.formData();
  const intent = form.get('intent');
  if (intent !== 'keep' && intent !== 'correct') throw badRequest('Unknown action');
  const reply = parseClientText(form.get('reply'), {
    max: MAX_CLIENT_NOTE,
    required: 'Tell the client what came of it.',
  });
  if (!reply.ok) return data({ error: reply.error }, { status: 400 });
  const person = { userId: current.user.id, role: current.membership.role };
  const result = await settleReturn(project, params.returnId, person, {
    reply: reply.value,
    ...(intent === 'keep'
      ? { outcome: 'KEPT' }
      : { outcome: 'CORRECTED', answer: parseAnswerJson(form.get('answer')) }),
  });
  if (!result.ok) return refuse(result);
  const next = result.left > 0 ? await nextOpenReturn(project, person) : null;
  const base = `/projects/${project.id}/client-returns`;
  return redirectWithFlash(
    request,
    next ? `${base}/${next}` : base,
    `${intent === 'keep' ? 'The result stands.' : 'The result is corrected.'}${
      result.left > 0 ? '' : ' That was the last one: the batch is with the client again.'
    }`,
  );
}

export function shouldRevalidate() {
  return true;
}

export default function ClientReturn({ loaderData, actionData }: Route.ComponentProps) {
  const { projectId, schema, task, client, settled, refusal, answers } = loaderData;
  return (
    <div className="space-y-6">
      <div>
        <Link
          to={`/projects/${projectId}/client-returns`}
          className="text-sm text-indigo-700 hover:underline"
        >
          ← Sent back by the client
        </Link>
        <h2 className="mt-2 text-lg font-semibold break-words">
          <Link to={`/projects/${projectId}/tasks/${task.id}`} className="hover:text-indigo-700">
            Task #{task.position}
          </Link>
          {task.externalId && (
            <span className="ml-2 font-mono text-sm text-slate-600">{task.externalId}</span>
          )}
        </h2>
        <p className="text-sm break-words text-slate-600">{loaderData.batch}</p>
      </div>
      {actionData?.error && (
        <div role="alert">
          <Alert>{actionData.error}</Alert>
        </div>
      )}
      {client && (
        <Card className="space-y-2 text-sm">
          <h3 className="font-semibold">What the client says</h3>
          {client.note && <p className="break-words whitespace-pre-wrap">{client.note}</p>}
          <p className="break-words whitespace-pre-wrap text-slate-700">
            {client.note && 'About the batch: '}
            {client.comment}
          </p>
          <p className="text-xs text-slate-600">
            {client.by}, {formatDateTime(client.at)}
          </p>
        </Card>
      )}
      {settled ? (
        <Card className="space-y-3">
          <p className="flex flex-wrap items-center gap-2 text-sm">
            <Badge tone={settled.corrected ? 'emerald' : 'slate'}>
              {settled.corrected ? 'Corrected' : 'Kept'}
            </Badge>
            by {settled.by}, {formatDateTime(settled.at)}
          </p>
          <p className="text-sm break-words whitespace-pre-wrap">{settled.reply}</p>
          <ReadOnly answer={task.result} loaderData={loaderData} />
        </Card>
      ) : refusal ? (
        <Card className="space-y-3">
          <p className="text-sm text-slate-600">{refusal}</p>
          <ReadOnly answer={task.result} loaderData={loaderData} />
        </Card>
      ) : (
        <Settle key={loaderData.id} loaderData={loaderData} />
      )}
      {answers.length > 0 && (
        <details>
          <summary className="cursor-pointer text-sm text-indigo-700">
            {answers.length === 1
              ? 'The answer it was made from'
              : `The ${answers.length} answers it was made from`}
          </summary>
          <div className="mt-3 space-y-3">
            {answers.map((a) => (
              <Card key={a.id}>
                <h3 className="mb-3 text-sm font-medium">{a.annotator}</h3>
                <LabelingInterface
                  schema={schema}
                  data={task.data}
                  value={a.answer}
                  onChange={() => {}}
                  readOnly
                />
              </Card>
            ))}
          </div>
        </details>
      )}
    </div>
  );
}

type LoaderData = Route.ComponentProps['loaderData'];

function ReadOnly({ answer, loaderData }: { answer: Answer | null; loaderData: LoaderData }) {
  return (
    <LabelingInterface
      schema={loaderData.schema}
      data={loaderData.task.data}
      value={answer}
      onChange={() => {}}
      readOnly
    />
  );
}

function Settle({ loaderData }: { loaderData: LoaderData }) {
  const { schema, task } = loaderData;
  const busy = useNavigation().state !== 'idle';
  const [correcting, setCorrecting] = useState(false);
  const [answer, setAnswer] = useState<Answer | null>(task.result);
  return (
    <Card>
      <Form method="post" className="space-y-4">
        <fieldset className="space-y-2 text-sm">
          <legend className="mb-1 font-semibold">The result</legend>
          <label className="flex items-center gap-2">
            <input
              type="radio"
              name="how"
              checked={!correcting}
              onChange={() => setCorrecting(false)}
            />
            Keep it as it is
          </label>
          <label className="flex items-center gap-2">
            <input
              type="radio"
              name="how"
              checked={correcting}
              disabled={!task.complete}
              onChange={() => setCorrecting(true)}
            />
            Correct it
            {!task.complete && ' (not now: the work on this task was opened again)'}
          </label>
        </fieldset>
        {correcting ? (
          <LabelingInterface schema={schema} data={task.data} value={answer} onChange={setAnswer} />
        ) : (
          <ReadOnly answer={task.result} loaderData={loaderData} />
        )}
        {correcting && (
          <input type="hidden" name="answer" value={answer ? JSON.stringify(answer) : ''} />
        )}
        <TextField
          label="Answer to the client"
          hint="The client reads this at the task. Names of colleagues are replaced."
          name="reply"
          max={MAX_CLIENT_NOTE}
          required
        />
        <Button name="intent" value={correcting ? 'correct' : 'keep'} disabled={busy}>
          {correcting ? 'Correct the result' : 'Keep the result'}
        </Button>
      </Form>
    </Card>
  );
}
