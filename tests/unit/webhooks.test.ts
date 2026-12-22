import { createHmac } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import {
  checkWebhookUrl,
  eventLabel,
  isPublicAddress,
  messageSubject,
  parseWebhookForm,
  SUBSCRIBABLE_EVENTS,
  webhookErrorText,
  webhookHost,
} from '~/domain/webhooks';
import { publicUrl } from '~/lib/env.server';
import { checkedAddresses, newWebhookSecret, signWebhook } from '~/lib/webhook-sender.server';

describe('which IP addresses a webhook may reach', () => {
  const refused: Record<string, string[]> = {
    loopback: ['127.0.0.1', '127.255.255.254', '::1', '0:0:0:0:0:0:0:1'],
    unspecified: ['0.0.0.0', '0.1.2.3', '::'],
    private: ['10.0.0.1', '10.255.255.255', '172.16.0.1', '172.31.255.255', '192.168.1.1'],
    'shared (CGNAT)': ['100.64.0.1', '100.127.255.255'],
    'link-local and metadata': ['169.254.0.1', '169.254.169.254', 'fe80::1', 'febf::1'],
    'metadata over IPv6': ['fd00:ec2::254'],
    'a link-local address with its interface': ['fe80::1%eth0'],
    'unique local': ['fc00::1', 'fdff:ffff::1'],
    'site-local': ['fec0::1'],
    multicast: ['224.0.0.1', '239.255.255.255', 'ff02::1', 'ff0e::1'],
    reserved: ['240.0.0.1', '255.255.255.255', '192.0.0.1', '192.88.99.1'],
    benchmark: ['198.18.0.1', '198.19.255.255'],
    documentation: ['192.0.2.1', '198.51.100.1', '203.0.113.1', '2001:db8::1', '3fff::1'],
    'IPv4 mapped into IPv6': [
      '::ffff:127.0.0.1',
      '::ffff:7f00:1',
      '::ffff:10.0.0.1',
      '::FFFF:169.254.169.254',
      '::ffff:8.8.8.8',
      '0:0:0:0:0:ffff:127.0.0.1',
    ],
    'IPv4 compatible': ['::127.0.0.1', '::7f00:1'],
    'translated (NAT64)': ['64:ff9b::7f00:1', '64:ff9b::127.0.0.1', '64:ff9b:1::a00:1'],
    'tunnelled (6to4, Teredo, ORCHID)': ['2002:7f00:1::', '2001::1', '2001:0:1::', '2001:20::1'],
    'discard only': ['100::1'],
    'not an address': [
      '',
      'localhost',
      'example.com',
      '1.2.3',
      '1.2.3.4.5',
      '256.1.1.1',
      '8.8.8.999',
      '010.0.0.1',
      '08.8.8.8',
      '0x7f.0.0.1',
      '2130706433',
      ' 8.8.8.8',
      '8.8.8.8 ',
      '8.8.8.8\n',
      ':',
      ':::',
      'g::1',
      '1:2:3:4:5:6:7:8:9',
      '2606:4700:::1',
      '[2606:4700::1111]',
    ],
  };
  for (const [what, addresses] of Object.entries(refused)) {
    it(`refuses ${what}`, () => {
      for (const address of addresses) expect(isPublicAddress(address), address).toBe(false);
    });
  }

  it('takes public ones, also right beside the refused ranges', () => {
    for (const address of [
      '1.1.1.1',
      '8.8.8.8',
      '9.255.255.255',
      '11.0.0.0',
      '100.63.255.255',
      '100.128.0.0',
      '126.255.255.255',
      '128.0.0.1',
      '169.253.255.255',
      '169.255.0.1',
      '172.15.255.255',
      '172.32.0.1',
      '192.88.98.1',
      '192.167.255.255',
      '192.169.0.1',
      '198.17.255.255',
      '198.20.0.1',
      '223.255.255.255',
      '2606:4700::1111',
      '2001:4860:4860::8888',
      '2001:200::1',
      '2a00:1450:4001:81b::200e',
      '2A00:1450::1',
      '3fff:1000::1',
    ]) {
      expect(isPublicAddress(address), address).toBe(true);
    }
  });
});

describe('the address of a webhook', () => {
  const error = (raw: string, allowed: string[] = []) => {
    const checked = checkWebhookUrl(raw, allowed);
    return checked.ok ? null : checked.error;
  };

  it('is https and public', () => {
    expect(error('https://hooks.example.com/a?key=1')).toBeNull();
    expect(error('https://hooks.example.com:8443/')).toBeNull();
    expect(error('  https://8.8.8.8/  ')).toBeNull();
    expect(error('http://hooks.example.com/')).toMatch(/https/);
    expect(error('ftp://hooks.example.com/')).toMatch(/https/);
    expect(error('javascript:alert(1)')).toMatch(/https/);
    expect(error('hooks.example.com')).toMatch(/not a web address/);
    expect(error('https://hooks example.com')).toMatch(/not a web address/);
    expect(error('')).toMatch(/Give the address/);
    expect(error(`https://hooks.example.com/${'a'.repeat(500)}`)).toMatch(/under 500/);
  });

  it('names no host inside a network, however it is written', () => {
    for (const host of [
      'localhost',
      'intranet',
      'db.internal',
      'printer.local',
      'localhost.',
      '127.0.0.1',
      '127.1',
      '2130706433',
      '0x7f000001',
      '0177.0.0.1',
      '10.0.0.5',
      '169.254.169.254',
      '[::1]',
      '[::ffff:127.0.0.1]',
      '[fd00::1]',
    ]) {
      expect(error(`https://${host}/`), host).toMatch(/inside a network/);
    }
  });

  it('may be inside, and http, only when the host is allowed by name', () => {
    const allowed = ['hooks.internal', '10.0.0.5', '::1'];
    expect(error('http://hooks.internal:8080/x', allowed)).toBeNull();
    expect(error('http://HOOKS.internal./x', allowed)).toBeNull();
    expect(error('http://10.0.0.5/', allowed)).toBeNull();
    expect(error('http://[::1]/', allowed)).toBeNull();
    expect(error('https://10.0.0.6/', allowed)).toMatch(/inside a network/);
    expect(error('http://other.example.com/', allowed)).toMatch(/https/);
    expect(error('https://not.hooks.internal/', allowed)).toMatch(/inside a network/);
  });

  it('carries no password and no fragment', () => {
    expect(error('https://user:secret@hooks.example.com/')).toMatch(/name and password/);
    // what looks like the host is only a user name here
    expect(error('https://hooks.example.com@127.0.0.1/')).toMatch(/name and password/);
    const checked = checkWebhookUrl('https://hooks.example.com/a#b');
    expect(checked.ok && checked.url.href).toBe('https://hooks.example.com/a');
  });

  it('is looked up, and every answer has to be public', async () => {
    const url = new URL('https://hooks.example.com/');
    const answers = (...addresses: string[]) =>
      checkedAddresses(url, false, async () =>
        addresses.map((address) => ({ address, family: 4 })),
      );
    expect(await answers('8.8.8.8', '1.1.1.1')).toMatchObject({ ok: true });
    expect(await answers('8.8.8.8', '192.168.0.1')).toEqual({ ok: false, error: 'address' });
    expect(await answers()).toEqual({ ok: false, error: 'dns' });
    // an address in the URL is checked without a lookup
    const never = () => Promise.reject(new Error('looked up'));
    expect(await checkedAddresses(new URL('https://8.8.8.8/'), false, never)).toEqual({
      ok: true,
      addresses: [{ address: '8.8.8.8', family: 4 }],
    });
    expect(await checkedAddresses(new URL('https://[::1]/'), false, never)).toEqual({
      ok: false,
      error: 'address',
    });
  });
});

describe('the form of a webhook', () => {
  const form = (url: string, ...events: string[]) => {
    const data = new FormData();
    data.set('url', url);
    for (const event of events) data.append('events', event);
    return data;
  };

  it('reads the address and the events, in one order', () => {
    expect(
      parseWebhookForm(form('https://a.example.com', 'batch.completed', 'task.completed'), []),
    ).toEqual({
      ok: true,
      value: { url: 'https://a.example.com/', events: ['task.completed', 'batch.completed'] },
    });
  });

  it('takes no event that is unknown or cannot be ticked', () => {
    expect(SUBSCRIBABLE_EVENTS).not.toContain('test');
    expect(parseWebhookForm(form('http://a.example.com', 'test', 'nope'), [])).toMatchObject({
      ok: false,
      errors: { url: expect.any(String), events: 'Choose at least one event.' },
    });
  });
});

describe('what is shown and signed', () => {
  it('signs the time and the body', () => {
    const at = new Date('2026-12-22T10:00:00.900Z');
    const mac = createHmac('sha256', 'whsec_x').update('1797933600.{"a":1}').digest('hex');
    expect(signWebhook('whsec_x', '{"a":1}', at)).toBe(`t=1797933600,v1=${mac}`);
    expect(newWebhookSecret()).toMatch(/^whsec_[\w-]{43}$/);
    expect(newWebhookSecret()).not.toBe(newWebhookSecret());
  });

  it('names the host of an address and nothing of its path', () => {
    expect(webhookHost('https://hooks.example.com:8443/key/123?token=1')).toBe(
      'hooks.example.com:8443',
    );
    expect(webhookHost('nonsense')).toBe('an address');
  });

  it('words events, failures and subjects, known or not', () => {
    expect(eventLabel('batch.completed')).toBe('A batch is done');
    expect(eventLabel('toString')).toBe('toString');
    expect(webhookErrorText('redirect')).toMatch(/redirect/);
    expect(webhookErrorText('constructor')).toBe('Failed.');
    expect(messageSubject({ task: { id: 'x', externalId: 'row-1' } })).toBe('task row-1');
    expect(messageSubject({ task: { id: 'x', externalId: null } })).toBe('task x');
    expect(messageSubject({ batch: { name: 'March' } })).toBe('“March”');
    expect(messageSubject(null)).toBe('');
  });

  it('links to the public address only when there is a proper one', () => {
    const before = process.env.PUBLIC_URL;
    try {
      process.env.PUBLIC_URL = 'https://labels.example.com/';
      expect(publicUrl()).toBe('https://labels.example.com');
      process.env.PUBLIC_URL = 'labels.example.com';
      expect(publicUrl()).toBe('');
      delete process.env.PUBLIC_URL;
      expect(publicUrl()).toBe('');
    } finally {
      if (before === undefined) delete process.env.PUBLIC_URL;
      else process.env.PUBLIC_URL = before;
    }
  });
});
