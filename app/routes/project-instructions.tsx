import { data, Form, Link, redirect, useNavigation } from 'react-router';

import { TextDiffView } from '~/components/instructions/text-diff-view';
import { VersionList } from '~/components/instructions/versions-card';
import { MarkdownBody } from '~/components/markdown';
import { Alert, Button, Card } from '~/components/ui';
import { renderMarkdown, withHeadingsFrom } from '~/domain/markdown';
import { requireUser } from '~/lib/auth.server';
import { redirectWithFlash } from '~/lib/flash.server';
import { formatDateTime } from '~/lib/format';
import { badRequest, forbidden } from '~/lib/http';
import { projectTitle } from '~/lib/meta';
import { can } from '~/lib/permissions';
import {
  confirmInstructions,
  readingPage,
  stopAskingToConfirm,
} from '~/models/instructions.server';
import { requireProject } from '~/models/projects.server';

import type { Route } from './+types/project-instructions';

export function meta({ matches }: Route.MetaArgs) {
  return projectTitle(matches, 'Instructions');
}

/**
 * The instructions with what changed in them, and "I have read this". `for`
 * is a piece of the person's own work they came from: the comparison starts
 * at the version that was made under, and the page leads back to it.
 */
export async function loader({ request, params }: Route.LoaderArgs) {
  const current = await requireUser(request);
  const project = await requireProject(current, params.projectId);
  const search = new URL(request.url).searchParams;
  const page = await readingPage(project, current.user.id, search.get('for'));
  return {
    ...page,
    projectId: project.id,
    canConfirm: can(current.membership.role, 'annotate'),
    // under a heading of this page
    instructionsHtml: withHeadingsFrom(renderMarkdown(project.instructions), 3),
  };
}

export async function action({ request, params }: Route.ActionArgs) {
  const current = await requireUser(request);
  const project = await requireProject(current, params.projectId);
  const form = await request.formData();
  const intent = form.get('intent');
  const overview = `/projects/${project.id}`;

  if (intent === 'stop-asking') {
    if (!can(current.membership.role, 'manageProjects')) throw forbidden();
    const lifted = await stopAskingToConfirm(project, current.user.id);
    return redirectWithFlash(
      request,
      overview,
      lifted ? 'Nobody has to confirm the instructions now.' : 'Nobody had to confirm them.',
    );
  }
  if (intent !== 'confirm') throw badRequest('Unknown action');
  if (!can(current.membership.role, 'annotate')) throw forbidden();
  const number = Number(form.get('version'));
  const confirmed = Number.isInteger(number)
    ? await confirmInstructions(project.id, current.user.id, number)
    : { ok: false as const };
  if (!confirmed.ok) throw badRequest('There is no such version');
  if (confirmed.newer) {
    // the page is loaded again and shows what is new since the one just read
    return data({
      error: 'The instructions changed again while you were reading. This is what is new since.',
    });
  }
  // back to the work they came from, which the loader looks up again
  const from = new URL(request.url).searchParams.get('for');
  const { back } = await readingPage(project, current.user.id, from);
  if (back) return redirect(back.to);
  return redirectWithFlash(request, overview, 'Thank you. You can take tasks now.');
}

export default function ProjectInstructions({ loaderData, actionData }: Route.ComponentProps) {
  const { projectId, current, known, comparison, notes, back, confirmedAt, mustRead } = loaderData;
  const busy = useNavigation().state !== 'idle';
  return (
    <div className="space-y-6">
      <div>
        <Link
          to={back?.to ?? `/projects/${projectId}`}
          className="text-sm text-indigo-700 hover:underline"
        >
          ← {back?.label ?? 'Overview'}
        </Link>
        <h2 className="mt-2 text-xl font-semibold">
          Instructions{current !== null && `, version ${current}`}
        </h2>
      </div>
      {actionData?.error && <Alert tone="info">{actionData.error}</Alert>}
      {loaderData.canConfirm && mustRead && (
        <Alert tone="info">
          {comparison
            ? 'Read what changed and confirm it below. Until then you get no new task here; the task you may have open is not affected.'
            : 'Read the instructions and confirm it below. Until then you get no new task here.'}
        </Alert>
      )}
      <div className={comparison ? 'grid items-start gap-6 lg:grid-cols-2' : 'max-w-3xl'}>
        {comparison && (
          <Card className="min-w-0">
            <section aria-labelledby="what-changed" className="space-y-3">
              <h3 id="what-changed" className="text-base font-semibold">
                {known === null
                  ? `What changed in version ${comparison.to}`
                  : `What changed since version ${known}, the last one you worked with`}
              </h3>
              <VersionList versions={notes} />
              <TextDiffView diff={comparison.diff} summary={comparison.summary} />
            </section>
          </Card>
        )}
        <Card className="min-w-0">
          <section aria-labelledby="full-text">
            <h3 id="full-text" className="mb-3 text-base font-semibold">
              The full text
            </h3>
            {loaderData.instructionsHtml ? (
              <MarkdownBody html={loaderData.instructionsHtml} className="break-words" />
            ) : (
              <p className="text-sm text-slate-600">No instructions for this project.</p>
            )}
          </section>
        </Card>
      </div>
      {loaderData.canConfirm && current !== null && (
        <Card>
          {confirmedAt ? (
            <p className="text-sm text-slate-700">
              You confirmed version {current} on {formatDateTime(confirmedAt)}.
            </p>
          ) : (
            <Form method="post" className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <input type="hidden" name="version" value={current} />
              <Button name="intent" value="confirm" disabled={busy}>
                I have read this
              </Button>
              <p className="text-sm text-slate-600">
                Managers see on the members page who has confirmed version {current}.
              </p>
            </Form>
          )}
        </Card>
      )}
    </div>
  );
}
