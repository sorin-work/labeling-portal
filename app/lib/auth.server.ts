import type { ApiScope, Membership, Role, Theme, User } from '@prisma/client';
import { redirect } from 'react-router';

import { DEMO_OFF } from '~/domain/public-demo';

import { prisma } from './db.server';
import { publicDemo } from './env.server';
import { forbidden } from './http';
import { verifySignIn } from './password.server';
import { limitDemoPost, offInDemo } from './public-demo.server';
import { RateLimiter } from './rate-limit.server';
import { getSession, sessionVersionOf } from './session.server';
import { hashToken, TOKEN_PREFIX } from './tokens.server';

export type CurrentUser = {
  user: Pick<User, 'id' | 'email' | 'name'>;
  membership: Pick<Membership, 'id' | 'orgId' | 'role'>;
  /** the organisation asks the second step of this role and it is not on yet */
  mustSetUpTwoStep?: boolean;
  /** light or dark, for the pages; not set for a token */
  theme?: Theme;
  /** a visitor of the public demo, and when their organisation goes away */
  demo?: { endsAt: Date };
  /** the token of a request to the JSON API, for the audit trail; never set on a page */
  token?: TokenRef;
};

/** An API token by the name its owner gave it. */
export type TokenRef = { id: string; name: string };

/** The pages someone the two-step rule applies to can still open before setting it up. */
const SETUP_PATHS = ['/account', '/logout', '/theme'];

/** Checks an email/password pair and returns the user with their first membership. */
export async function authenticate(email: string, password: string) {
  const user = await prisma.user.findUnique({
    where: { email: email.trim().toLowerCase() },
    include: { memberships: { orderBy: { createdAt: 'asc' }, take: 1 } },
  });
  const ok = await verifySignIn(password, user?.passwordHash);
  if (!user || !ok || user.memberships.length === 0) return null;
  return { user, membership: user.memberships[0] };
}

/** Paths of the JSON API, where a session cookie never counts. */
export function isApiPath(request: Request): boolean {
  const { pathname } = new URL(request.url);
  return pathname === '/api' || pathname.startsWith('/api/');
}

export async function getCurrentUser(request: Request): Promise<CurrentUser | null> {
  // the API takes tokens only; a route there that asks for the session gets nobody
  if (isApiPath(request)) return null;
  const session = await getSession(request);
  const userId = session.get('userId');
  const orgId = session.get('orgId');
  if (!userId || !orgId) return null;
  const membership = await prisma.membership.findUnique({
    where: { orgId_userId: { orgId, userId } },
    include: {
      user: {
        select: {
          id: true,
          email: true,
          name: true,
          sessionVersion: true,
          totpEnabledAt: true,
          theme: true,
        },
      },
      org: {
        select: { twoStepRequired: true, demo: { select: { startedAt: true, endsAt: true } } },
      },
    },
  });
  if (!membership) return null;
  // A demo installation opens the demo's organisations and nothing else, and
  // each only while a visitor has it. Any other installation opens none that
  // an earlier demo left in its database: there nothing would be off.
  const endsAt = membership.org.demo?.startedAt ? membership.org.demo.endsAt : null;
  if (publicDemo() ? !endsAt || endsAt <= new Date() : membership.org.demo) return null;
  // every session made before the last "sign out everywhere" or password change
  if (membership.user.sessionVersion !== sessionVersionOf(session.get('v'))) return null;
  const { user: account, org, ...rest } = membership;
  const user = { id: account.id, email: account.email, name: account.name };
  const mustSetUpTwoStep =
    org.twoStepRequired &&
    (rest.role === 'ADMIN' || rest.role === 'PROJECT_MANAGER') &&
    account.totpEnabledAt === null;
  return {
    user,
    membership: { id: rest.id, orgId: rest.orgId, role: rest.role },
    theme: account.theme,
    ...(mustSetUpTwoStep ? { mustSetUpTwoStep } : {}),
    ...(endsAt ? { demo: { endsAt } } : {}),
  };
}

/**
 * The signed-in person, or the way to the sign-in page. Clients are turned
 * away unless the caller lets them in with `clients: true`: a route written
 * for the people who do the work is closed to them without having to think of
 * it. Whoever opens a route to clients answers for everything it sends them
 * (docs/architecture.md, "Access for clients"), and
 * tests/integration/client-walk.test.ts has to be told.
 */
export async function requireUser(
  request: Request,
  { clients = false }: { clients?: boolean } = {},
): Promise<CurrentUser> {
  // closed by default: an API route that forgot `apiRoute` answers 401, not a sign-in page
  if (isApiPath(request)) throw apiError(401, 'The API takes a token, not a session.');
  const current = await getCurrentUser(request);
  if (!current) {
    const url = new URL(request.url);
    const next = url.pathname + url.search;
    throw redirect(next === '/' ? '/login' : `/login?next=${encodeURIComponent(next)}`);
  }
  if (current.mustSetUpTwoStep && !SETUP_PATHS.includes(new URL(request.url).pathname)) {
    throw redirect('/account?twoStep=required');
  }
  if (current.membership.role === 'CLIENT' && !clients) throw forbidden();
  if (current.demo) await limitDemoPost(request, current.membership.orgId);
  return current;
}

/** Like requireUser, but answers 403 unless the member has one of the given roles. */
export async function requireRole(request: Request, roles: Role[]): Promise<CurrentUser> {
  const current = await requireUser(request);
  if (!roles.includes(current.membership.role)) {
    throw new Response('You do not have access to this page.', { status: 403 });
  }
  return current;
}

export type ApiUser = CurrentUser & { token: TokenRef & { scopes: ApiScope[] } };

/** An error of the JSON API: always JSON, never a redirect or a page. */
export function apiError(status: number, error: string, headers?: HeadersInit): Response {
  return Response.json({ error }, { status, headers: { 'Cache-Control': 'no-store', ...headers } });
}

/** 120 requests a minute per token, counted in the database for every process together. */
export const apiLimiter = new RateLimiter('api', 120, 60_000);

/** `lastUsedAt` is written at most this often, so a read is not a write every time. */
const LAST_USED_EVERY_MS = 60_000;

/**
 * Who a request to the JSON API is, from its `Authorization: Bearer` token.
 * The only place a token is read: pages never look at the header, and this
 * never looks at the session cookie, so the two ways in stay apart. It
 * answers JSON 401 for no token or one that is unknown, revoked or expired
 * or whose person has left the organisation, and 429 past the per-token
 * limit. It only says who it is; what the token may do (its scopes) is
 * `apiRoute`'s to decide. The role is the membership's as it is now, read on
 * every request as for the pages, so the same `requireProject` and `can`
 * checks apply.
 */
export async function requireApiUser(request: Request, now = new Date()): Promise<ApiUser> {
  if (offInDemo('tokens')) throw apiError(403, DEMO_OFF.tokens);
  const header = request.headers.get('Authorization') ?? '';
  const match = /^Bearer\s+(\S+)$/i.exec(header);
  if (!match || !match[1].startsWith(TOKEN_PREFIX)) {
    throw apiError(401, 'An API token is needed: Authorization: Bearer lp_...', {
      'WWW-Authenticate': 'Bearer',
    });
  }
  const token = await prisma.apiToken.findUnique({ where: { tokenHash: hashToken(match[1]) } });
  if (!token || token.revokedAt !== null || (token.expiresAt !== null && token.expiresAt <= now)) {
    throw apiError(401, 'The token is unknown, revoked or expired.', {
      'WWW-Authenticate': 'Bearer error="invalid_token"',
    });
  }
  const membership = await prisma.membership.findUnique({
    where: { orgId_userId: { orgId: token.orgId, userId: token.userId } },
    include: {
      user: { select: { id: true, email: true, name: true, totpEnabledAt: true } },
      org: { select: { twoStepRequired: true } },
    },
  });
  if (!membership)
    throw apiError(401, 'The token belongs to someone who has left the organisation.');
  // the organisation's two-step rule covers tokens too: one made before the
  // rule, or before a reset, stops working until its person has a second step
  if (
    membership.org.twoStepRequired &&
    (membership.role === 'ADMIN' || membership.role === 'PROJECT_MANAGER') &&
    membership.user.totpEnabledAt === null
  ) {
    throw apiError(
      403,
      'The organisation requires two-step sign-in for this role. Its owner has to set it up on the account page before the token works again.',
    );
  }
  // no API for clients: its answers name people and mark gold tasks
  if (membership.role === 'CLIENT') throw apiError(403, 'The API is not open to clients.');
  const limit = await apiLimiter.hit(token.id, now.getTime());
  if (!limit.allowed) {
    throw apiError(429, 'Too many requests with this token.', {
      'Retry-After': String(limit.retryAfterSeconds),
    });
  }
  await prisma.apiToken.updateMany({
    where: {
      id: token.id,
      OR: [
        { lastUsedAt: null },
        { lastUsedAt: { lt: new Date(now.getTime() - LAST_USED_EVERY_MS) } },
      ],
    },
    data: { lastUsedAt: now },
  });
  const { user: account, org: _org, ...rest } = membership;
  const user = { id: account.id, email: account.email, name: account.name };
  return {
    user,
    membership: { id: rest.id, orgId: rest.orgId, role: rest.role },
    token: { id: token.id, name: token.name, scopes: token.scopes },
  };
}
