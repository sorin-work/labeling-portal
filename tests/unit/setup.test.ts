import { describe, expect, it } from 'vitest';

import { isSetupCode, setupCode, slugOf } from '~/domain/setup';

const SECRET = 'a-secret-of-this-installation';

describe('the code for the first organisation', () => {
  it('is the same for every process with the same secret, and no other', () => {
    expect(setupCode(SECRET)).toMatch(/^[a-hj-km-np-z2-9]{4}(-[a-hj-km-np-z2-9]{4}){2}$/);
    expect(setupCode(SECRET)).toBe(setupCode(SECRET));
    expect(setupCode(`${SECRET}!`)).not.toBe(setupCode(SECRET));
  });

  it('is taken in capitals, with spaces and without dashes', () => {
    const code = setupCode(SECRET);
    for (const typed of [
      code,
      ` ${code.toUpperCase()} `,
      code.replace(/-/g, ''),
      code.replace(/-/g, ' '),
    ])
      expect(isSetupCode(typed, SECRET)).toBe(true);
  });

  it('refuses everything else', () => {
    const code = setupCode(SECRET);
    for (const typed of ['', '-', code.slice(0, -1), `${code}a`, setupCode('another secret')])
      expect(isSetupCode(typed, SECRET)).toBe(false);
  });
});

describe('the slug of an organisation', () => {
  it('keeps letters and digits', () => {
    expect(slugOf('Müller & Söhne 2')).toBe('muller-sohne-2');
    expect(slugOf('  Acme  Labeling, Inc. ')).toBe('acme-labeling-inc');
    expect(slugOf('a'.repeat(59) + ' bcd')).toBe('a'.repeat(59));
  });

  it('has one for a name without any', () => {
    expect(slugOf('株式会社')).toBe('organisation');
  });
});
