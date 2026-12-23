import { afterEach, describe, expect, it, vi } from 'vitest';

import { readImportFile } from '~/domain/import';
import {
  addressBlock,
  DEMO_OFF,
  DEMO_PEOPLE,
  DEMO_ROLES,
  readDemoRole,
  timeLeft,
  type DemoOff,
} from '~/domain/public-demo';
import { offInDemo, refuseInDemo } from '~/lib/public-demo.server';

afterEach(() => vi.unstubAllEnvs());

const all = Object.keys(DEMO_OFF) as DemoOff[];

describe('what is off', () => {
  it('is on in an installation that is no demo', () => {
    // anything but the one word leaves it an ordinary installation
    for (const value of [undefined, '', 'false', '1', 'TRUE']) {
      vi.stubEnv('PUBLIC_DEMO', value);
      for (const what of all) {
        expect(offInDemo(what)).toBe(false);
        expect(() => refuseInDemo(what)).not.toThrow();
      }
    }
  });

  it('is refused with its sentence in the demo', () => {
    vi.stubEnv('PUBLIC_DEMO', 'true');
    for (const what of all) {
      let thrown: unknown;
      try {
        refuseInDemo(what);
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(Response);
      expect(thrown).toMatchObject({ status: 403, statusText: DEMO_OFF[what] });
    }
  });
});

describe('the roles of a visitor', () => {
  it('leave the admin out', () => {
    expect(DEMO_PEOPLE.ADMIN).toBeNull();
    expect(readDemoRole('ADMIN')).toBeNull();
    expect(readDemoRole('admin')).toBeNull();
    expect(readDemoRole(null)).toBeNull();
    for (const role of DEMO_ROLES) {
      expect(readDemoRole(role)).toBe(role);
      expect(DEMO_PEOPLE[role]).toBeTruthy();
    }
  });
});

describe('timeLeft', () => {
  const now = new Date('2026-12-23T10:00:00Z');
  it.each([
    [24 * 60, 'about 24 hours'],
    [90, 'about 2 hours'],
    [89, '89 minutes'],
    [1, '1 minute'],
    [0, '1 minute'],
    [-5, '1 minute'],
  ])('%i minutes: %s', (minutes, said) => {
    expect(timeLeft(new Date(now.getTime() + minutes * 60_000), now)).toBe(said);
  });
});

describe('addressBlock', () => {
  it.each([
    ['203.0.113.9', '203.0.113.9'],
    ['::ffff:203.0.113.9', '203.0.113.9'],
    ['::FFFF:203.0.113.9', '203.0.113.9'],
    ['2001:db8:1:2:3:4:5:6', '2001:db8:1:2::/64'],
    ['2001:0DB8:0001:0002::1', '2001:db8:1:2::/64'],
    ['2001:db8::1', '2001:db8:0:0::/64'],
    ['2001:db8::', '2001:db8:0:0::/64'],
    ['::1', '0:0:0:0::/64'],
    ['fe80::1%eth0', 'fe80:0:0:0::/64'],
    ['unknown', 'unknown'],
  ])('%s counts as %s', (address, block) => {
    expect(addressBlock(address)).toBe(block);
  });
});

describe('an import with pictures of this site only', () => {
  const schema = {
    kind: 'image_classification' as const,
    imageField: 'image_url',
    labels: ['cat', 'dog'],
    multiple: false,
  };
  const read = (address: string, ownPicturesOnly: boolean) =>
    readImportFile(
      new TextEncoder().encode(JSON.stringify([{ image_url: address }])),
      'rows.json',
      schema,
      { ownPicturesOnly },
    ).ok;

  it('takes a path and nothing that leads elsewhere', () => {
    expect(read('/demo/street-1.svg', true)).toBe(true);
    for (const address of [
      'https://elsewhere.example/a.jpg',
      'HTTP://elsewhere.example/a.jpg',
      '//elsewhere.example/a.jpg',
      '/\\elsewhere.example/a.jpg',
      'a.jpg',
    ]) {
      expect(read(address, true), address).toBe(false);
    }
    expect(read('https://elsewhere.example/a.jpg', false)).toBe(true);
  });
});
