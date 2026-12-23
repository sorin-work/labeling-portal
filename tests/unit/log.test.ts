import { Prisma } from '@prisma/client';
import { describe, expect, it } from 'vitest';

import {
  errorFields,
  isRequestId,
  jsonLine,
  PlainError,
  stackFrames,
  textLine,
} from '~/domain/log';

const SECRET = 'ann@example.com';

function thrown(work: () => unknown): unknown {
  try {
    work();
  } catch (error) {
    return error;
  }
  throw new Error('nothing was thrown');
}

describe('an error in the log', () => {
  it('is its class and the places in the code, without the message', () => {
    const error = thrown(() => JSON.parse(`${SECRET} is no JSON`)) as Error;
    // this is why
    expect(error.message).toContain('ann@');
    const fields = errorFields(error);
    expect(fields).toMatchObject({ error: 'SyntaxError' });
    expect(JSON.stringify(fields)).not.toContain('ann@');
    expect(fields.stack).toEqual(
      expect.arrayContaining([expect.stringMatching(/^at .*log\.test\.ts:\d+:\d+\)?$/)]),
    );
  });

  it('has no line of a message that looks like a place', () => {
    const error = new Error(`first\n    at ${SECRET} (/tmp/x.js:1:1)\nlast`);
    expect(stackFrames(error).join()).not.toContain(SECRET);
    // the head of the stack still has the old message
    const changed = new Error(`${SECRET}\nsecond ${SECRET}`);
    changed.message = 'other';
    expect(stackFrames(changed).length).toBeGreaterThan(0);
    expect(stackFrames(changed).join()).not.toContain(SECRET);
  });

  it('names the code and the model of a Prisma error and none of its arguments', () => {
    const error = new Prisma.PrismaClientKnownRequestError(
      `\nInvalid \`prisma.user.create()\` invocation:\n\n{ data: { email: "${SECRET}" } }`,
      {
        code: 'P2002',
        clientVersion: '6',
        meta: { modelName: 'User', target: ['email'], code: '23505', message: SECRET },
      },
    );
    const fields = errorFields(error);
    expect(fields).toMatchObject({
      error: 'PrismaClientKnownRequestError',
      code: 'P2002',
      model: 'User',
      sqlstate: '23505',
    });
    expect(JSON.stringify(fields)).not.toContain(SECRET);
  });

  it('gives a reason only when it is a sentence of ours', () => {
    expect(errorFields(new PlainError('The mail server did not answer in time.')).reason).toBe(
      'The mail server did not answer in time.',
    );
    expect(errorFields(new Error(SECRET)).reason).toBeUndefined();
  });

  it('follows the cause, and trusts neither names nor codes', () => {
    const cause = Object.assign(new Error(SECRET), { code: 'ECONNREFUSED' });
    const error = Object.assign(new Error(SECRET, { cause }), { code: SECRET });
    error.name = `Error of ${SECRET}`;
    const fields = errorFields(error);
    expect(fields).toMatchObject({ error: 'Error', cause: { code: 'ECONNREFUSED' } });
    expect(JSON.stringify(fields)).not.toContain(SECRET);
    const round = new Error('a');
    round.cause = round;
    expect(() =>
      jsonLine({ time: '', level: 'error', event: 'x', ...errorFields(round) }),
    ).not.toThrow();
  });

  it('says little about a thrown value', () => {
    expect(errorFields(SECRET)).toEqual({ error: 'a thrown string' });
  });
});

describe('a line', () => {
  const line = {
    time: '2026-12-23T12:00:01.000Z',
    level: 'error',
    event: 'error',
    id: '7f3a7f3a',
    what: 'a request broke',
    code: undefined,
    stack: ['at one', 'at two'],
    cause: { error: 'Error', stack: ['at three'] },
  } as const;

  it('is one line of JSON', () => {
    const json = jsonLine({ ...line, stack: [...line.stack], cause: { error: 'a\nb' } });
    expect(json).not.toContain('\n');
    expect(JSON.parse(json)).toMatchObject({ id: '7f3a7f3a', stack: ['at one', 'at two'] });
  });

  it('is readable as text', () => {
    expect(
      textLine({ ...line, stack: [...line.stack], cause: { ...line.cause, stack: ['at three'] } }),
    ).toBe(
      [
        '12:00:01 error error id=7f3a7f3a what="a request broke" cause.error=Error',
        '    at one',
        '    at two',
        '    at three',
      ].join('\n'),
    );
  });
});

describe('the id of a request', () => {
  it('is letters, digits, dashes and nothing else', () => {
    expect(isRequestId('7f3a09bc11de')).toBe(true);
    expect(isRequestId('0b0e4a52-6d5c-4a4e-9f0e-5a4c0f3b8f11')).toBe(true);
    for (const wrong of [
      'short',
      'a'.repeat(65),
      SECRET,
      'with space 1',
      'x\ny1234567',
      '',
      undefined,
      ['a'],
    ]) {
      expect(isRequestId(wrong)).toBe(false);
    }
  });
});
