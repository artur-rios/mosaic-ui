#!/bin/sh
# The `build-web` check: the web version's image builds (apps/app/web/Dockerfile, which runs the app's production
# build), and once started it answers /healthz and serves the app, its service worker and manifest, and the public
# pages, with its security headers. yggdrasil.yml runs it in the pinned Docker CLI image with the agent's engine
# (docker: true); it runs the same way on your machine with Docker. The image and its container are removed after.
set -eu

cd "$(dirname "$0")/.."

tag=mosaic-ui-web:build-web-check-$$
container=""
cleanup() {
  [ -z "$container" ] || docker rm -f "$container" >/dev/null 2>&1 || true
  docker image rm -f "$tag" >/dev/null 2>&1 || true
}
trap cleanup EXIT

docker build --quiet -f apps/app/web/Dockerfile -t "$tag" --build-arg VITE_MOSAIC_API_URL=https://api.example.com . \
  >/dev/null
container=$(docker run -d "$tag")

# The image's own health check, from inside the container (the check needs no published port).
fetch() {
  docker exec "$container" wget -q -O- "http://127.0.0.1:8080$1"
}
headers() {
  docker exec "$container" wget -q -S -O /dev/null "http://127.0.0.1:8080$1" 2>&1
}
fail() {
  echo "ci/build-web.sh: $*" >&2
  exit 1
}

tries=0
until [ "$(fetch /healthz 2>/dev/null)" = ok ]; do
  tries=$((tries + 1))
  [ "$tries" -lt 30 ] || fail "/healthz did not answer ok"
  sleep 1
done

fetch / | grep -q '<div id="root">' || fail "/ is not the app"
fetch /reset-password | grep -q '<div id="root">' || fail "/reset-password is not the app"
fetch /manifest.webmanifest | grep -q '"name":"Mosaic"' || fail "the manifest is missing"
fetch /sw.js | grep -q 'precache' || fail "the service worker is missing"
for page in features prices terms refund-policy privacy; do
  fetch "/$page" | grep -q '<h1>' || fail "/$page is not its public page"
done
headers / | grep -q "Content-Security-Policy: default-src 'self'.*connect-src 'self' https://api.example.com https: wss:;" \
  || fail "/ lacks its Content-Security-Policy"
headers '/reset-password?token=x' | grep -q 'Referrer-Policy: no-referrer' \
  || fail "/reset-password sends a Referer"
echo "ci/build-web.sh: the web image answers /healthz and serves the app, its worker, manifest and pages"
