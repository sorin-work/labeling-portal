# The product site

`site/` holds the page that introduces Labeling Portal. It is built to plain
files, so it needs no server, no database and no account, and it stays up when
the app is down.

## Why it is apart from the app

- Every installation of the app belongs to somebody else. Their annotators
  should see a sign-in page and not an advertisement.
- The page can be published, changed and visited a lot without touching an
  installation.
- It lives in the same repository because the demo on it uses the app's own
  labeling interfaces. A change that breaks one breaks its tests and its build
  in CI, so the page cannot show something the app no longer has.
- It is made with what the app is made with (React Router, Tailwind) and adds
  no dependency.

## Working on it

```bash
npm run site:dev      # http://localhost:4422
npm run site:build    # writes site/build/client
```

| File                       | What is in it                                          |
| -------------------------- | ------------------------------------------------------ |
| `site/app/routes/home.tsx` | All texts, the features and the questions              |
| `site/app/demo-tasks.ts`   | The made-up tasks people can try                       |
| `site/app/links.ts`        | The addresses of the repository, the site and the demo |
| `site/public/shots/`       | Pictures of the app with the demo data                 |

When a feature ships, look at "What can it not do yet?" and at the numbers in
the texts (kinds of task, templates, roles). Say only what the app does today.

## Publishing

Any host for static files works: build with `npm run site:build` and serve
`site/build/client`. `404.html` in there is the page for wrong addresses.

[Cloudflare Pages](https://developers.cloudflare.com/pages/) is the one I would
take. It is free for this size, builds on every push and takes a domain of
your own.

| Setting                | Value                              |
| ---------------------- | ---------------------------------- |
| Build command          | `npm run site:build`               |
| Build output directory | `site/build/client`                |
| `NODE_VERSION`         | `22`                               |
| `VITE_SITE_URL`        | the final address, with `https://` |
| `VITE_DEMO_URL`        | a public demo, if you run one      |

`VITE_SITE_URL` is for the picture and the title that show when somebody shares
the link. Without it the page works and those are left out.

`VITE_DEMO_URL` is the address of an installation that runs as a
[public demo](public-demo.md). With it the page gets a "Try it" button that
leads there; without it nothing mentions one.

GitHub Pages is fine while the project is free and open source. Its terms do
not allow a site whose main purpose is selling software as a service, so it is
not the place for a paid, hosted version. The page expects to be at the root
of a domain, and a project page under `github.io/labeling-portal/` is not.

The page has no analytics and sets no cookies.
