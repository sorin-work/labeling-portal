import type { BackupAttention } from './backups';
import { JOB_KINDS, type JobKindName } from './job-kinds';
import { LLM_ERRORS, type LlmErrorCode } from './llm-check';
import type { RecentRequests } from './metrics';

/**
 * What the page about the server says to an admin, and what to do about it.
 * An admin runs one organisation, and there may be others on the same server:
 * what is about the server as a whole (backups, whether jobs are done, how fast
 * pages are) is said without a number that tells how much others do, and
 * everything else is only about their own.
 */

export type StatusFacts = {
  now: Date;
  requests: RecentRequests;
  jobs: {
    /** when the job that waits longest was due, for every organisation together */
    oldestDue: Date | null;
    /** a process is working on some job right now */
    working: boolean;
    /** the app runs the jobs itself (`JOBS_IN_WEB`) */
    inWeb: boolean;
    /** of their own organisation, or of nobody in particular */
    failed: Array<{
      id: string;
      kind: JobKindName;
      at: Date;
      project: { id: string; name: string } | null;
    }>;
    more: boolean;
  };
  mail:
    | { on: false; reason: string | null }
    | {
        on: true;
        /** no mail went out from here on */
        since: Date | null;
        last: { at: Date; again: boolean; error: string } | null;
      };
  webhooks: Array<{
    id: string;
    host: string;
    off: boolean;
    since: Date;
    project: { id: string; name: string };
  }>;
  backups: {
    items: BackupAttention[];
    lastGood: { file: string | null; finishedAt: Date } | null;
  } | null;
  llm: {
    key: boolean;
    trouble: { at: Date; error: LlmServiceError; project: { id: string; name: string } } | null;
  };
  metrics: { on: boolean; reason: string | null };
};

export type StatusItem = {
  id:
    | 'jobs'
    | 'failed-jobs'
    | 'mail'
    | 'webhooks'
    | 'backups'
    | 'llm'
    | 'errors'
    | 'speed'
    | 'metrics';
  title: string;
  /** `look`: something has to be done; `off`: not set up, which may be on purpose */
  state: 'look' | 'fine' | 'off';
  says: string;
  /** each with the page it is about */
  list?: Array<{ key: string; text: string; to?: string }>;
  /** what to do about it */
  todo?: string;
  command?: string;
};

/** A job that is this late is not just waiting for its turn. */
export const JOBS_LATE_MS = 10 * 60_000;
/** One request in twenty that takes this long is felt by everybody. */
export const SLOW_MS = 2_000;
/** Failed jobs are listed for this long. */
export const FAILED_SHOWN_DAYS = 3;

/** What went wrong at the service of the language model, not with one task. */
export const LLM_SERVICE_ERRORS = [
  'not_authorised',
  'billing',
  'rate_limited',
  'unavailable',
  'timeout',
  'bad_request',
] as const satisfies readonly LlmErrorCode[];
export type LlmServiceError = (typeof LLM_SERVICE_ERRORS)[number];

export function isLlmServiceError(code: string | null): code is LlmServiceError {
  return (LLM_SERVICE_ERRORS as readonly (string | null)[]).includes(code);
}

const inSeconds = (ms: number) =>
  ms < 100 ? 'a tenth of a second' : `${(ms / 1000).toFixed(1)} seconds`;

/** Every subject with what there is to say, what needs doing first. */
export function serverStatus(
  facts: StatusFacts,
  /** writes a date and time for people */
  when: (date: Date) => string,
): StatusItem[] {
  const items = [
    jobs(facts, when),
    ...failedJobs(facts, when),
    mail(facts, when),
    ...webhooks(facts, when),
    backups(facts, when),
    llm(facts, when),
    ...requests(facts),
    metrics(facts),
  ];
  const order = { look: 0, fine: 1, off: 2 };
  return items.sort((a, b) => order[a.state] - order[b.state]);
}

type When = (date: Date) => string;

function jobs({ jobs, now }: StatusFacts, when: When): StatusItem {
  const item = { id: 'jobs' as const, title: 'Background jobs' };
  const { oldestDue, working, inWeb } = jobs;
  if (!oldestDue || now.getTime() - oldestDue.getTime() < JOBS_LATE_MS) {
    return { ...item, state: 'fine', says: 'They are done on time.' };
  }
  if (working) {
    return {
      ...item,
      state: 'look',
      says: `They are behind. The one that waits longest was due ${when(oldestDue)}.`,
      todo: 'A large import or run can cause this, and then it passes. If it lasts, run the worker service beside the app.',
      command: 'docker compose --profile worker up -d',
    };
  }
  const says = `Nothing has worked on them since ${when(oldestDue)}. Mails, webhooks, suggestions and dataset versions wait.`;
  return inWeb
    ? {
        ...item,
        state: 'look',
        says,
        todo: 'The app does them itself. Look in its log for lines with “the job loop”, then restart it.',
      }
    : {
        ...item,
        state: 'look',
        says,
        todo: 'JOBS_IN_WEB is false, so the worker service does them. Start it and look at its log.',
        command: 'docker compose --profile worker up -d',
      };
}

function failedJobs({ jobs }: StatusFacts, when: When): StatusItem[] {
  if (jobs.failed.length === 0) return [];
  return [
    {
      id: 'failed-jobs',
      title: 'Jobs that failed',
      state: 'look',
      says: `These were tried several times in the last ${FAILED_SHOWN_DAYS} days and will not be tried again.${jobs.more ? ' There are more than are listed.' : ''}`,
      list: jobs.failed.map(({ id, kind, at, project }) => ({
        key: id,
        text: `${JOB_KINDS[kind].label}${project ? ` in ${project.name}` : ''}, ${when(at)}, job ${id}`,
        ...(project ? { to: `/projects/${project.id}` } : {}),
      })),
      todo: 'Search the log for the id of the job: its line says where in the code it broke. Then start the work again from its page.',
    },
  ];
}

function mail({ mail }: StatusFacts, when: When): StatusItem {
  const item = { id: 'mail' as const, title: 'Mail' };
  if (!mail.on) {
    return mail.reason
      ? {
          ...item,
          state: 'look',
          says: 'Mail is off, although a mail server is set.',
          todo: mail.reason,
        }
      : {
          ...item,
          state: 'off',
          says: 'No mail server is set, so nobody gets invitations or notices by mail.',
          todo: 'To send mail, set SMTP_URL, MAIL_FROM and PUBLIC_URL.',
        };
  }
  if (mail.since) {
    return {
      ...item,
      state: 'look',
      says: `Mail has not gone out since ${when(mail.since)}. ${mail.last?.error ?? ''}`.trim(),
      todo: 'Look at SMTP_URL, and whether this server can reach the mail server. What waits is tried again for about three hours.',
    };
  }
  if (mail.last) {
    return {
      ...item,
      state: 'look',
      says: `A mail of ${when(mail.last.at)} did not go out${mail.last.again ? ' yet and is tried again' : ''}. ${mail.last.error}`,
      todo: 'Other mails do go out, so look at the address of the person first.',
      list: [{ key: 'people', text: 'People', to: '/people' }],
    };
  }
  return { ...item, state: 'fine', says: 'No mail of the last week is stuck.' };
}

function webhooks({ webhooks }: StatusFacts, when: When): StatusItem[] {
  if (webhooks.length === 0) return [];
  return [
    {
      id: 'webhooks',
      title: 'Webhooks',
      state: 'look',
      says: 'These addresses do not take what is sent to them.',
      list: webhooks.map(({ id, host, off, since, project }) => ({
        key: id,
        text: `${host} in ${project.name}, ${off ? `turned off ${when(since)} after a day of failures` : `failing since ${when(since)}`}`,
        to: `/projects/${project.id}/webhooks/${id}`,
      })),
      todo: 'Open one to see what its address answered. Once that is put right, turn it on again if it is off, and send again what was missed.',
    },
  ];
}

function backups({ backups }: StatusFacts, when: When): StatusItem {
  const item = { id: 'backups' as const, title: 'Backups' };
  if (!backups) {
    return {
      ...item,
      state: 'off',
      says: 'No backup has been recorded.',
      todo: 'Start the backup service. If you back up the database in another way, nothing is missing here.',
      command: 'docker compose --profile backup up -d',
    };
  }
  const { items, lastGood } = backups;
  const last = lastGood
    ? `Last good dump: ${lastGood.file ?? 'no file name'}, ${when(lastGood.finishedAt)}.`
    : '';
  if (items.length === 0) return { ...item, state: 'fine', says: last };
  // the words of the dashboard
  const said = items.map((problem) => {
    switch (problem.kind) {
      case 'backup-failed':
        return `The last dump failed, ${when(problem.at)}${problem.message ? `: ${problem.message.replace(/\.$/, '')}.` : '.'}`;
      case 'backup-late':
        return problem.hours === null
          ? 'No dump has worked yet.'
          : `No dump for ${problem.hours} hours.`;
    }
  });
  return {
    ...item,
    state: 'look',
    says: [...said, last].filter(Boolean).join(' '),
    todo: 'Check that the backup service runs, that the disk with the dumps has room, and what its log says.',
    command: 'docker compose logs --tail 50 backup',
  };
}

function llm({ llm }: StatusFacts, when: When): StatusItem {
  const item = { id: 'llm' as const, title: 'Language model' };
  if (!llm.key) {
    return {
      ...item,
      state: 'off',
      says: 'There is no key, so no project can use its checks and suggestions.',
      todo: 'To use them, set ANTHROPIC_API_KEY.',
    };
  }
  if (!llm.trouble) {
    return { ...item, state: 'fine', says: 'A key is set, and no call of the last day failed.' };
  }
  const { at, error, project } = llm.trouble;
  const todo = () => {
    switch (error) {
      case 'not_authorised':
        return 'Look at ANTHROPIC_API_KEY: it may have been revoked or be of another account.';
      case 'billing':
        return 'Look at the credit and the spending limit of the account the key belongs to.';
      case 'bad_request':
        return 'Choose another model in the settings of the project.';
      case 'rate_limited':
        return 'It usually passes. If it does not, lower the daily limits of the projects, or ask the service for more.';
      case 'unavailable':
      case 'timeout':
        return 'It usually passes. If it does not, check that this server can reach api.anthropic.com.';
    }
  };
  return {
    ...item,
    state: 'look',
    says: `The last call did not work, ${when(at)}. ${LLM_ERRORS[error]}`,
    list: [{ key: project.id, text: project.name, to: `/projects/${project.id}` }],
    todo: todo(),
  };
}

function requests({ requests }: StatusFacts): StatusItem[] {
  const speed = { id: 'speed' as const, title: 'Speed of the pages' };
  const errors = { id: 'errors' as const, title: 'Errors' };
  return [
    requests.broken
      ? {
          ...errors,
          state: 'look',
          says: 'Something broke while a page was made in the last hour.',
          todo: 'Look in the log of the app for lines with the level “error”. Each has the number that was on the error page, and the place in the code.',
        }
      : { ...errors, state: 'fine', says: 'No page broke in the last hour.' },
    !requests.enough
      ? {
          ...speed,
          state: 'fine',
          says: 'Too few pages were opened in the last hour to say how fast they are.',
        }
      : requests.slowMs < SLOW_MS
        ? {
            ...speed,
            state: 'fine',
            says: `Nineteen in twenty requests of the last hour took less than ${inSeconds(requests.slowMs)}.`,
          }
        : {
            ...speed,
            state: 'look',
            says: `One request in twenty took ${inSeconds(requests.slowMs)} or longer in the last hour.${
              requests.slowest
                ? ` The slowest is ${requests.slowest.route}, which usually takes ${inSeconds(requests.slowest.ms)}.`
                : ''
            }`,
            todo: 'Look at the processor and the disk of the database first. If it has room to spare, more connections may help: connection_limit in DATABASE_URL.',
          },
  ];
}

function metrics({ metrics }: StatusFacts): StatusItem {
  const item = { id: 'metrics' as const, title: 'Numbers for Prometheus' };
  if (metrics.on)
    return { ...item, state: 'fine', says: 'They are at /metrics, for whoever has the token.' };
  if (metrics.reason) {
    return {
      ...item,
      state: 'look',
      says: 'They are off, although a token is set.',
      todo: metrics.reason,
    };
  }
  return {
    ...item,
    state: 'off',
    says: 'They are off. This page looks at the server only while it is open; Prometheus can watch it all the time and tell you.',
    todo: 'Set METRICS_TOKEN. What each number means is in docs/monitoring.md.',
  };
}
