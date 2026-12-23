# A public demo

With `PUBLIC_DEMO=true` an installation is a demo that anyone on the internet
can try. "Try it" gives a visitor an organisation of their own with the demo
data and signs them in as its project manager, without an account. A bar on top
changes to annotator, reviewer and client. After 24 hours, or when the visitor
ends it, the organisation is deleted with everything in it.

It is a separate installation. Do not switch it on where people work.

## Setting it up

```bash
PUBLIC_DEMO=true TRUST_PROXY=true COOKIE_SECURE=true docker compose up -d --build
```

- **An empty database of its own.** The server and the worker stop at the start
  when the database holds an organisation that the demo did not make, and say so
  in the log. `SEED_DEMO` is ignored: the first organisations are made right
  after the start, which takes some seconds each.
- **HTTPS and `TRUST_PROXY=true`** behind a proxy. Without it every visitor has
  the proxy's address, and the limit per address stops all of them together.
- **A limit on requests in the proxy.** The app counts what visitors post, not
  what they read.
- Leave everything else out: a mail server, `ANTHROPIC_API_KEY`, `FILES_DIR`,
  `S3_...`. They would not be used, and what is not there cannot leak.
- **No backups.** There is nothing to keep, and a dump would keep what visitors
  typed for longer than the page promises.
- With the `worker` service, set `PUBLIC_DEMO` there too. The compose file does.

For the "Try it" button on the [product site](site.md), build the site with
`VITE_DEMO_URL` set to the address of the demo.

To end the demo, stop the installation and drop the database. Taking the
variable away from a running one closes every demo at once, and the daily job
deletes them.

## What is off

The list is `DEMO_OFF` in `app/domain/public-demo.ts`. Pages show a sentence in
place of the form, and the server refuses the rest.

| Off                                       | Because                                                  |
| ----------------------------------------- | -------------------------------------------------------- |
| Webhooks                                  | They would send requests to any address a stranger types |
| Mail                                      | The same, to any mailbox                                 |
| API tokens and the API                    | A way in that outlives the browser                       |
| The language model                        | Every call costs money                                   |
| Pictures from other sites                 | The demo would load whatever somebody links to           |
| Files of their own, exports on a schedule | Nobody looks at what is stored                           |
| Large imports                             | At most 200 rows and 256 KB, and 3,000 tasks in all      |
| People                                    | Adding, removing and changing roles                      |
| Passwords, two-step                       | Nobody has a password; a second step would only lock out |
| Signing out everywhere                    | There is no way back in                                  |

The visitor is never the admin, so what only admins open (people, the audit
trail, closing the pay) is out of reach as well.

## Limits

| What                                          | Limit       |
| --------------------------------------------- | ----------- |
| Demos at the same time                        | 100         |
| Kept ready                                    | 3           |
| Starts per client address and hour            | 5           |
| Forms posted per demo and minute / altogether | 120 / 2,000 |
| Size of a form, imports aside                 | 128 KB      |

An IPv6 connection has a whole /64 of addresses, which counts as one. The
numbers are constants in `app/domain/public-demo.ts`. One organisation takes
about 7 MB in the database.

## Who can see what is typed

Only the browser that started the demo, by its session cookie. An address from
it leads anybody else to the page that starts one of their own. Pages carry
`X-Robots-Tag: noindex` and a content security policy that loads nothing from
other sites and lets no other site frame them.

You can read it in the database, and the access log has the addresses of
pages, with what was searched for in them.

How it works inside is in [architecture](architecture.md#the-public-demo).
