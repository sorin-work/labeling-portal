import { redirect } from 'react-router';

import { getCurrentUser } from '~/lib/auth.server';
import { destroyUserSession } from '~/lib/session.server';
import { endDemo } from '~/models/public-demo.server';

import type { Route } from './+types/logout';

export async function action({ request }: Route.ActionArgs) {
  // nobody can sign in to a demo again, so it is over
  const current = await getCurrentUser(request);
  if (current?.demo) await endDemo(current.membership.orgId);
  return destroyUserSession(request);
}

export async function loader() {
  return redirect('/');
}
