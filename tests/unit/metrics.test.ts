import { describe, expect, it } from 'vitest';

import {
  Counter,
  gauge,
  Histogram,
  methodLabel,
  metricsText,
  recentRequests,
  statusClass,
  type ServedRequest,
} from '~/domain/metrics';

describe('the text for Prometheus', () => {
  it('writes counters with what is known at 0', () => {
    const mails = new Counter('mails_total', 'Mails.', [{ result: 'sent' }, { result: 'failed' }]);
    mails.add({ result: 'sent' });
    mails.add({ result: 'sent' }, 2);
    expect(metricsText([mails.read()])).toBe(
      [
        '# HELP mails_total Mails.',
        '# TYPE mails_total counter',
        'mails_total{result="sent"} 3',
        'mails_total{result="failed"} 0',
        '',
      ].join('\n'),
    );
  });

  it('adds up the buckets of a histogram and ends with all of them', () => {
    const time = new Histogram('time_seconds', 'Time.', [0.1, 1]);
    // on a bound counts as under it
    for (const value of [0.05, 0.1, 0.5, 7]) time.observe({ route: '/' }, value);
    expect(metricsText([time.read()]).split('\n').slice(2, 7)).toEqual([
      'time_seconds_bucket{route="/",le="0.1"} 2',
      'time_seconds_bucket{route="/",le="1"} 3',
      'time_seconds_bucket{route="/",le="+Inf"} 4',
      'time_seconds_sum{route="/"} 7.65',
      'time_seconds_count{route="/"} 4',
    ]);
  });

  it('escapes labels and help, and leaves out what has nothing to say', () => {
    const text = metricsText([
      gauge('odd', 'one\\two\nthree', [{ labels: { a: 'x"y\\z\n' }, value: 1.5 }]),
      gauge('plain', 'Plain.', 2),
      new Counter('none_total', 'None.').read(),
    ]);
    expect(text).toBe(
      [
        '# HELP odd one\\\\two\\nthree',
        '# TYPE odd gauge',
        'odd{a="x\\"y\\\\z\\n"} 1.5',
        '# HELP plain Plain.',
        '# TYPE plain gauge',
        'plain 2',
        '',
      ].join('\n'),
    );
  });

  it('has a fixed set of methods and classes', () => {
    expect(['GET', 'POST', 'BREW', undefined].map(methodLabel)).toEqual([
      'GET',
      'POST',
      'other',
      'other',
    ]);
    expect([200, 302, 499, 503, 0, 999].map(statusClass)).toEqual([
      '2xx',
      '3xx',
      '4xx',
      '5xx',
      'other',
      'other',
    ]);
  });
});

describe('the requests of the last hour', () => {
  const now = Date.parse('2026-12-23T12:00:00Z');
  const served = (count: number, more: Partial<ServedRequest> = {}): ServedRequest[] =>
    Array.from({ length: count }, () => ({
      at: now - 60_000,
      route: '/projects',
      ms: 50,
      status: 200,
      ...more,
    }));

  it('says nothing about the speed from a few requests', () => {
    expect(recentRequests(served(19), now)).toEqual({ enough: false, broken: false });
    expect(recentRequests([], now)).toEqual({ enough: false, broken: false });
  });

  it('names the time of the slowest twentieth and the slowest route', () => {
    const all = [
      ...served(90),
      ...served(10, { route: '/projects/:projectId/quality', ms: 4000 }),
      // once is no habit
      ...served(1, { route: '/audit', ms: 9000 }),
    ];
    expect(recentRequests(all, now)).toEqual({
      enough: true,
      broken: false,
      slowMs: 4000,
      slowest: { route: '/projects/:projectId/quality', ms: 4000 },
    });
  });

  it('leaves out what is older and whoever did not wait', () => {
    const old = served(50, { at: now - 2 * 3600_000, ms: 9000, status: 500 });
    const left = served(50, { ms: 9000, status: 499 });
    expect(recentRequests([...old, ...left, ...served(20)], now)).toMatchObject({
      broken: false,
      slowMs: 50,
    });
    expect(recentRequests(served(1, { status: 500 }), now).broken).toBe(true);
  });
});
