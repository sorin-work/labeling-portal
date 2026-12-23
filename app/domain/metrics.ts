/**
 * Numbers in the text format of Prometheus (version 0.0.4). Three kinds of
 * number and one function that writes them: small enough to keep here, and it
 * leaves out what a library would add by itself. What is counted is in
 * lib/metrics.server.ts and models/metrics.server.ts.
 *
 * Every label has a value out of a list in the code (a route pattern, a kind of
 * job), never one that came with a request.
 */

export type Labels = Readonly<Record<string, string>>;

export type Sample = {
  labels: Labels;
  value: number;
  /** `_bucket`, `_sum` and `_count` of a histogram */
  suffix?: string;
};

export type Metric = {
  name: string;
  help: string;
  type: 'counter' | 'gauge' | 'histogram';
  samples: Sample[];
};

const keyOf = (labels: Labels) => JSON.stringify(Object.entries(labels));

/** A number that only goes up while the process runs. */
export class Counter {
  private readonly rows = new Map<string, { labels: Labels; value: number }>();

  /**
   * `known` are the label values that can be told beforehand. They start at 0:
   * a series that first shows up with 1 has not gone up as Prometheus sees it,
   * and the first failure would be missed.
   */
  constructor(
    readonly name: string,
    readonly help: string,
    known: readonly Labels[] = [],
  ) {
    for (const labels of known) this.add(labels, 0);
  }

  add(labels: Labels = {}, by = 1): void {
    const key = keyOf(labels);
    const row = this.rows.get(key);
    if (row) row.value += by;
    else this.rows.set(key, { labels, value: by });
  }

  read(): Metric {
    const { name, help } = this;
    return { name, help, type: 'counter', samples: [...this.rows.values()] };
  }
}

/** How often something took how long: a count per upper bound. */
export class Histogram {
  private readonly rows = new Map<string, { labels: Labels; counts: number[]; sum: number }>();

  constructor(
    readonly name: string,
    readonly help: string,
    /** upper bounds, smallest first; the one without an end is added */
    readonly bounds: readonly number[],
  ) {}

  observe(labels: Labels, value: number): void {
    const key = keyOf(labels);
    let row = this.rows.get(key);
    if (!row) {
      row = { labels, counts: new Array<number>(this.bounds.length + 1).fill(0), sum: 0 };
      this.rows.set(key, row);
    }
    const at = this.bounds.findIndex((bound) => value <= bound);
    row.counts[at === -1 ? this.bounds.length : at] += 1;
    row.sum += value;
  }

  read(): Metric {
    const samples = [...this.rows.values()].flatMap(({ labels, counts, sum }): Sample[] => {
      let total = 0;
      const buckets = counts.map((count, i) => {
        total += count;
        const le = i < this.bounds.length ? String(this.bounds[i]) : '+Inf';
        return { suffix: '_bucket', labels: { ...labels, le }, value: total };
      });
      return [
        ...buckets,
        { suffix: '_sum', labels, value: sum },
        { suffix: '_count', labels, value: total },
      ];
    });
    const { name, help } = this;
    return { name, help, type: 'histogram', samples };
  }
}

/** A number as it is now. */
export function gauge(
  name: string,
  help: string,
  samples: number | Array<{ labels: Labels; value: number }>,
): Metric {
  return {
    name,
    help,
    type: 'gauge',
    samples: typeof samples === 'number' ? [{ labels: {}, value: samples }] : samples,
  };
}

const escapeHelp = (text: string) => text.replace(/\\/g, '\\\\').replace(/\n/g, '\\n');
const escapeLabel = (text: string) => escapeHelp(text).replace(/"/g, '\\"');

export const METRICS_TYPE = 'text/plain; version=0.0.4; charset=utf-8';

/** The numbers as Prometheus reads them. One that has nothing to say is left out. */
export function metricsText(metrics: readonly Metric[]): string {
  return metrics
    .filter((metric) => metric.samples.length > 0)
    .flatMap(({ name, help, type, samples }) => [
      `# HELP ${name} ${escapeHelp(help)}`,
      `# TYPE ${name} ${type}`,
      ...samples.map(({ labels, value, suffix = '' }) => {
        const pairs = Object.entries(labels).map(([key, text]) => `${key}="${escapeLabel(text)}"`);
        return `${name}${suffix}${pairs.length > 0 ? `{${pairs.join(',')}}` : ''} ${value}`;
      }),
    ])
    .map((line) => `${line}\n`)
    .join('');
}

// Requests ----------------------------------------------------------------------

const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];

/** The method of a request as a label: whoever sends one can make up any word. */
export function methodLabel(method: string | undefined): string {
  return method !== undefined && METHODS.includes(method) ? method : 'other';
}

/** `200` as `2xx`. */
export function statusClass(status: number): string {
  return status >= 100 && status < 600 ? `${Math.floor(status / 100)}xx` : 'other';
}

/** The status of a request whose client left before there was an answer. */
export const CLIENT_LEFT = 499;

export type ServedRequest = { at: number; route: string; ms: number; status: number };

export type RecentRequests =
  | { enough: false; broken: boolean }
  | {
      enough: true;
      /** a request of the last hour ended in an error of the server */
      broken: boolean;
      /** one request in twenty took this long or longer */
      slowMs: number;
      /** the route whose requests usually take longest, by its pattern */
      slowest: { route: string; ms: number } | null;
    };

const HOUR = 3600_000;
/** Fewer requests than this say nothing about how fast the pages are. */
const ENOUGH = 20;
const ENOUGH_OF_ONE = 3;

const middle = (sorted: number[], share: number) =>
  sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))];

/** What the requests of the last hour say about the server, without how many there were. */
export function recentRequests(all: readonly ServedRequest[], now: number): RecentRequests {
  const recent = all.filter((r) => r.at > now - HOUR && r.status !== CLIENT_LEFT);
  const broken = recent.some((r) => r.status >= 500);
  if (recent.length < ENOUGH) return { enough: false, broken };
  const up = (a: number, b: number) => a - b;
  const byRoute = new Map<string, number[]>();
  for (const { route, ms } of recent) byRoute.set(route, [...(byRoute.get(route) ?? []), ms]);
  const usual = [...byRoute]
    .filter(([, times]) => times.length >= ENOUGH_OF_ONE)
    .map(([route, times]) => ({ route, ms: middle(times.sort(up), 0.5) }))
    .sort((a, b) => b.ms - a.ms);
  return {
    enough: true,
    broken,
    slowMs: middle(recent.map((r) => r.ms).sort(up), 0.95),
    slowest: usual[0] ?? null,
  };
}
