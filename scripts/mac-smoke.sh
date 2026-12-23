#!/bin/bash
# Prove the built Mac app works on this Mac: it starts offline-ready, runs a
# real scan with its own browser, and leaves nothing behind when it quits or
# is force-quit. Used by the "Mac app" job in .github/workflows/qualitylens.yml.
set -euo pipefail
app="${1:-desktop/target/release/bundle/macos/QualityLens.app}"
log="$HOME/Library/Logs/com.qualitylens.desktop/server.log"
fail() { echo "FAILED: $1" >&2; [ -f "$log" ] && tail -40 "$log" >&2; exit 1; }
[ -d "$app" ] || fail "no app at $app"
codesign --verify --deep --strict "$app" || fail "signature"

start() {
  rm -f "$log"
  "$app/Contents/MacOS/qualitylens-desktop" & pid=$!
  port=""
  for _ in $(seq 60); do
    port="$(sed -n 's/.*http:\/\/127\.0\.0\.1:\([0-9]*\).*/\1/p' "$log" 2>/dev/null | head -1)"
    [ -n "$port" ] && curl -sf "http://127.0.0.1:$port/health" >/dev/null && return
    sleep 1
  done
  fail "the engine did not answer"
}
leftovers() { pgrep -fl "$(cd "$app" && pwd)/Contents/Resources" || true; }

start
echo "started on port $port"
curl -sf "http://127.0.0.1:$port/api/engine" | grep -q '"checksum":"verified"' || fail "native engine checksum"

dir="$(mktemp -d)"
printf '<!doctype html><html lang="en"><title>Smoke</title><main><h1>Smoke test</h1><p>Hello from a Mac.</p><a href="/gone">gone</a></main></html>' > "$dir/index.html"
(cd "$dir" && python3 -m http.server 8099 --bind 127.0.0.1 >/dev/null 2>&1) & web=$!
trap 'kill $web 2>/dev/null || true' EXIT
sleep 1
curl -sf -X POST "http://127.0.0.1:$port/api/run" -H 'Content-Type: application/json' \
  -d '{"urlsRaw":"http://127.0.0.1:8099/","siteName":"Smoke","action":"test","viewportLabels":["desktop"],"checkHealth":true,"checkLinks":true,"checkA11y":true,"checkImages":true,"checkConsole":true}' >/dev/null
for _ in $(seq 90); do
  runs="$(curl -sf "http://127.0.0.1:$port/api/runs")"
  [ "$runs" != "[]" ] && break
  sleep 1
done
grep -q '"outcome":"issues-found"' <<<"$runs" || fail "the scan did not finish: $runs"
echo "a real scan finished and found the broken link"

osascript -e 'tell application id "com.qualitylens.desktop" to quit' || kill "$pid"
for _ in $(seq 10); do [ -z "$(leftovers)" ] && break; sleep 1; done
[ -z "$(leftovers)" ] || fail "still running after Quit: $(leftovers)"
echo "quit cleanly"

start
kill -9 "$pid"
for _ in $(seq 10); do [ -z "$(leftovers)" ] && break; sleep 1; done
[ -z "$(leftovers)" ] || fail "still running after Force Quit: $(leftovers)"
echo "nothing left after a force quit"
