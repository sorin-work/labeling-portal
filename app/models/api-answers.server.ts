import { Prisma } from '@prisma/client';

import type { TokenRef } from '~/lib/auth.server';
import { prisma } from '~/lib/db.server';

/**
 * Idempotency keys of the writes of the API. The answer to a write is stored
 * in the transaction of the change itself, so there is never a change whose
 * key is not known, nor a key whose change was not made. A refused request
 * stores nothing: the same key can be used again once it is put right, as
 * for an import.
 *
 * An import keeps its key on the batch it makes, per project, and does not
 * come here.
 */

type Tx = Prisma.TransactionClient;

/** How long an answer can be asked for again. */
const KEPT_DAYS = 30;

export type Answer = { body: Record<string, unknown>; headers: Record<string, string> };

/**
 * What the API adds to a change made by a model function: the token, for the
 * audit entry, and `keep`, which the function calls with its result as the
 * last thing in its transaction. A function that finds nothing to change does
 * not call it.
 */
export type ApiCall<Result> = {
  token: TokenRef;
  keep: (tx: Tx, result: Result) => Promise<void>;
};

export type StoredAnswer = { answer: Answer } | 'other_request' | null;

export async function findAnswer(
  tokenId: string,
  key: string,
  hash: string,
): Promise<StoredAnswer> {
  const row = await prisma.apiAnswer.findUnique({ where: { tokenId_key: { tokenId, key } } });
  if (!row) return null;
  if (row.requestHash !== hash) return 'other_request';
  return {
    answer: { body: row.body as Answer['body'], headers: row.headers as Answer['headers'] },
  };
}

export async function storeAnswer(
  db: Tx | typeof prisma,
  request: { tokenId: string; key: string; hash: string },
  answer: Answer,
) {
  await db.apiAnswer.create({
    data: {
      tokenId: request.tokenId,
      key: request.key,
      requestHash: request.hash,
      body: answer.body as Prisma.InputJsonObject,
      headers: answer.headers,
    },
  });
}

/** Whether a write failed because the same key was stored by a request that was faster. */
export function isKeyTaken(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2002' &&
    error.meta?.modelName === 'ApiAnswer'
  );
}

/** Removes a token's answers that are older than they are promised to be kept. */
export async function pruneAnswers(tokenId: string, now = new Date()): Promise<void> {
  const before = new Date(now.getTime() - KEPT_DAYS * 24 * 60 * 60_000);
  await prisma.apiAnswer.deleteMany({ where: { tokenId, createdAt: { lt: before } } });
}
