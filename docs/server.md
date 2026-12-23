# A server of your own

How to run the portal for a team: on a server with a name, behind a proxy that
has a certificate, without the demo data. For a look at the demo on your own
machine, the [README](../README.md#quick-start-with-docker) is shorter.

You need a Linux server with Docker (Compose 2.24 or newer) and a name that
points at it, `labels.example.com` below. Ports 80 and 443 have to be reachable
from the internet: that is how the certificate is issued.

## Starting it

```bash
git clone https://github.com/sorin-work/labeling-portal.git
cd labeling-portal
```

Write a file `.env` there:

```bash
COMPOSE_FILE=docker-compose.yml:docker-compose.server.yml
PORTAL_HOST=labels.example.com
# the version to run; without this line the newest
PORTAL_VERSION=1.1.0
# encrypts two-step and webhook secrets: the output of `openssl rand -hex 32`
TOTP_KEY=
# a dump of the database every day
COMPOSE_PROFILES=backup
```

Then:

```bash
docker compose up -d
docker compose logs app        # look for the line with [setup]
```

Open the address in that line. The page asks for the code next to it, the name of
your organisation, and the name, email and password of its first admin. After
that the page is gone and the code is worth nothing.

What `docker-compose.server.yml` changes: no demo data, a proxy
([Caddy](https://caddyserver.com)) that gets and renews the certificate, the app
reachable through that proxy only, cookies that are sent over https only, and
the published image instead of a build. When the image cannot be fetched, Compose
builds it from the folder.

## What to keep

- **`.env`**. Without `TOTP_KEY` nobody with two-step sign-in gets in until an
  admin resets them, and webhooks need new secrets.
- **The dumps** in `./backups`. They are on the same disk as the database, so
  copy them to another machine. What is in them and how to restore one is in the
  [README](../README.md#backup-and-restore).
- The session secret is made at the first start and kept in the `app-data`
  volume. When it is lost, everybody signs in again and nothing else happens.

Set up [mail](../README.md#mail) early. With it, people get an invitation and
can set a new password themselves. Without it only an admin can set somebody's
password, and nobody can set that of the only admin, so add a second one.

## A new version

Read its part of the [changelog](../CHANGELOG.md), then make a dump, take the
files of the version and start it. The database is brought up to date at the start.

```bash
docker compose run --rm backup once
git fetch --tags && git checkout v1.2.0
# set PORTAL_VERSION=1.2.0 in .env
docker compose pull app
docker compose up -d
```

To go back, restore that dump and start the old version again. An old version
does not run on a newer database.

## With a proxy you have already

Leave `COMPOSE_FILE` and `PORTAL_HOST` out of `.env`, and set instead:

```bash
SEED_DEMO=false
COOKIE_SECURE=true
TRUST_PROXY=true
PUBLIC_URL=https://labels.example.com
```

The app then listens on `127.0.0.1:4421` (`WEB_PORT` changes the port), and
`docker compose up -d --build` builds the image. For nginx on the same machine:

```nginx
server {
    listen 443 ssl;
    server_name labels.example.com;
    ssl_certificate     /etc/letsencrypt/live/labels.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/labels.example.com/privkey.pem;

    # the pictures of one import, when they are kept in a folder
    client_max_body_size 500m;

    location / {
        proxy_pass http://127.0.0.1:4421;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        # unpacking a zip of pictures can take minutes
        proxy_read_timeout 300s;
    }

    # the links in mails hold a token that sets a password
    location /set-password {
        access_log off;
        proxy_pass http://127.0.0.1:4421;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    }
}
```

What the app needs from any proxy, with `TRUST_PROXY=true`:

- `Host`: the name people typed. Without it every form is refused.
- `X-Forwarded-Proto`: `https`. Without it drafts are not saved and uploads fail,
  because they seem to come from another site.
- `X-Forwarded-For`: the last entry has to be the client. The sign-in limits
  count by it. There may be only one proxy in between, and nobody may reach the
  app around it: whoever can writes these headers themselves.

## Without Docker

`npm ci`, `npm run build`, `npm run db:deploy`, then `npm start` with
`NODE_ENV=production`, `DATABASE_URL`, `SESSION_SECRET` (16 or more random
characters) and the four settings above except `SEED_DEMO`, which only the image
reads. Several processes can share one database when they have the same
`SESSION_SECRET`; each writes the same code to its log.
