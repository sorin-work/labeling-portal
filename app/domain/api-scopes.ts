import type { ApiScope } from '@prisma/client';

/**
 * What a token of the JSON API may do. The scopes stand beside each other:
 * none contains another, and each call needs exactly one of them. The role of
 * the token's person is asked as well, on every request, so a scope never
 * opens what the person could not do on the pages.
 *
 * `READ` and `IMPORT` are what tokens could do before there were scopes.
 * Every call that came with `MANAGE` needs `MANAGE`, the reads among them
 * too, so a token made before can do what it could and nothing more. The
 * versions of the dataset are the exception: they need `READ`, which could
 * download the labels in them already, so that a script that trains a model
 * needs no token that can change anything.
 */
export const API_SCOPES: Record<ApiScope, { name: string; label: string; explains: string }> = {
  READ: {
    name: 'read',
    label: 'Read',
    explains: 'See projects, how far they are and tasks, and download the labels.',
  },
  IMPORT: {
    name: 'import',
    label: 'Import',
    explains: 'Add batches of tasks to projects. Needs the project manager or admin role.',
  },
  MANAGE: {
    name: 'manage',
    label: 'Manage',
    explains:
      'Make and change projects, their pay and their batches, set gold answers, hand in suggestions and list people with their numbers. Needs the project manager or admin role.',
  },
};

export const SCOPE_ORDER = ['READ', 'IMPORT', 'MANAGE'] as const satisfies readonly ApiScope[];

/** Reads the ticked scopes of a form, in the usual order; what is no scope is left out. */
export function readScopes(values: readonly unknown[]): ApiScope[] {
  return SCOPE_ORDER.filter((scope) => values.includes(API_SCOPES[scope].name));
}

/** The scopes in words: "read", "read and import". */
export function describeScopes(scopes: readonly ApiScope[]): string {
  const names = SCOPE_ORDER.filter((s) => scopes.includes(s)).map((s) => API_SCOPES[s].name);
  if (names.length < 2) return names[0] ?? 'nothing';
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** Why a token with these scopes is refused where `needed` is asked for. */
export function scopeRefusal(scopes: readonly ApiScope[], needed: ApiScope): string {
  if (scopes.length === 1 && scopes[0] === 'READ' && needed !== 'READ') {
    return needed === 'IMPORT'
      ? 'This token is read-only.'
      : 'This token is read-only. This call needs the scope manage.';
  }
  return `This token may ${describeScopes(scopes)}. This call needs the scope ${API_SCOPES[needed].name}.`;
}
