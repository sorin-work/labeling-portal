#!/bin/sh
# Starts an image on an empty database and sets up the first organisation as a
# person would: the code from the log, the form at /setup, then the dashboard.
# Then starts it on another empty database with the demo data.
# Needs Docker and nothing else; CI and the release run it.
#
#   docker/check-first-start.sh labeling-portal:check
set -eu

image=${1:?name the image to check}
name="labeling-first-start-$$"
secret=only-for-this-check-0123456789

cleanup() {
  docker rm -fv "$name-app" "$name-second" "$name-db" >/dev/null 2>&1 || true
  docker network rm "$name" >/dev/null 2>&1 || true
}
trap cleanup EXIT
trap 'exit 1' INT TERM

fail() {
  echo "FAILED: $*" >&2
  for container in "$name-app" "$name-second"; do
    echo "--- $container" >&2
    docker logs --tail 30 "$container" >&2 || true
  done
  exit 1
}

# start <container> <database> [more options]
start() {
  container=$1
  database=$2
  shift 2
  docker run -d --name "$container" --network "$name" \
    -e DATABASE_URL="postgresql://labeling:labeling@$name-db:5432/$database" \
    -e SESSION_SECRET="$secret" -e COOKIE_SECURE=false "$@" "$image" >/dev/null
  tries=0
  until docker exec "$container" wget -qO- http://127.0.0.1:3000/healthz >/dev/null 2>&1; do
    tries=$((tries + 1))
    [ "$tries" -lt 150 ] || fail "$container does not answer"
    sleep 1
  done
}

code_of() {
  docker logs "$1" 2>&1 | sed -n 's/^\[setup\].*enter this code: \([a-z0-9-]*\)$/\1/p'
}

# ask <path> [field=value ...]: the status and where it leads, a POST with fields
ask() {
  docker exec "$name-app" node -e '
    const [path, ...fields] = process.argv.slice(1);
    const body = new URLSearchParams(fields.map((f) => [f.slice(0, f.indexOf("=")), f.slice(f.indexOf("=") + 1)]));
    fetch("http://127.0.0.1:3000" + path, {
      redirect: "manual", ...(fields.length ? { method: "POST", body } : {}),
    }).then((r) => console.log(r.status, r.headers.get("location") ?? ""));
  ' "$@"
}

expect() {
  want=$1
  shift
  got=$(ask "$@")
  [ "$got" = "$want" ] || fail "$1 answered \"$got\", not \"$want\""
}

docker network create "$name" >/dev/null
docker run -d --name "$name-db" --network "$name" \
  -e POSTGRES_USER=labeling -e POSTGRES_PASSWORD=labeling -e POSTGRES_DB=labeling \
  postgres:17-alpine >/dev/null
# the server that sets up the database listens on its socket only, so ask by TCP
until docker exec "$name-db" pg_isready -q -h 127.0.0.1 -U labeling; do sleep 1; done

start "$name-app" labeling
code=$(code_of "$name-app")
[ -n "$code" ] || fail "no code in the log"
start "$name-second" labeling
[ "$(code_of "$name-second")" = "$code" ] || fail "a second process has another code"

fill() {
  expect "$1" /setup "code=$2" organisation=Acme name=Ada email=ada@example.com \
    password=long-enough confirm=long-enough
}

expect '302 /login' /
expect '302 /setup' /login
expect '200 ' /setup
fill '403 ' wrong-wrong-wrong
fill '302 /' "$code"
expect '404 ' /setup
fill '404 ' "$code"
expect '200 ' /login

organisations() {
  docker exec "$name-db" psql -U labeling -d "$1" -Atc 'SELECT name FROM "Organization"'
}

# the demo data stays out of a portal that is in use
docker rm -f "$name-second" >/dev/null
start "$name-second" labeling -e SEED_DEMO=true
[ -z "$(code_of "$name-second")" ] || fail "the code is still in the log"
[ "$(organisations labeling)" = Acme ] || fail "there is more than the organisation made here"

docker rm -f "$name-second" >/dev/null
docker exec "$name-db" createdb -U labeling demo
start "$name-second" demo -e SEED_DEMO=true
[ "$(organisations demo)" = 'Harbor Data Labs' ] || fail "the demo data is not there"
[ -z "$(code_of "$name-second")" ] || fail "the demo asks for a first organisation"

echo "ok: set up on an empty database, and the demo starts"
