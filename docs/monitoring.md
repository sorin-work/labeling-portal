# Watching the server

For whoever runs the portal. There are four places to look:

- **How the server is doing**, a page for admins (`/server`, linked from
  "Needs attention" on the dashboard): what is wrong in words, and what to do
  about it. It looks at the moment it is opened.
- **`/metrics`**: numbers for [Prometheus](https://prometheus.io), which reads
  them all the time and can send an alert. Off until you set a token.
- **The log**: one line per request, per job and per error.
- **`/healthz`**: whether the app runs and the database answers.

None of them holds anything about people or tasks: no name, address, search
text, file name or answer. Requests are named by the pattern of their route,
`/projects/:projectId/tasks/:taskId`, never by their address.

## `/healthz`

For the container and for a load balancer: 200 while the app answers and
reaches its database, 503 when it does not. It needs no token and says nothing
else on purpose. A late backup or a mail server that is down is no reason to
restart the app or to take it out of a load balancer, so neither changes it.

## Turning the numbers on

```bash
METRICS_TOKEN=$(openssl rand -hex 32)
```

Set it for the app, and for the `worker` service if you run it (the compose file
passes it to both). It needs 16 or more characters. Without it `/metrics`
answers 404. With it, a request has to carry `Authorization: Bearer <token>`;
nobody's session or API token opens it, and a token in the address is not read,
since addresses end up in logs. If your proxy serves the app to the internet
you can refuse `/metrics` there as well.

```yaml
# prometheus.yml
scrape_configs:
  - job_name: labeling-portal
    authorization:
      credentials_file: /etc/prometheus/labeling-token
    static_configs:
      - targets: ['app:3000']
        labels: { service: app }
      # only with JOBS_IN_WEB=false and the worker service
      - targets: ['worker:9464']
        labels: { service: worker }
```

The names `app` and `worker` work for a Prometheus inside the compose network.
From the host, the app is at `localhost:4421`; the port of the worker is not
published. `METRICS_PORT` in `.env` changes it.

## What the numbers mean

**Counted by each process** since it started. They begin at 0 again after a
restart, so look at them with `rate()` or `increase()`. The process that runs
the jobs counts jobs, mails, webhooks and calls to the language model: with
`JOBS_IN_WEB=false` that is the worker, and those of the app stay at 0.

| Name                                     | Labels                      | What it is                                                                                                                                           |
| ---------------------------------------- | --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `labeling_http_request_duration_seconds` | `route`, `method`, `status` | Histogram of the requests: how many, and the time to the last byte. `status` is `2xx` to `5xx`; a client that left early is a `4xx` (499 in the log) |
| `labeling_errors_total`                  |                             | Errors written to the log                                                                                                                            |
| `labeling_job_runs_total`                | `kind`, `result`            | Runs of background jobs: `done`, `later` (put off by itself), `again` (broke, is tried again), `failed` (broke for good)                             |
| `labeling_mails_total`                   | `result`                    | Mails the mail server took (`sent`), and tries that failed (`failed`)                                                                                |
| `labeling_webhook_requests_total`        | `result`                    | Requests to webhooks: `ok`, or why one did not arrive (`status`, `timeout`, `dns`, ...)                                                              |
| `labeling_llm_calls_total`               | `model`, `result`           | Calls to the language model, by the model that was asked: `ok`, or what went wrong. Shows up with the first call                                     |
| `labeling_llm_tokens_total`              | `model`, `direction`        | Tokens they used, `input` and `output`                                                                                                               |
| `labeling_build_info`                    | `version`                   | Always 1                                                                                                                                             |
| `process_start_time_seconds`             |                             | When the process started                                                                                                                             |
| `process_resident_memory_bytes`          |                             | Memory it holds                                                                                                                                      |

Files of the build (scripts, styles, images) are not counted. An address that
no route answers is `route="*"`.

**Read from the database** when `/metrics` is asked, only by the app. They are
about every organisation together, and every app process gives the same, so
take `max` over the instances and not `sum`.

| Name                                        | Labels  | What it is                                                                                                   |
| ------------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------ |
| `labeling_database_up`                      |         | 0 when the database did not answer within three seconds. The numbers below are then missing                  |
| `labeling_jobs_waiting`                     | `kind`  | Jobs that wait: for a free moment, for their time, or for another try                                        |
| `labeling_jobs_retrying`                    | `kind`  | Those of them that broke before                                                                              |
| `labeling_jobs_running`                     | `kind`  | Jobs a process works on right now                                                                            |
| `labeling_jobs_oldest_due_seconds`          | `kind`  | How long the job that waits longest is past its time. A job that is put off or tried again later is not late |
| `labeling_jobs_failed_last_day`             | `kind`  | Jobs that broke for good in the last 24 hours                                                                |
| `labeling_webhooks_failing`                 |         | Webhooks whose last request did not arrive                                                                   |
| `labeling_webhooks_turned_off`              |         | Webhooks that were turned off after a day of failures                                                        |
| `labeling_webhook_messages_failed_last_day` |         | Webhook messages given up in the last 24 hours                                                               |
| `labeling_backup_age_seconds`               |         | Age of the newest dump that worked                                                                           |
| `labeling_backup_late`                      |         | 1 when that is more than one and a half intervals                                                            |
| `labeling_backup_failed`                    |         | 1 when the last dump failed                                                                                  |
| `labeling_database_connections`             | `state` | Connections of the app to the database: `busy` in a query or a transaction, or `idle`                        |

The three about backups are only there once the backup service has written its
first row. `labeling_database_connections` counts the connections with the
`application_name` of this app's `DATABASE_URL`, so several app processes are
counted together and the worker, which has another name in the compose file,
is not. How many there may be is `connection_limit` in that address, or twice
the number of processor cores plus one per process. When `busy` stays at the
limit, requests wait for a connection.

Every kind of job has its series from the start, with 0, so an alert never
looks at nothing. The kinds are in `app/domain/job-kinds.ts`.

## Alerts that make sense

Few, each about something a person has to do:

```yaml
groups:
  - name: labeling-portal
    rules:
      - alert: PortalDown
        expr: up{job="labeling-portal"} == 0 or labeling_database_up == 0
        for: 5m
      - alert: JobsStandStill
        expr: max(labeling_jobs_oldest_due_seconds) > 1800
        for: 10m
      - alert: JobsFail
        expr: max by (kind) (labeling_jobs_failed_last_day) > 0
      - alert: BackupLate
        expr: max(labeling_backup_late) == 1 or max(labeling_backup_failed) == 1
        for: 1h
      - alert: MailDoesNotGoOut
        expr: >
          sum(increase(labeling_mails_total{result="failed"}[1h])) > 3
          and sum(increase(labeling_mails_total{result="sent"}[1h])) == 0
      - alert: PagesBreak
        expr: >
          sum(rate(labeling_http_request_duration_seconds_count{status="5xx"}[10m]))
          / sum(rate(labeling_http_request_duration_seconds_count[10m])) > 0.02
        for: 10m
      - alert: PagesSlow
        expr: >
          histogram_quantile(0.95, sum by (le) (
            rate(labeling_http_request_duration_seconds_bucket{route!~"/healthz|/metrics|.*(export|download).*"}[15m])
          )) > 2.5
        for: 15m
```

A download takes as long as the connection of whoever asked for it, so routes
with files are left out of the last one. If you do not run the backup service,
`BackupLate` never fires; watch your own backups in another way.

To find the slow page once pages are slow:

```
topk(5, histogram_quantile(0.95, sum by (le, route) (
  rate(labeling_http_request_duration_seconds_bucket[1h]))))
```

## The log

The app and the worker write one JSON object per line to the standard output:

```json
{"time":"2026-12-23T14:02:11.480Z","level":"info","event":"request","id":"7f3a09bc11de","method":"GET","route":"/projects/:projectId","status":200,"ms":38}
{"time":"2026-12-23T14:02:12.013Z","level":"info","event":"job","job":"cmg1...","kind":"webhook","result":"done","attempt":1,"ms":212}
{"time":"2026-12-23T14:02:15.377Z","level":"error","event":"error","id":"c05d1e7a92b4","what":"a request broke","error":"PrismaClientKnownRequestError","code":"P2010","sqlstate":"57014","stack":["at ..."]}
```

- **`id`** is the number of a request. It is in the header `X-Request-Id` of
  the answer, and on the error page: when somebody says "it broke, it says
  7f3a...", search for that. `docker compose logs app | grep 7f3a09bc11de`
  gives the line of the request and that of the error.
- **`job`** is the id of a background job, the one the page for admins names.
- **`cut`** is there when the client left before the answer was complete.
- **An error** has its class, its code and the places in the code, and not its
  message: the database quotes the arguments of a query in its messages, and
  others quote the text they could not read. `reason` is there when the message
  is a fixed sentence of the app, such as why a mail did not go out.

Behind a proxy with `TRUST_PROXY=true` the app takes the `X-Request-Id` the
proxy sends, if it is 8 to 64 letters, digits, `-` or `_`, so that the logs of
both can be matched. For nginx: `proxy_set_header X-Request-Id $request_id;`.
Without the setting the header is ignored, since any client can send it.

`LOG_FORMAT=text` writes lines for people instead. That is what you get
without the setting when `NODE_ENV` is not `production`, and with
`npm run dev` an error is printed in full below its line. The development
server writes no lines for requests. What the container prints before the app
starts, about the migrations, is plain text either way.

## What it costs

Counting a request is a few additions in memory and one line to the log, and no
query: 0.11 ms with the log going to a file, on a development machine that was
busy with other things.

Asking `/metrics` runs seven short statements in one transaction. The database
spends about three milliseconds on them. The whole answer took 99 ms (the median
of 30) on that busy machine, where `SELECT 1` took 4 ms, with a project of
20,000 tasks and 37,000 answers, and 85 ms after 500,000 finished jobs were
added to it: finished jobs and delivered messages are not in the indexes that
are read. Without those indexes it took 235 ms. Each statement is stopped after
1.5 seconds and the whole after three, and two that ask at once share one
reading.
