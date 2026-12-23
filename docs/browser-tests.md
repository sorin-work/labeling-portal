# Browser tests

The tests in `tests/browser/` run in Chromium against the production build.
They cover what the other tests cannot: layout, pointer drags, focus after a
page change, what the browser does with the page before and after React takes
it over, and that the parts work together from the import to the export.

## Running them

```bash
npx playwright install --only-shell chromium   # once, and after an upgrade
npm run test:browser                           # builds first, then runs all of them
```

Anything after `--` goes to Playwright:

```bash
npm run test:browser -- --project=path boxes      # one file
npm run test:browser -- --project=pages --no-deps # only the pages
npm run test:browser -- --project=path --headed   # watch it (needs the full Chromium)
```

After a failure `npx playwright show-report` opens the report. It has a trace
of each failed test: every step with the page as it was, the console and the
requests. A page that failed in the crawl has a picture instead.

These come from the shell, `.env` is not read for them:

| Variable           | Default                                                      | Purpose                                             |
| ------------------ | ------------------------------------------------------------ | --------------------------------------------------- |
| `E2E_DATABASE_URL` | `postgresql://labeling:labeling@localhost:5432/labeling_e2e` | Their database. It is made when it is not there yet |
| `E2E_PORT`         | `4424`                                                       | Where the server under test listens                 |

## Their database

Every run empties the database, brings the schema up to date and puts in the
demo data, before the server starts (`tests/browser/prepare.ts`). It does that
only to a database that is theirs, and stops with a message otherwise:

- The name has to end in `_e2e`.
- A database with tables in it has to carry the mark of an earlier run (a
  comment on the database). One you made and filled yourself has none.

A server that already listens on the port is never used, since it may be on
some other database.

## What there is

- **`pages.spec.ts`** opens every kind of page that each role gets to by
  following links from the dashboard, at 390 and at 1440 px. A kind of page is
  a route module of `app/routes.ts`. Two addresses of each are opened, and one
  more for each parameter in a link. A page fails on an error in the
  console, a status of 400 or more for anything it loads, or scrolling
  sideways. The test also fails for a page that nobody got to: give the demo
  data something that leads there, or name the page in `NOT_BY_LINK` and open
  it in another test.
- **`main-path.spec.ts`** takes one task of each labeling kind all the way: set
  up, import, label, send back, revise, approve, export, and read the file.
- **`first-start.spec.ts`** sets up the first organisation with the code from the
  log. It starts a server of its own on a free port, with an empty database
  next to the other one (`labeling_empty_e2e`), and `TRUST_PROXY` on.
- **`boxes.spec.ts`**, **`builder.spec.ts`**, **`stages.spec.ts`**,
  **`comments.spec.ts`**, **`sign-in.spec.ts`**, **`mail.spec.ts`**,
  **`versions.spec.ts`**, **`model-runs.spec.ts`**, **`error-page.spec.ts`**, **`search.spec.ts`** and
  **`set-up-first.spec.ts`**: boxes with the pointer and with keys, forms by
  dragging and with keys, two review stages, a question about a task, signing
  in, an invitation and a forgotten password by mail, comparing two versions, the
  answers of a model next to the labels,
  the number on an error page, getting around with Ctrl+K and on a phone, and
  pages that need something set up.

- **`dark.spec.ts`** opens the main pages of each role in dark and runs axe on
  them, on the colours the browser worked out. It also chooses a theme and
  looks at what the server sends without scripts, and on paper.
- **`demo.spec.ts`** starts a second server with `PUBLIC_DEMO=true`, at
  `E2E_PORT` plus 1000 and with a database beside the other one
  (`labeling_demo_e2e`), and goes through a demo as two strangers.

The pages are looked at first, on the demo data as it was put in. The other
tests run after them, also when a page failed.

## Writing one

- **Wait for something visible, never for a time.** `expect(...)` tries again
  until it is true. There is no `waitForTimeout` in this folder.
- **Wait for the page to be ready.** The server sends a finished page, and a
  click before React has taken it over is lost. `open(page, address)` waits for
  `data-ready` on `<html>`, which the root sets. After a click inside the app,
  wait for something on the next page.
- **Bring your own project.** `startProject`, `createProject` and `launch` make
  one through the pages. Tests run at the same time and share the demo
  people; in a queue of their own they never meet.
- **`as(role)`** gives a page of somebody signed in. Errors in the console and
  failed requests of these pages fail the test at its end, whatever it looked
  at.
- **`expectNoSidewaysScrolling(page)`** checks both widths and names what
  sticks out.
- The browser has a time zone and a language far from the server's, so that a
  date or number written in the browser's own way shows up as an error.
- **No second try.** `retries` is 0. A test that fails now and then is fixed
  or taken out. Run a new one many times first:
  `npm run test:browser -- --project=path --repeat-each=20 boxes`.

A new labeling kind does not compile until it is in `tests/browser/kinds.ts`,
and a new role not until it has a person in `tests/browser/fixtures.ts`.
