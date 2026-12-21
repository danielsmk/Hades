#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$(mktemp -d "${TMPDIR:-/tmp}/hades-browser-java.XXXXXX")"
trap 'rm -rf "$OUT"' EXIT
cd "$ROOT"
javac -d "$OUT" \
  src/io/github/danielsmk/hades/BrowserPolicy.java \
  src/io/github/danielsmk/hades/BrowserHttpsTransport.java \
  src/io/github/danielsmk/hades/BrowserCookieLease.java \
  src/io/github/danielsmk/hades/BrowserHandoffPolicy.java \
  src/io/github/danielsmk/hades/BrowserViewAncestry.java \
  src/io/github/danielsmk/hades/BrowserScreenRedactor.java \
  src/io/github/danielsmk/hades/BrowserHandoffBrokerGuard.java \
  src/io/github/danielsmk/hades/BrowserHandoffWriteBoundary.java \
  src/io/github/danielsmk/hades/BrowserHandoffTransport.java \
  src/io/github/danielsmk/hades/BrowserResponseStream.java \
  test/BrowserPolicyChecks.java \
  test/BrowserHttpsTransportChecks.java \
  test/BrowserCookieLeaseChecks.java \
  test/BrowserHandoffChecks.java \
  test/BrowserHandoffBrokerGuardChecks.java \
  test/BrowserHandoffTransportChecks.java \
  test/BrowserResponseStreamChecks.java
for check in \
  BrowserPolicyChecks \
  BrowserHttpsTransportChecks \
  BrowserCookieLeaseChecks \
  BrowserHandoffChecks \
  BrowserHandoffBrokerGuardChecks \
  BrowserHandoffTransportChecks \
  BrowserResponseStreamChecks; do
  java -cp "$OUT" "io.github.danielsmk.hades.$check"
done
