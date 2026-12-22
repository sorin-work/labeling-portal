import { redirect } from 'react-router';

import { parseLayoutChoice } from '~/domain/work-layout';
import { requireUser } from '~/lib/auth.server';
import { jsonError, requireSameOrigin } from '~/lib/http';
import { saveLayoutChoice } from '~/models/work-layout.server';

import type { Route } from './+types/layout-choice';

/**
 * POST: a labeling page keeps the person's layout, text size and spacing for
 * one labeling kind here. A plain `fetch`, like the draft autosave: a save
 * that fails must not put the error page in place of the task. It is always
 * the signed-in person's own choice, so nothing names whose it is.
 */
export async function action({ request }: Route.ActionArgs) {
  requireSameOrigin(request);
  const { user } = await requireUser(request);
  const parsed = parseLayoutChoice(await request.formData());
  if (!parsed.ok) return jsonError(parsed.error, 400);
  await saveLayoutChoice(user.id, parsed.value.kind, parsed.value.choice);
  return Response.json({ ok: true });
}

export async function loader() {
  return redirect('/my-work');
}
