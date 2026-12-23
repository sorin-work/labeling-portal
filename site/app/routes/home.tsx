import type { ReactNode } from 'react';
import type { MetaFunction } from 'react-router';

import { useKeyNeighbour } from '~/components/labeling/use-hotkeys';

import { Demo } from '../demo';
import { DEMO_URL, doc, REPO, SITE_URL } from '../links';

const TITLE = 'Labeling Portal: run your own data labeling team';
const DESCRIPTION =
  'Import tasks, label them, review the work, measure quality, pay people and export. Open source, on your own server.';

export const meta: MetaFunction = () => [
  { title: TITLE },
  { name: 'description', content: DESCRIPTION },
  { property: 'og:type', content: 'website' },
  { property: 'og:title', content: TITLE },
  { property: 'og:description', content: DESCRIPTION },
  ...(SITE_URL
    ? [
        { property: 'og:url', content: `${SITE_URL}/` },
        { property: 'og:image', content: `${SITE_URL}/share.png` },
        { name: 'twitter:card', content: 'summary_large_image' },
        { tagName: 'link', rel: 'canonical', href: `${SITE_URL}/` },
      ]
    : []),
];

const STEPS = [
  ['Import', 'CSV, JSON Lines or the API. A file goes in completely or not at all.'],
  ['Label', 'People take the next task from a queue, with a key for every action.'],
  ['Review', 'Everything or a sample, in up to three stages.'],
  ['Settle', 'Where answers differ, more people are asked, then someone decides.'],
  ['Pay', 'By the task or by the hour, with bonuses. A closed period is never paid twice.'],
  [
    'Export',
    'JSON Lines, CSV, COCO, YOLO, Pascal VOC or CoNLL, on a schedule or as a version that never changes.',
  ],
];

const FEATURES = [
  {
    title: 'Build the task page without code',
    shot: 'builder',
    size: [1800, 1200],
    alt: 'The task builder: parts of the page on the left, the properties of a question in the middle, a preview on the right',
    text: 'Put texts, pictures and questions on a page and try it on a real task before anyone else sees it.',
    points: [
      'Seven kinds of task, from labels and entities to boxes, chats and your own forms',
      'Up to 2,000 labels in a tree, and questions about each box or entity',
      'Ten templates to start from, and your own to reuse',
      'Rules that stop or warn before a bad answer is handed in',
    ],
  },
  {
    title: 'Reviewers see what matters',
    shot: 'review',
    size: [1740, 1008],
    alt: 'The review page: an answer, what changed since it was sent back, and the comments beside it',
    text: 'The answer, what changed since last time, the time it took and the comments are on one page.',
    points: [
      'Approve, send back or fix, with a category for what was wrong',
      'Annotators can dispute a decision, and someone else settles it',
      'New people and people with low scores are always reviewed',
    ],
  },
  {
    title: 'Know how good the labels are',
    shot: 'quality',
    size: [1740, 881],
    alt: 'The quality page: agreement, submissions per day and a table with a row per annotator',
    text: 'Hidden test tasks, agreement between people and audits of finished work, each with its number.',
    points: [
      'Gold tasks are scored by themselves, and a test can come before the first task',
      'Agreement as Cohen’s and Fleiss’ kappa',
      'Audits give an error rate with its likely range',
      'How often a model is right, label by label, with the tasks behind each number',
      'Signs of careless work, for a manager to look into',
    ],
  },
  {
    title: 'Know when it is done and what it costs',
    shot: 'progress',
    size: [1740, 851],
    alt: 'The progress page: a range of dates for the end, and the cost so far against the budget',
    text: 'The end date is a range from the pace of the last two weeks, and the cost is what the pay report says.',
    points: [
      'A note to the managers when a due date or budget is at risk',
      'Batches for certain teams, languages or people',
      'Automations such as “When a batch is done, tell the managers”',
      'Pages for your client, who accepts a batch or sends it back',
    ],
  },
];

const PRIVACY = [
  [
    'It runs on your server',
    'One container and a PostgreSQL database, with a service that makes daily backups.',
  ],
  [
    'Nothing leaves unless you switch it on',
    'Claude can check work and suggest answers. That is off until you add a key and a manager turns it on for a project.',
  ],
  [
    'Everyone sees only their part',
    'Five roles, two-step sign-in, and a record of every change managers and reviewers make.',
  ],
  ['Names stay out of exports', 'Files hold pseudonyms in place of annotators’ addresses.'],
];

const QUESTIONS: Array<[string, ReactNode]> = [
  ['What does it cost?', 'Nothing. It is open source under the MIT licence, for companies too.'],
  [
    'Is there a hosted version?',
    'No. You run it yourself, on any machine that has Docker, or Node 22 and PostgreSQL.',
  ],
  [
    'Do you supply the annotators?',
    'No. It is the tool for a team you already have, or one you put together.',
  ],
  [
    'What can it not do yet?',
    <>
      Video, audio, PDFs and polygons, and single sign-on. All of it is on the{' '}
      <A href={doc('ROADMAP.md')}>roadmap</A>.
    </>,
  ],
  [
    'Can it talk to my other systems?',
    <>
      Yes. A <A href={doc('docs/api.md')}>JSON API</A> sets up projects, imports and exports, a{' '}
      <A href={doc('docs/python.md')}>Python client</A> does so from a script, and signed webhooks
      tell about finished tasks and batches.
    </>,
  ],
  [
    'We have labels in another tool. Do we start from zero?',
    <>
      No. Labels from Label Studio, COCO, YOLO, CoNLL and Hugging Face{' '}
      <A href={doc('docs/moving-over.md')}>come over</A> as finished tasks.
    </>,
  ],
  [
    'Where do the pictures go?',
    'They can stay on a web address of yours, or you import them in a zip and the app keeps them in a folder or an S3-compatible bucket.',
  ],
  [
    'Can people work without a mouse?',
    'Yes. Every labeling action has a key, and changes are read out by screen readers.',
  ],
];

function A({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} className="font-medium text-indigo-700 underline underline-offset-4">
      {children}
    </a>
  );
}

function H2({ children, className = '' }: { children: ReactNode; className?: string }) {
  return (
    <h2
      className={`font-display text-3xl leading-tight font-bold text-balance sm:text-4xl ${className}`}
    >
      {children}
    </h2>
  );
}

const FIRST =
  'flex min-h-12 items-center rounded-lg bg-marker px-5 font-semibold text-slate-900 hover:bg-yellow-200';
const SECOND =
  'flex min-h-12 items-center rounded-lg px-5 font-semibold ring-1 ring-indigo-300 hover:bg-white/10';

export default function Home() {
  // the demo only gets the keys while someone is using it
  const neighbour = useKeyNeighbour();

  return (
    <>
      <div className="on-dark bg-night text-white" {...neighbour}>
        <header className="band flex flex-wrap items-center gap-x-6 gap-y-1 py-4">
          <a href="/" className="mr-auto flex min-h-11 items-center gap-3 font-display font-bold">
            <img src="/favicon.svg" alt="" width={28} height={28} />
            Labeling Portal
          </a>
          <nav aria-label="Page" className="flex flex-wrap gap-x-5 text-sm">
            {[
              ['#features', 'Features'],
              ['#run', 'Run it'],
              ['#questions', 'Questions'],
              [REPO, 'GitHub'],
            ].map(([href, name]) => (
              <a key={href} href={href} className="flex min-h-11 items-center hover:underline">
                {name}
              </a>
            ))}
          </nav>
        </header>
        <div className="band grid gap-x-12 gap-y-6 pt-8 pb-10 sm:pt-12 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)] lg:items-end">
          <h1 className="font-display text-4xl leading-[1.05] font-extrabold text-balance sm:text-6xl">
            Run your own data labeling team
          </h1>
          <div className="space-y-5">
            <p className="text-lg text-indigo-100">
              Labeling Portal covers the whole job: import tasks, label, review, measure quality,
              pay people and export. It is open source and runs on your own server.
            </p>
            <p className="flex flex-wrap gap-3">
              {DEMO_URL && (
                <a href={`${DEMO_URL}/try`} className={FIRST}>
                  Try it
                </a>
              )}
              <a href="#run" className={DEMO_URL ? SECOND : FIRST}>
                Run it yourself
              </a>
              <a href={REPO} className={SECOND}>
                See the code
              </a>
            </p>
          </div>
        </div>
      </div>

      <main>
        <div className="band bg-[linear-gradient(var(--color-night)_10rem,#fff_10rem)]">
          <Demo />
        </div>

        <div {...neighbour}>
          <section className="band pt-16 pb-14 sm:pt-20">
            <H2>From a file to finished labels</H2>
            <ol className="mt-8 grid gap-x-8 gap-y-6 sm:grid-cols-2 lg:grid-cols-6 lg:gap-x-5">
              {STEPS.map(([name, text]) => (
                <li key={name} className="border-t-8 border-marker pt-3">
                  <h3 className="font-display text-xl font-bold">{name}</h3>
                  <p className="mt-1 text-slate-600">{text}</p>
                </li>
              ))}
            </ol>
          </section>

          <div id="features" className="bg-indigo-50">
            {FEATURES.map((feature, n) => (
              <section
                key={feature.shot}
                className="band grid items-center gap-x-12 gap-y-6 py-12 sm:py-16 lg:grid-cols-12"
              >
                <div className={`lg:col-span-5 ${n % 2 ? 'lg:order-2' : ''}`}>
                  <H2>{feature.title}</H2>
                  <p className="mt-4 text-lg text-slate-700">{feature.text}</p>
                  <ul className="mt-5 list-disc space-y-2 pl-5 text-slate-700 marker:text-indigo-600">
                    {feature.points.map((point) => (
                      <li key={point}>{point}</li>
                    ))}
                  </ul>
                </div>
                <a
                  href={`/shots/${feature.shot}.webp`}
                  className="overflow-hidden rounded-xl bg-white shadow-lg ring-1 ring-indigo-200 lg:col-span-7"
                >
                  <img
                    src={`/shots/${feature.shot}.webp`}
                    alt={feature.alt}
                    width={feature.size[0]}
                    height={feature.size[1]}
                    loading="lazy"
                    className="h-auto w-full"
                  />
                </a>
              </section>
            ))}
          </div>

          <section className="on-dark band bg-night py-14 text-white sm:py-20">
            <H2>Your data stays with you</H2>
            <ul className="mt-8 grid gap-x-12 gap-y-8 sm:grid-cols-2">
              {PRIVACY.map(([title, text]) => (
                <li key={title}>
                  <h3 className="font-display text-xl font-bold text-marker">{title}</h3>
                  <p className="mt-1 text-indigo-100">{text}</p>
                </li>
              ))}
            </ul>
          </section>

          <section
            id="run"
            className="band grid gap-x-12 gap-y-6 bg-marker py-14 sm:py-20 lg:grid-cols-2"
          >
            <div>
              <H2>Try it on your computer</H2>
              <p className="mt-4 text-lg">
                You need Docker. It starts with a demo team, projects of every kind and a few weeks
                of work, so there is something to look at in every corner.
              </p>
              <p className="mt-4">
                Then open <code className="font-semibold">localhost:4421</code> and sign in with one
                of the accounts listed in the{' '}
                <a
                  href={doc('README.md#quick-start-with-docker')}
                  className="font-medium underline underline-offset-4"
                >
                  readme
                </a>
                .
              </p>
            </div>
            <pre
              tabIndex={0}
              aria-label="Commands"
              className="self-center overflow-x-auto rounded-xl bg-night p-5 text-sm leading-7 text-white"
            >
              {`git clone ${REPO}.git\ncd labeling-portal\ndocker compose up --build`}
            </pre>
          </section>

          <section id="questions" className="band py-14 sm:py-20">
            <H2>Questions</H2>
            <dl className="mt-8 grid gap-x-12 gap-y-8 sm:grid-cols-2 lg:grid-cols-3">
              {QUESTIONS.map(([question, answer]) => (
                <div key={question}>
                  <dt className="font-display text-xl font-bold">{question}</dt>
                  <dd className="mt-1 text-slate-700">{answer}</dd>
                </div>
              ))}
            </dl>
          </section>
        </div>
      </main>

      <footer
        className="on-dark band flex flex-wrap items-center gap-x-6 bg-night py-8 text-sm text-indigo-100"
        {...neighbour}
      >
        <p className="mr-auto py-3">Labeling Portal, MIT licence</p>
        {[
          [doc('README.md'), 'Documentation'],
          [doc('ROADMAP.md'), 'Roadmap'],
          [doc('CHANGELOG.md'), 'What is new'],
          [`${REPO}/issues`, 'Ask or report'],
        ].map(([href, name]) => (
          <a key={href} href={href} className="flex min-h-11 items-center hover:underline">
            {name}
          </a>
        ))}
      </footer>
    </>
  );
}
