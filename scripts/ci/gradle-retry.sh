#!/usr/bin/env bash
# Runs ./gradlew (from the current folder, usually android/) with the given arguments, and runs it again, up to three
# times in all, when it failed while downloading a dependency. A build or test failure fails at once.
#
#   bash ../scripts/ci/gradle-retry.sh assembleRelease --stacktrace
#
# Why: Maven Central and Google's repository sometimes refuse or drop a request, and Gradle then reports a module it
# knows well as missing ("Could not find org.jetbrains.kotlin:kotlin-stdlib:..."). Gradle remembers that miss for the
# rest of the build, so a retry adds --refresh-dependencies to ask the repositories again.
#
# Gradle also retries each request itself. These two system properties (read by Gradle's
# ErrorHandlingModuleComponentRepository with Integer.getInteger; defaults 3 tries and 1000 ms) give it more tries
# and a longer first wait before it marks a repository as failing. Passed with -D on the command line, so they reach
# the JVM that resolves dependencies, not only the wrapper's.
set -uo pipefail

ATTEMPTS=3
LOG=$(mktemp)
trap 'rm -f "$LOG"' EXIT
NET=(-Dorg.gradle.internal.repository.max.tentatives=6 -Dorg.gradle.internal.repository.initial.backoff=2000)
# What Gradle prints when a download failed, never when code failed to compile or a test failed.
DOWNLOAD_FAILED='Could not find [A-Za-z0-9_.-]+:[A-Za-z0-9_.-]+:|Could not (resolve|GET|HEAD|download) |Connection reset|Read timed out|connect timed out|Remote host terminated the handshake|Received status code 5[0-9][0-9]'

status=1
for attempt in $(seq 1 "$ATTEMPTS"); do
  refresh=()
  [ "$attempt" -gt 1 ] && refresh=(--refresh-dependencies)
  ./gradlew "${NET[@]}" "$@" "${refresh[@]}" 2>&1 | tee "$LOG"
  status=${PIPESTATUS[0]}
  [ "$status" -eq 0 ] && exit 0
  if ! grep -qE "$DOWNLOAD_FAILED" "$LOG"; then exit "$status"; fi
  [ "$attempt" -lt "$ATTEMPTS" ] || break
  echo "::warning::Gradle failed while downloading a dependency (attempt $attempt of $ATTEMPTS); trying again in 30 s with --refresh-dependencies"
  sleep 30
done
exit "$status"
